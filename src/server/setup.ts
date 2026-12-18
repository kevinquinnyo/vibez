/**
 * First run: find the agent programs on this machine, write a config for them, and offer a
 * welcome tour (a DJ in the booth and a tour guide agent who shows the room off by using it).
 * vibez never runs models itself: the agent CLIs do, with their own logins or API keys.
 */
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { type AgentType, type InstallableCli, isShellCommand } from '../shared/protocol.ts';
import { type AgentTypeEntry, BUILT_IN_IDS, PROJECT_ROOT, expandHome } from './config.ts';

interface KnownCli extends InstallableCli {
  entry: AgentTypeEntry;
  /** A cheaper setup for DJs, when the program has one. */
  dj?: AgentTypeEntry;
}

/** Agent programs vibez knows. Order matters: the first one found runs the tour. */
export const KNOWN_CLIS: KnownCli[] = [
  {
    name: 'Claude Code',
    install: 'npm install -g @anthropic-ai/claude-code',
    url: 'https://docs.anthropic.com/en/docs/claude-code',
    apiKey: 'ANTHROPIC_API_KEY',
    entry: { id: 'claude', name: 'Claude Code', command: 'claude', integration: 'claude' },
    dj: { id: 'claude-dj', name: 'Claude DJ (Haiku)', command: 'claude --model haiku', integration: 'claude', dj: true },
  },
  {
    name: 'Codex',
    install: 'npm install -g @openai/codex',
    url: 'https://github.com/openai/codex',
    apiKey: 'OPENAI_API_KEY',
    entry: { id: 'codex', name: 'Codex', command: 'codex', icon: { builtin: 'spark', color: '#7ec8ff' } },
  },
  {
    name: 'Gemini CLI',
    install: 'npm install -g @google/gemini-cli',
    url: 'https://github.com/google-gemini/gemini-cli',
    apiKey: 'GEMINI_API_KEY',
    entry: { id: 'gemini', name: 'Gemini CLI', command: 'gemini', icon: { builtin: 'globe', color: '#c77dff' } },
  },
  {
    name: 'opencode',
    install: 'npm install -g opencode-ai',
    url: 'https://opencode.ai',
    apiKey: null,
    entry: { id: 'opencode', name: 'opencode', command: 'opencode', icon: { builtin: 'bolt', color: '#ffcf5c' } },
  },
  {
    name: 'Aider',
    install: 'python -m pip install aider-install && aider-install',
    url: 'https://aider.chat',
    apiKey: null,
    entry: { id: 'aider', name: 'Aider', command: 'aider', icon: { builtin: 'rocket', color: '#ff9e6d' } },
  },
];

/**
 * A fallback for the first minutes, if the DJ can't find music (no web search, or videos that
 * refuse to play outside YouTube). Well-known official uploads that allow embedding.
 */
export const STARTER_TRACKS = [
  'https://www.youtube.com/watch?v=OPf0YbXqDm0',
  'https://www.youtube.com/watch?v=fJ9rUzIMcZQ',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
];

/** The program a command runs: `A=1 ~/bin/agent --x` runs `~/bin/agent`. */
function programOf(command: string): string {
  const words = command.trim().split(/\s+/);
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
  return expandHome(words[0] ?? '');
}

/**
 * Whether a program can be run: a path that exists, or a name on PATH. vibez's own bin/
 * doesn't count, since its `claude` only wraps the real one.
 */
export function canRunProgram(program: string, skipDir = join(PROJECT_ROOT, 'bin')): boolean {
  if (!program) return false;
  const executable = (path: string) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  };
  if (program.includes('/') || isAbsolute(program)) return executable(program);
  const extensions = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir || resolve(dir) === resolve(skipDir)) continue;
    if (extensions.some((ext) => executable(join(dir, program + ext)))) return true;
  }
  return false;
}

/** An agent type that can be invited on this machine right now, not counting plain shells. */
export function canRunType(type: AgentType): boolean {
  return Boolean(type.command) && !isShellCommand(type.command) && canRunProgram(programOf(type.command));
}

export function detectClis(): KnownCli[] {
  return KNOWN_CLIS.filter((cli) => canRunProgram(programOf(cli.entry.command!)));
}

/**
 * The config a fresh install starts with: whatever was found, and a cheap DJ when there is one.
 * Built-in types (Claude Code, Shell) are always there, with their logos, so they aren't written.
 */
export function initialAgentTypes(found: KnownCli[]): AgentTypeEntry[] {
  return found.flatMap((cli) => [cli.entry, ...(cli.dj ? [cli.dj] : [])]).filter((e) => !BUILT_IN_IDS.has(e.id));
}

/** Remembers that this room was welcomed (or the tour skipped), so it's offered only once. */
export class SetupMarker {
  constructor(private readonly path: string) {}

  done(): boolean {
    return existsSync(this.path);
  }

  markDone(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, `${JSON.stringify({ welcomedAt: new Date().toISOString() })}\n`);
  }
}

/** The tour guide's first prompt, from prompts/tour.md, so it's easy to improve without touching code. */
export function tourPrompt(values: Record<string, string>): string {
  const template = readFileSync(join(PROJECT_ROOT, 'prompts', 'tour.md'), 'utf8');
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => values[key] ?? whole).trim();
}
