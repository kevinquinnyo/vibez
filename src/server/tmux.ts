import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { envSetting } from './config.ts';

const execFileAsync = promisify(execFile);

/** A tmux server from before the rename, still holding a room's agents. */
function legacyServerRunning(): boolean {
  try {
    execFileSync('tmux', ['-L', 'turntable', 'has-session'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Dedicated server so we never touch the user's own tmux sessions or options. */
export const TMUX_SOCKET = envSetting('TMUX_SOCKET') ?? (legacyServerRunning() ? 'turntable' : 'vibez');
export const SESSION_PREFIX = 'tt-';

export interface PaneInfo {
  session: string;
  /** Without the /dev/ prefix, matching how ps reports terminals. */
  tty: string;
  activityAt: number;
  dead: boolean;
  exitStatus: number | null;
  meta: string;
}

const NPM_INJECTED = /^(npm_|INIT_CWD$|NODE_ENV$)/;
/** Which Claude account an agent uses is its profile's call, not whatever shell started roomd. */
const CLAUDE_INHERITED = /^(CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_.*)$/;

/**
 * The tmux server captures this env once and hands it to every agent, so drop what
 * `npm run` injects. $TMUX goes too: roomd may run inside tmux, and attach refuses to nest.
 */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !NPM_INJECTED.test(key) && !CLAUDE_INHERITED.test(key) && key !== 'TMUX' && key !== 'TMUX_PANE'),
  );
  env.PATH = (env.PATH ?? '')
    .split(':')
    .filter((dir) => !dir.endsWith('/node_modules/.bin'))
    .join(':');
  return env;
}

export async function tmux(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('tmux', ['-L', TMUX_SOCKET, ...args], { env: cleanEnv() });
  return stdout;
}

/** Hyperlink passthrough and `terminal-features` arrived in 3.2. */
export const MIN_TMUX_VERSION = 3.2;

/** Fails with a message a person can act on, instead of a spawn error on the first poll. */
export async function checkTmux(): Promise<void> {
  let version: string;
  try {
    ({ stdout: version } = await execFileAsync('tmux', ['-V']));
  } catch {
    throw new Error(
      'vibez needs tmux, and it isn\'t on your PATH.\n' +
        '  macOS:  brew install tmux\n' +
        '  Linux:  sudo apt install tmux   (or your distro\'s package manager)\n' +
        '  Windows: run vibez inside WSL and install tmux there.',
    );
  }
  // "tmux 3.5a", "tmux next-3.6", "tmux master"
  const number = Number.parseFloat(version.match(/(\d+\.\d+)/)?.[1] ?? '');
  if (Number.isFinite(number) && number < MIN_TMUX_VERSION) {
    throw new Error(`vibez needs tmux ${MIN_TMUX_VERSION} or newer; you have ${version.trim()}. Please upgrade it.`);
  }
}

/** `=` forces an exact name match; the trailing `:` makes it valid where a pane target is expected. */
export function exactTarget(session: string): string {
  return `=${session}:`;
}

const SERVER_OPTIONS: Array<[string, string]> = [
  ['remain-on-exit', 'on'],
  ['status', 'off'],
  ['escape-time', '0'],
  ['window-size', 'latest'],
  ['history-limit', '50000'],
  ['mouse', 'on'],
  // pass OSC 8 hyperlinks through to the browser terminal; an index (not -a) so repeats don't pile up
  ['terminal-features[90]', 'xterm*:hyperlinks'],
];

export interface NewSessionRequest {
  session: string;
  cwd: string;
  command: string;
  env: Record<string, string>;
  meta: string;
}

export async function newSession(req: NewSessionRequest): Promise<void> {
  const optionArgs = SERVER_OPTIONS.flatMap(([name, value]) => ['set-option', '-g', name, value, ';']);
  const envArgs = Object.entries(req.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
  await tmux(
    'start-server', ';',
    ...optionArgs,
    'new-session', '-d', '-s', req.session, '-c', req.cwd, '-x', '160', '-y', '48', ...envArgs, req.command, ';',
    'set-option', '-t', exactTarget(req.session), '@tt_meta', req.meta,
  );
}

/** Bracketed paste keeps a multi-line message as one prompt; Enter then submits it. */
export async function typeIntoSession(session: string, text: string): Promise<void> {
  const buffer = `tt-msg-${session}`;
  await tmux('set-buffer', '-b', buffer, '--', text, ';', 'paste-buffer', '-p', '-d', '-b', buffer, '-t', exactTarget(session));
  await new Promise((resolve) => setTimeout(resolve, 300));
  await tmux('send-keys', '-t', exactTarget(session), 'Enter');
}

/** The visible screen only, not scrollback. */
export async function captureScreen(session: string): Promise<string> {
  return tmux('capture-pane', '-p', '-t', exactTarget(session));
}

/**
 * Types a command line into a session's shell and presses Enter. Sent right after the session
 * starts, it waits as typeahead until the shell is ready to read it.
 */
export async function runInSession(session: string, command: string): Promise<void> {
  await tmux('send-keys', '-t', exactTarget(session), '-l', command, ';', 'send-keys', '-t', exactTarget(session), 'Enter');
}

/** The screen plus up to `lines` of scrollback, wrapped lines joined. */
export async function captureHistory(session: string, lines: number): Promise<string> {
  return tmux('capture-pane', '-p', '-J', '-S', String(-lines), '-t', exactTarget(session));
}

/** Where Claude keeps this session's transcript, so search survives roomd restarts. */
export async function setSessionTranscript(session: string, path: string): Promise<void> {
  await tmux('set-option', '-t', exactTarget(session), '@tt_transcript', path);
}

export async function sessionTranscript(session: string): Promise<string> {
  return (await tmux('show-options', '-v', '-t', exactTarget(session), '@tt_transcript').catch(() => '')).trim();
}

/** Which agent program was last told about the room, so it's told once and not on every roomd restart. */
export async function setSessionIntroduced(session: string, tool: string): Promise<void> {
  await tmux('set-option', '-t', exactTarget(session), '@tt_introduced', tool);
}

export async function sessionIntroduced(session: string): Promise<string> {
  return (await tmux('show-options', '-v', '-t', exactTarget(session), '@tt_introduced').catch(() => '')).trim();
}

export async function setSessionMeta(session: string, meta: string): Promise<void> {
  await tmux('set-option', '-t', exactTarget(session), '@tt_meta', meta);
}

export async function killSession(session: string): Promise<void> {
  await tmux('kill-session', '-t', exactTarget(session));
}

const PANE_FORMAT = ['#{session_name}', '#{pane_tty}', '#{window_activity}', '#{pane_dead}', '#{pane_dead_status}', '#{@tt_meta}'].join('\t');

export async function listPanes(): Promise<PaneInfo[]> {
  let out: string;
  try {
    out = await tmux('list-panes', '-a', '-F', PANE_FORMAT);
  } catch {
    return []; // no server running yet
  }
  const seen = new Set<string>();
  const panes: PaneInfo[] = [];
  for (const line of out.split('\n')) {
    const [session, tty, activity, dead, status, meta] = line.split('\t');
    if (!session?.startsWith(SESSION_PREFIX) || seen.has(session)) continue;
    seen.add(session);
    panes.push({
      session,
      tty: (tty ?? '').replace(/^\/dev\//, ''),
      activityAt: Number(activity) * 1000,
      dead: dead === '1',
      exitStatus: status ? Number(status) : null,
      meta: meta ?? '',
    });
  }
  return panes;
}
