import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * `vz` for agents that can't run it: programs whose commands run somewhere else (a cloud VM,
 * a container, a remote host), where neither the `vz` script nor roomd's 127.0.0.1 address
 * exists. Their terminal is still here in tmux, though, so such an agent writes a request in
 * its reply, like
 *
 *     [[vz send Jingo "can you check the login flow?"]]
 *
 * and roomd reads it off the screen, runs it as that agent, and types any answer back in as a
 * new prompt. Nothing here knows about a particular program: an agent type opts in with
 * `"remote": true`.
 */

/** Matches across the line breaks and indentation a terminal UI wraps a long request with. */
/** vw and tt are vz's old names; remote agents taught them before the renames still write them. */
const REQUEST = /\[\[\s*(?:vz|vw|tt)\s+(.*?)\s*\]\]/g;
/** How much scrollback to read: a request scrolled further up than this is long done. */
const HISTORY_LINES = 300;
/**
 * Requests quoted in text roomd typed in (a message with an example in it) are never the agent's
 * own, however often or however much later they appear: terminal UIs echo typed text, show it in
 * an input box and the transcript, and full-screen ones redraw old history when scrolled back or
 * reopened. Remembered for the agent's lifetime, up to this many, across roomd restarts.
 */
const MAX_QUOTED = 500;
/**
 * The same request again this soon is the old one coming back into view, not a new one. Lookups
 * are harmless to repeat; nobody means to send the same message to the same roommate twice.
 */
const REPEAT_LOOKUP_MS = 2 * 60_000;
const REPEAT_ACTION_MS = 24 * 60 * 60_000;
/** Message bodies that are examples, not messages: [[vz send Jingo "..."]]. */
const PLACEHOLDER = /^(\.{2,}|…|<[^>]*>|message|your message|your reply|text|reply)$/i;
const SAVE_DELAY_MS = 2000;
const LOOKUPS = new Set(['who', 'board', 'card']);
/** Borders and markers terminal UIs draw around text, which would otherwise split a request. */
const DECORATION = /^[\s│┃║|>⏺●•]+|[\s│┃║|]+$/g;

/**
 * A request runs only once it has read the same on this many looks in a row (about 4.5 s):
 * while a pop-up covers part of it, or it's still being written, it reads differently or not at all.
 */
const STABLE_SCANS = 3;
/** Box borders inside a request mean a pop-up or panel is drawn over it: wait until it reads clean. */
const OBSCURED = /[┌┐└┘├┤┬┴┼─━═│┃║╭╮╰╯]/;
/** How many lines must share a divider column before it counts as a split-screen layout. */
const MIN_DIVIDER_SHARE = 0.4;
/** Wide characters (emoji, CJK) in one pane shift the divider by a column or two. */
const DIVIDER_SLACK = 3;
/** Messages that start the same are the same message: stray screen text can only creep in later on. */
const FINGERPRINT_CHARS = 40;

interface AgentScreen {
  /** How many times each request was on screen at the last look, so each new one runs once. */
  seen: Map<string, number>;
  /** New requests waiting to read the same for STABLE_SCANS looks: how many looks so far. */
  settling: Map<string, number>;
}

/** What an agent's requests have been, kept across roomd restarts. By fingerprint. */
interface AgentMemory {
  /** Requests inside text roomd typed in itself (the intro, a forwarded message). */
  quoted: Set<string>;
  /** When each request last ran, or was found already on screen. */
  ran: Map<string, number>;
}

type SaveFile = Record<string, { quoted: string[]; ran: Record<string, number> }>;

/** Splits `send Jingo "hi there"` into words, keeping quoted text together (straight or curly quotes). */
export function splitArgs(input: string): string[] {
  const args: string[] = [];
  const word = /"([^"]*)"|“([^”]*)”|'([^']*)'|(\S+)/g;
  for (let m = word.exec(input); m; m = word.exec(input)) args.push(m[1] ?? m[2] ?? m[3] ?? m[4]!);
  return args;
}

/**
 * Terminal UIs with a side panel (a session list, a file tree) put both panes on every line, so a
 * wrapped request would pick up a piece of the panel on each line. When a vertical bar sits in the
 * same column on most lines, keep only the wider side of it.
 */
function mainPane(lines: string[]): string[] {
  const filled = lines.filter((l) => l.trim());
  const at = new Map<number, number>();
  for (const line of filled) for (const i of new Set([line.indexOf('│'), line.lastIndexOf('│')])) if (i > 0) at.set(i, (at.get(i) ?? 0) + 1);
  const [column, hits] = [...at].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  if (filled.length < 3 || hits < filled.length * MIN_DIVIDER_SHARE) return lines;
  const width = Math.max(...filled.map((l) => l.length));
  const panelOnLeft = column < width / 2;
  return lines.map((line) => {
    let i = -1;
    for (let d = 0; d <= DIVIDER_SLACK && i < 0; d++) i = line[column + d] === '│' ? column + d : line[column - d] === '│' ? column - d : -1;
    if (i < 0) return line;
    return panelOnLeft ? line.slice(i + 1) : line.slice(0, i);
  });
}

export function requestsIn(text: string): string[] {
  const flat = mainPane(text.split('\n'))
    .map((line) => line.replace(DECORATION, ''))
    .join(' ')
    .replace(/\s+/g, ' ');
  return [...flat.matchAll(REQUEST)].map((m) => m[1]!.trim()).filter(Boolean);
}

/** What makes two requests the same one: the recipient and how the message starts, for anything that sends. */
export function fingerprint(key: string): string {
  const [command = '', ...rest] = splitArgs(key);
  const start = (words: string[]) => words.join(' ').replace(/\s+/g, ' ').trim().slice(0, FINGERPRINT_CHARS).toLowerCase();
  if (command === 'send') return `send ${(rest[0] ?? '').toLowerCase()} ${start(rest.slice(1))}`;
  if (command === 'broadcast' || command === 'status') return `${command} ${start(rest)}`;
  return key;
}

function count(keys: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return counts;
}

function isPlaceholder(key: string): boolean {
  const [command, ...rest] = splitArgs(key);
  const body = (command === 'send' ? rest.slice(1) : command === 'broadcast' ? rest : []).join(' ').trim();
  return (command === 'send' || command === 'broadcast') && (!body || PLACEHOLDER.test(body));
}

export class ScreenRequests {
  private readonly screens = new Map<string, AgentScreen>();
  private readonly memory = new Map<string, AgentMemory>();
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly savePath: string,
    private readonly capture: (agentId: string, lines: number) => Promise<string>,
    private readonly run: (agentId: string, args: string[]) => Promise<void>,
  ) {
    try {
      const saved = existsSync(savePath) ? (JSON.parse(readFileSync(savePath, 'utf8')) as SaveFile) : {};
      for (const [id, m] of Object.entries(saved)) this.memory.set(id, { quoted: new Set(m.quoted), ran: new Map(Object.entries(m.ran)) });
    } catch {
      // a damaged file only costs the memory of old requests; the first look covers what's on screen
    }
  }

  /** Call with everything roomd types into an agent, so requests quoted in it never run. */
  expect(agentId: string, typed: string): void {
    const keys = requestsIn(typed);
    if (!keys.length) return;
    const { quoted } = this.remember(agentId);
    for (const key of keys) {
      const print = fingerprint(key);
      quoted.delete(print); // re-added at the end: oldest go first
      quoted.add(print);
    }
    for (const old of quoted) {
      if (quoted.size <= MAX_QUOTED) break;
      quoted.delete(old);
    }
    this.scheduleSave();
  }

  forget(agentId: string): void {
    this.screens.delete(agentId);
    if (this.memory.delete(agentId)) this.scheduleSave();
  }

  private remember(agentId: string): AgentMemory {
    let m = this.memory.get(agentId);
    if (!m) this.memory.set(agentId, (m = { quoted: new Set(), ran: new Map() }));
    return m;
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const cutoff = Date.now() - REPEAT_ACTION_MS;
      const out: SaveFile = {};
      for (const [id, m] of this.memory) {
        out[id] = { quoted: [...m.quoted], ran: Object.fromEntries([...m.ran].filter(([, at]) => at > cutoff)) };
      }
      mkdirSync(dirname(this.savePath), { recursive: true });
      writeFileSync(this.savePath, JSON.stringify(out));
    }, SAVE_DELAY_MS);
  }

  async scan(agentId: string): Promise<void> {
    const text = await this.capture(agentId, HISTORY_LINES).catch(() => null);
    if (text === null) return;
    const counts = count(requestsIn(text));
    const screen = this.screens.get(agentId);
    const memory = this.remember(agentId);
    const now = Date.now();
    if (!screen) {
      // first look, e.g. after roomd restarts: whatever is on screen already ran (or is too old to),
      // and stays done if a full-screen UI shows it again later
      this.screens.set(agentId, { seen: counts, settling: new Map() });
      for (const key of counts.keys()) if (!memory.ran.has(fingerprint(key))) memory.ran.set(fingerprint(key), now);
      if (counts.size) this.scheduleSave();
      return;
    }
    // a request that changed or vanished before settling was a misread (or is gone): forget it
    for (const key of screen.settling.keys()) if (!counts.has(key)) screen.settling.delete(key);
    for (const [key, n] of counts) {
      if (screen.settling.has(key)) screen.settling.set(key, screen.settling.get(key)! + 1);
      else if (n > (screen.seen.get(key) ?? 0) && !OBSCURED.test(key)) screen.settling.set(key, 1);
    }
    const fresh: string[] = [];
    for (const [key, looks] of screen.settling) {
      if (looks < STABLE_SCANS) continue;
      screen.settling.delete(key);
      const print = fingerprint(key);
      if (memory.quoted.has(print) || isPlaceholder(key)) continue;
      const lookup = LOOKUPS.has(key.split(/\s/, 1)[0]!);
      if (now - (memory.ran.get(print) ?? 0) < (lookup ? REPEAT_LOOKUP_MS : REPEAT_ACTION_MS)) continue;
      memory.ran.set(print, now);
      this.scheduleSave();
      fresh.push(key); // written twice in one reply still runs once
    }
    // fewer than before (scrolled away, screen cleared): the same request written again is new
    screen.seen = counts;
    for (const key of fresh) await this.run(agentId, splitArgs(key)).catch(() => {});
  }
}
