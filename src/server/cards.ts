import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { type Agent, type AgentCard, isDjCrew, MAX_CARD_TAGS, MAX_STATUS_LENGTH, type Overlap } from '../shared/protocol.ts';
import { abbreviateHome } from './folders.ts';

const run = promisify(execFile);

const MAX_FILES = 15;
/** Edits older than this no longer count as "working on" a file. */
const EDIT_TTL_MS = 4 * 60 * 60_000;
/** A pair already warned about one thing waits this long before hearing about another. */
const PAIR_QUIET_MS = 30 * 60_000;
const GIT_CACHE_MS = 60_000;
const SAVE_DELAY_MS = 2000;
/** How often to recompute without a trigger, so aged-out edits stop counting as overlaps. */
const REFRESH_MS = 60_000;

interface Stored {
  status: string | null;
  touches: string[];
  files: Array<{ path: string; at: number }>;
  updatedAt: number;
}

interface SaveFile {
  cards: Record<string, Stored>;
  /** "idA|idB" → what the pair was already told, so restarts don't repeat warnings. */
  warned: Record<string, { at: number; keys: string[] }>;
}

/** The strongest thing two agents have in common, with a key so each is only warned about once. */
interface Found extends Overlap {
  key: string;
}

export function normalizeTags(input: string): string[] {
  const tags = input
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#/, '').toLowerCase().replace(/[^a-z0-9._/-]/g, '').slice(0, 30))
    .filter(Boolean);
  return [...new Set(tags)].slice(0, MAX_CARD_TAGS);
}

/**
 * What each agent is working on: a status line it writes with `vz status`, plus the files it edits
 * (from Claude's hooks). Others read it with `vz board`; nothing is pushed into anyone's context
 * except a one-line warning when two agents actually overlap.
 */
export class Cards {
  private data: SaveFile;
  private git = new Map<string, { at: number; repo: string | null; root: string | null; branch: string | null }>();
  private saveTimer: NodeJS.Timeout | null = null;
  private overlaps: Overlap[] = [];
  private publishing = false;
  private publishAgain = false;
  private lastSent = '';

  constructor(
    private readonly savePath: string,
    private readonly agents: () => Agent[],
    private readonly onChange: (cards: Record<string, AgentCard>, overlaps: Overlap[]) => void,
    private readonly warn: (agent: Agent, other: Agent, overlap: Overlap) => void,
  ) {
    this.data = existsSync(savePath)
      ? { cards: {}, warned: {}, ...(JSON.parse(readFileSync(savePath, 'utf8')) as Partial<SaveFile>) }
      : { cards: {}, warned: {} };
    // edits age out of "working on" with nothing else happening, so look again now and then
    setInterval(() => void this.publish(), REFRESH_MS).unref();
  }

  setStatus(agent: Agent, status: string | null, touches: string[] | null): void {
    const card = this.stored(agent.id);
    card.status = status ? status.replace(/\s+/g, ' ').trim().slice(0, MAX_STATUS_LENGTH) || null : null;
    if (touches) card.touches = touches;
    if (!status && !touches) card.touches = [];
    card.updatedAt = Date.now();
    this.changed();
  }

  noteEdit(agentId: string, path: string): void {
    const card = this.stored(agentId);
    const now = Date.now();
    card.files = [{ path, at: now }, ...card.files.filter((f) => f.path !== path)].slice(0, MAX_FILES);
    card.updatedAt = now;
    this.changed();
  }

  forget(agentId: string): void {
    delete this.data.cards[agentId];
    for (const pair of Object.keys(this.data.warned)) if (pair.split('|').includes(agentId)) delete this.data.warned[pair];
    this.changed();
  }

  /** Re-publish, e.g. after an agent moves, joins or leaves. */
  refresh(): void {
    void this.publish();
  }

  async card(agent: Agent): Promise<AgentCard> {
    const stored = this.data.cards[agent.id];
    const git = await this.gitInfo(agent.cwd);
    const now = Date.now();
    return {
      status: stored?.status ?? null,
      touches: stored?.touches ?? [],
      repo: git.repo,
      branch: git.branch,
      files: (stored?.files ?? []).filter((f) => now - f.at < EDIT_TTL_MS).map((f) => displayPath(f.path, git.root ?? agent.cwd)),
      updatedAt: stored?.updatedAt ?? null,
    };
  }

  overlapsOf(agentId: string): Overlap[] {
    return this.overlaps.filter((o) => o.a === agentId || o.b === agentId);
  }

  private stored(agentId: string): Stored {
    this.data.cards[agentId] ??= { status: null, touches: [], files: [], updatedAt: Date.now() };
    return this.data.cards[agentId];
  }

  private changed(): void {
    this.scheduleSave();
    void this.publish();
  }

  /**
   * One run at a time: many agents rejoin at once when roomd starts, and overlapping runs would
   * finish in any order, so an early one that saw only a few agents could have the last word.
   * Calls during a run coalesce into one more run, which sees the room as it is by then.
   */
  private async publish(): Promise<void> {
    if (this.publishing) {
      this.publishAgain = true;
      return;
    }
    this.publishing = true;
    try {
      do {
        this.publishAgain = false;
        await this.publishOnce();
      } while (this.publishAgain);
    } finally {
      this.publishing = false;
    }
  }

  private async publishOnce(): Promise<void> {
    const agents = this.agents();
    const cards: Record<string, AgentCard> = {};
    for (const agent of agents) cards[agent.id] = await this.card(agent);
    const found = this.findOverlaps(agents);
    this.overlaps = found.map(({ a, b, reason }) => ({ a, b, reason }));
    // the minute-by-minute look usually finds nothing new: don't redraw every page for it
    const sent = JSON.stringify([cards, this.overlaps]);
    if (sent !== this.lastSent) this.onChange(cards, this.overlaps);
    this.lastSent = sent;
    this.warnNew(agents, found);
  }

  private findOverlaps(agents: Agent[]): Found[] {
    const now = Date.now();
    const working = agents.filter((a) => !a.dj && !isDjCrew(a) && this.data.cards[a.id]);
    const found: Found[] = [];
    for (let i = 0; i < working.length; i++) {
      for (let j = i + 1; j < working.length; j++) {
        const [x, y] = [working[i]!, working[j]!];
        const [cx, cy] = [this.data.cards[x.id]!, this.data.cards[y.id]!];
        const fresh = (c: Stored) => c.files.filter((f) => now - f.at < EDIT_TTL_MS).map((f) => f.path);
        const [fx, fy] = [fresh(cx), fresh(cy)];
        const pair = { a: x.id, b: y.id };
        const file = fx.find((f) => fy.includes(f));
        if (file) {
          found.push({ ...pair, key: `file:${file}`, reason: `both edited ${displayPath(file, x.cwd)}` });
          continue;
        }
        const tag = cx.touches.find((t) => cy.touches.includes(t));
        if (tag) {
          found.push({ ...pair, key: `tag:${tag}`, reason: `both working on #${tag}` });
          continue;
        }
        // same folder, unless it's just the folder both were started in (usually a repo root)
        const folders = (files: string[], cwd: string) => new Set(files.map((f) => dirname(f)).filter((d) => d !== cwd));
        const [dx, dy] = [folders(fx, x.cwd), folders(fy, y.cwd)];
        const dir = [...dx].find((d) => dy.has(d));
        if (dir) found.push({ ...pair, key: `dir:${dir}`, reason: `both editing files in ${displayPath(dir, x.cwd)}${sep}` });
      }
    }
    return found;
  }

  private warnNew(agents: Agent[], found: Found[]): void {
    const now = Date.now();
    let dirty = false;
    for (const overlap of found) {
      const pair = [overlap.a, overlap.b].sort().join('|');
      const warned = this.data.warned[pair];
      if (warned?.keys.includes(overlap.key)) continue;
      if (warned && now - warned.at < PAIR_QUIET_MS) continue;
      this.data.warned[pair] = { at: now, keys: [...(warned?.keys ?? []), overlap.key] };
      dirty = true;
      const a = agents.find((x) => x.id === overlap.a);
      const b = agents.find((x) => x.id === overlap.b);
      if (a && b) {
        this.warn(a, b, overlap);
        this.warn(b, a, overlap);
      }
    }
    if (dirty) this.scheduleSave();
  }

  private async gitInfo(cwd: string): Promise<{ repo: string | null; root: string | null; branch: string | null }> {
    const cached = this.git.get(cwd);
    if (cached && Date.now() - cached.at < GIT_CACHE_MS) return cached;
    const git = (...args: string[]) =>
      run('git', ['-C', cwd, ...args], { timeout: 2000 }).then(
        (r) => r.stdout.trim() || null,
        () => null,
      );
    const [root, branch] = await Promise.all([git('rev-parse', '--show-toplevel'), git('branch', '--show-current')]);
    const info = { at: Date.now(), root, repo: root ? root.split(sep).pop()! : null, branch };
    this.git.set(cwd, info);
    return info;
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      mkdirSync(dirname(this.savePath), { recursive: true });
      writeFileSync(this.savePath, JSON.stringify(this.data));
    }, SAVE_DELAY_MS);
  }
}

function displayPath(path: string, root: string): string {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') ? rel : abbreviateHome(path);
}
