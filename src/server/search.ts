/**
 * Search across agents without an LLM: what's on their screens (any CLI), and for Claude agents
 * what the human asked, Claude's own conversation title, and its compaction summaries, all read
 * from the transcript Claude already keeps on disk. Results only go to the room's own page.
 */
import { open, stat } from 'node:fs/promises';
import type { Agent, SearchHit, SearchResult } from '../shared/protocol.ts';
import { sessionName } from './supervisor.ts';
import { captureHistory, sessionTranscript, setSessionTranscript } from './tmux.ts';

const HISTORY_LINES = 3000;
const SCREEN_CACHE_MS = 3000;
/** Transcripts can run to tens of MB; the recent part says what the agent is doing now. */
const TRANSCRIPT_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_HITS_PER_AGENT = 4;
const SNIPPET_CHARS = 160;
/** Hook payloads name the transcript; only accept what looks like one of Claude's. */
const TRANSCRIPT_PATH = /\/projects\/[^/]+\/[^/]+\.jsonl$/;

interface TranscriptDigest {
  title: string | null;
  /** Most recent last. */
  prompts: string[];
  summaries: string[];
}

export class AgentSearch {
  private readonly transcripts = new Map<string, string>();
  private readonly digests = new Map<string, { path: string; mtimeMs: number; size: number; digest: TranscriptDigest }>();
  private readonly screens = new Map<string, { at: number; lines: string[] }>();

  noteTranscript(agentId: string, path: unknown): void {
    if (typeof path !== 'string' || !TRANSCRIPT_PATH.test(path) || this.transcripts.get(agentId) === path) return;
    this.transcripts.set(agentId, path);
    void setSessionTranscript(sessionName(agentId), path).catch(() => {});
  }

  forget(agentId: string): void {
    this.transcripts.delete(agentId);
    this.digests.delete(agentId);
    this.screens.delete(agentId);
  }

  async search(agents: Agent[], query: string): Promise<SearchResult[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const matches = (text: string) => {
      const lower = text.toLowerCase();
      return words.every((w) => lower.includes(w));
    };

    const results = await Promise.all(
      agents.map(async (agent): Promise<SearchResult> => {
        const hits: SearchHit[] = [];
        const add = (source: SearchHit['source'], text: string) => {
          if (hits.length < MAX_HITS_PER_AGENT && matches(text)) hits.push({ source, text: snippet(text, words[0]!) });
        };
        const digest = await this.digest(agent.id);
        if (digest?.title) add('title', digest.title);
        for (const s of [...(digest?.summaries ?? [])].reverse()) add('summary', s);
        for (const p of [...(digest?.prompts ?? [])].reverse()) add('asked', p);
        for (const line of [...(await this.screen(agent.id))].reverse()) add('screen', line);
        return { agentId: agent.id, title: digest?.title ?? null, hits };
      }),
    );
    return results.filter((r) => r.hits.length > 0);
  }

  private async screen(agentId: string): Promise<string[]> {
    const cached = this.screens.get(agentId);
    if (cached && Date.now() - cached.at < SCREEN_CACHE_MS) return cached.lines;
    const text = await captureHistory(sessionName(agentId), HISTORY_LINES).catch(() => '');
    const lines = text
      .split('\n')
      .map((l) => clean(l))
      .filter((l) => l.length > 2);
    this.screens.set(agentId, { at: Date.now(), lines });
    return lines;
  }

  /** The first things the human asked: usually the prompt that set the agent up. */
  async firstPrompts(agentId: string, count: number): Promise<string[]> {
    const path = await this.transcriptPath(agentId);
    if (!path) return [];
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return [];
    return digestTranscript(await readRange(path, 0, Math.min(info.size, TRANSCRIPT_TAIL_BYTES))).prompts.slice(0, count);
  }

  private async transcriptPath(agentId: string): Promise<string> {
    let path = this.transcripts.get(agentId);
    if (path === undefined) {
      // after a roomd restart: the session remembers it, if Claude ever ran there
      const saved = await sessionTranscript(sessionName(agentId));
      path = TRANSCRIPT_PATH.test(saved) ? saved : '';
      this.transcripts.set(agentId, path);
    }
    return path;
  }

  /** Claude's own title for the conversation, if it has one yet. */
  async title(agentId: string): Promise<string | null> {
    return (await this.digest(agentId))?.title ?? null;
  }

  private async digest(agentId: string): Promise<TranscriptDigest | null> {
    const path = await this.transcriptPath(agentId);
    if (!path) return null;
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return null;
    const cached = this.digests.get(agentId);
    if (cached && cached.path === path && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.digest;
    const length = Math.min(info.size, TRANSCRIPT_TAIL_BYTES);
    const digest = digestTranscript(await readRange(path, info.size - length, length));
    this.digests.set(agentId, { path, mtimeMs: info.mtimeMs, size: info.size, digest });
    return digest;
  }
}

async function readRange(path: string, start: number, length: number): Promise<string> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, start);
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

interface TranscriptLine {
  type?: string;
  aiTitle?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  message?: { content?: unknown };
}

function digestTranscript(text: string): TranscriptDigest {
  const digest: TranscriptDigest = { title: null, prompts: [], summaries: [] };
  for (const raw of text.split('\n')) {
    // most lines are tool traffic; skip them before paying for JSON.parse
    if (!raw.includes('"ai-title"') && !raw.includes('"user"')) continue;
    let line: TranscriptLine;
    try {
      line = JSON.parse(raw) as TranscriptLine;
    } catch {
      continue; // the tail's first line is usually cut in half
    }
    if (line.type === 'ai-title' && line.aiTitle) digest.title = clean(line.aiTitle);
    if (line.type !== 'user' || typeof line.message?.content !== 'string') continue;
    const content = clean(line.message.content);
    if (line.isCompactSummary) digest.summaries.push(content);
    // room messages and slash-command plumbing aren't things the human asked for
    else if (!line.isMeta && content && !content.startsWith('<') && !/^\[(?:vibez|vibewith|turntable)\]/.test(content)) digest.prompts.push(content);
  }
  digest.prompts = digest.prompts.slice(-50);
  digest.summaries = digest.summaries.slice(-3);
  return digest;
}

function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A window of the text around the first query word. */
function snippet(text: string, word: string): string {
  if (text.length <= SNIPPET_CHARS) return text;
  const at = Math.max(0, text.toLowerCase().indexOf(word));
  const start = Math.max(0, Math.min(at - 50, text.length - SNIPPET_CHARS));
  return `${start > 0 ? '…' : ''}${text.slice(start, start + SNIPPET_CHARS)}${start + SNIPPET_CHARS < text.length ? '…' : ''}`;
}
