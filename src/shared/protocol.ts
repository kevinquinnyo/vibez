/**
 * Wire protocol between a room host (roomd) and room clients (browsers).
 * Everything carries an owner so a future relay can merge several hosts into one room.
 */

export type AgentState = 'starting' | 'idle' | 'working' | 'needs_input' | 'done' | 'exited';

export type AdapterKind = 'claude' | 'generic';

export interface Player {
  id: string;
  name: string;
  avatarSeed: string;
}

export interface Agent {
  id: string;
  ownerId: string;
  /** Unique in the room and how agents address each other, e.g. "Jingo". */
  handle: string;
  /** What it's for, e.g. "PROJ-123 login bug"; editable, defaults to the folder name. */
  name: string;
  profile: string;
  adapter: AdapterKind;
  cwd: string;
  state: AgentState;
  bubble: string | null;
  lastAction: string | null;
  /** Tool calls in the last minute; drives head-bob speed. */
  tempo: number;
  /** Id of the recognized program in the foreground of the agent's terminal, if any. */
  tool: string | null;
  /** In the booth: may queue and skip music with `vz music`. */
  dj: boolean;
  /** The DJ's personality and musical taste, given when inviting them. */
  vibe: string | null;
  /** Labels the human put on the agent, e.g. "floor manager", shown under its name. */
  tags: string[];
  /** Where the human put this agent on the floor, in percent of the floor; null: its seat's default spot. */
  spot: FloorSpot | null;
  seat: number;
  avatarSeed: string;
  createdAt: number;
}

/** A program the room recognizes, shown as a logo on the agent's laptop. */
export interface ToolIcons {
  idle: string;
  working?: string;
  done?: string;
  error?: string;
}

export interface ToolInfo {
  id: string;
  label: string;
  /** Logo URLs per agent state; missing states fall back to idle, and a lone idle logo pulses while working. */
  icons: ToolIcons;
}

/** Shapes drawn by roomd in any color, for agent types without a logo of their own. */
export const BUILTIN_ICONS = ['robot', 'spark', 'bolt', 'terminal', 'eye', 'globe', 'cloud', 'rocket', 'wrench', 'bug', 'flask', 'ghost'] as const;
export type BuiltinIcon = (typeof BUILTIN_ICONS)[number];
export const ICON_COLORS = ['#4ecdc4', '#ffcf5c', '#ff7f7f', '#c77dff', '#7ec8ff', '#8ee07a', '#ff9e6d', '#e8e4f0'] as const;
export const AGENT_ICON_PATH = '/agent-icons';

/**
 * A logo: a file name in web/public/tools/, a URL or path (uploads live under /agent-icons/),
 * one per state, or a built-in shape in a color.
 */
export type IconSpec = string | ToolIcons | { builtin: BuiltinIcon; color: string };

/** One kind of agent you can invite and that the room recognizes, as the editor sees it. */
export interface AgentType {
  id: string;
  name: string;
  /** What runs in the agent's terminal. Empty: never invited, only recognized when run from a shell. */
  command: string;
  integration: AdapterKind;
  /** Regex source the foreground command is tested against; empty: derived from the command. */
  match: string;
  /** What an empty `match` means for this command, to show in the editor. Empty for shells. */
  derivedMatch: string;
  icon: IconSpec | null;
  env: Record<string, string>;
  dj: boolean;
  /**
   * Runs its commands somewhere else (a cloud VM, a container, over ssh), so it can't run `vz`:
   * it writes requests like [[vz who]] in its replies and roomd reads them off its screen.
   */
  remote: boolean;
  /** Ships with vibez; deleting it from the config only resets it. */
  builtIn: boolean;
  /** Present in the config file (so deletable, or a changed built-in). */
  configured: boolean;
}

export type AgentTypeInput = Omit<AgentType, 'derivedMatch' | 'builtIn' | 'configured'>;

/** A command that is just a shell: a command can be typed into it at start, and it's never "a tool". */
export function isShellCommand(command: string): boolean {
  return /(^|\/)(zsh|bash|sh|fish|nu|pwsh|dash|ksh)(\s+-l)?$/.test(command.trim());
}

/** `A=1 ~/bin/my-agent --x` is recognized by its program name, wherever it was run from. Empty for shells. */
export function deriveMatch(command: string): string {
  const program = command.trim().split(/\s+/).find((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) ?? '';
  if (!program || isShellCommand(program)) return '';
  const name = (program.split('/').pop() ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return name ? `(^|/)${name}(\\.exe)?(\\s|$)` : '';
}

/** An agent worth inviting again: which program, as what, where, and what to tell it first. */
export interface SavedAgent {
  id: string;
  name: string;
  /** A profile id; falls back to the first profile if it has since been removed. */
  profile: string;
  role: string;
  /** Empty: the room's default folder. */
  cwd: string;
  /** Typed into a shell profile at start, e.g. `claude --chrome`. Empty for none. */
  run: string;
  prompt: string;
  createdAt: number;
}

export const MAX_PROMPT_LENGTH = 20_000;
export const PROMPT_SUGGESTION_PATH = '/api/prompt-suggestion';

export interface SearchHit {
  /** title: Claude's own name for the conversation; asked: a prompt from the human; summary: a compaction summary. */
  source: 'title' | 'summary' | 'asked' | 'screen';
  text: string;
}

export interface SearchResult {
  agentId: string;
  title: string | null;
  hits: SearchHit[];
}

export const SEARCH_PATH = '/api/search';

export interface FloorSpot {
  x: number;
  y: number;
}

/** Bounds a spot is clamped to, so an agent can't be dropped out of sight. */
export const FLOOR_BOUNDS = { minX: 4, maxX: 96, minY: -4, maxY: 80 } as const;

export interface ProfileInfo {
  id: string;
  label: string;
  adapter: AdapterKind;
  /** Preselected when inviting a DJ, e.g. a profile that runs a cheaper model. */
  dj?: boolean;
  /** Runs a plain shell, so a command can be typed into it at start ("then run"). */
  shell: boolean;
}

export interface Track {
  id: string;
  videoId: string;
  title: string;
  addedBy: string;
  /** Tapped in by a listener; YouTube doesn't expose tempo. */
  bpm: number | null;
}

/**
 * Playback is "positionSec at server time positionAt", so any number of clients
 * can derive the same live position and stay in sync.
 */
export interface MusicState {
  current: Track | null;
  queue: Track[];
  playing: boolean;
  positionSec: number;
  positionAt: number;
  /** Tracks DJs add that run longer than this get skipped; null lets anything play. */
  maxTrackMinutes: number | null;
}

export const DEFAULT_MAX_TRACK_MINUTES = 10;

/** A song someone liked, kept after it has played. */
export interface LikedTrack {
  videoId: string;
  title: string;
  /** Who queued it when it was liked. */
  addedBy: string;
  likedAt: number;
}

export const MIN_BPM = 40;
export const MAX_BPM = 220;

export function livePosition(music: MusicState, now: number): number {
  return music.playing ? music.positionSec + (now - music.positionAt) / 1000 : music.positionSec;
}

/** What an agent is working on, for `vz board` and the room. Its status and tags it writes itself with `vz status`. */
export interface AgentCard {
  status: string | null;
  /** Areas it touches, e.g. payments, auth, billing-api: shared tags flag an overlap. */
  touches: string[];
  repo: string | null;
  branch: string | null;
  /** Files it edited recently, newest first, relative to its repo when inside it. */
  files: string[];
  updatedAt: number | null;
}

/** Two agents whose work collides: same file, same tag, or same folder. */
export interface Overlap {
  a: string;
  b: string;
  reason: string;
}

export const MAX_STATUS_LENGTH = 200;
export const MAX_CARD_TAGS = 8;

/** An agent program vibez knows how to set up, offered when none is installed. */
export interface InstallableCli {
  name: string;
  install: string;
  url: string;
  /** The environment variable it reads an API key from, for people without a subscription login. */
  apiKey: string | null;
}

/** First-run state: what the room still needs, and whether to offer the welcome tour. */
export interface SetupState {
  /** No agent program on this machine that the room can invite: show how to install one. */
  needsAgentCli: boolean;
  installable: InstallableCli[];
  /** A fresh install that hasn't been welcomed: offer the tour, once. */
  welcome: boolean;
  /** The agent type that would run the tour guide, e.g. "Claude Code"; null when none can. */
  tourWith: string | null;
}

export interface RoomSnapshot {
  roomId: string;
  you: string;
  djId: string;
  players: Player[];
  agents: Agent[];
  profiles: ProfileInfo[];
  tools: ToolInfo[];
  defaultCwd: string;
  /** Folders agents were recently invited into, most recent first, with ~ for home. */
  recentFolders: string[];
  savedAgents: SavedAgent[];
  agentTypes: AgentType[];
  music: MusicState;
  cards: Record<string, AgentCard>;
  overlaps: Overlap[];
  /** The songs you liked, most recent first. */
  likes: LikedTrack[];
  setup: SetupState;
}

export type ServerEvent =
  | { type: 'room.snapshot'; room: RoomSnapshot }
  | { type: 'agent.joined'; agent: Agent }
  | { type: 'agent.updated'; agent: Agent }
  | { type: 'agent.left'; agentId: string }
  | { type: 'music.updated'; music: MusicState }
  | { type: 'setup.updated'; setup: SetupState }
  /** Only for the player whose likes they are. */
  | { type: 'likes.updated'; playerId: string; likes: LikedTrack[] }
  | { type: 'cards.updated'; cards: Record<string, AgentCard>; overlaps: Overlap[] }
  | { type: 'folders.updated'; recentFolders: string[] }
  | { type: 'agent.message'; fromId: string; toId: string }
  | { type: 'savedAgents.updated'; savedAgents: SavedAgent[] }
  /** Agent types were edited: what can be invited and what the room recognizes changed. */
  | { type: 'catalog.updated'; profiles: ProfileInfo[]; tools: ToolInfo[]; agentTypes: AgentType[] }
  /** An agent, asked to, wrote the prompt that would recreate it. */
  | { type: 'agent.promptDraft'; agentId: string; prompt: string }
  | { type: 'error'; message: string }
  /** Something worth a toast that isn't a failure. */
  | { type: 'notice'; message: string };

export type ClientCommand =
  | { type: 'agent.spawn'; profile: string; name?: string; cwd?: string; dj?: boolean; vibe?: string; run?: string; prompt?: string }
  | { type: 'savedAgent.save'; name: string; profile: string; role: string; cwd: string; run: string; prompt: string }
  | { type: 'savedAgent.delete'; id: string }
  | { type: 'agentType.save'; agentType: AgentTypeInput }
  /** Removes it from the config; a built-in type goes back to its defaults. */
  | { type: 'agentType.delete'; id: string }
  /** Ask the agent to write a reusable initial prompt for itself; it answers with `vz draft`. */
  | { type: 'agent.draftPrompt'; agentId: string }
  | { type: 'agent.kill'; agentId: string }
  | { type: 'agent.rename'; agentId: string; name: string }
  | { type: 'agent.setTags'; agentId: string; tags: string[] }
  /** Lower a raised hand / clear a bubble the room got wrong or you've already handled. */
  | { type: 'agent.dismiss'; agentId: string }
  /** `spot`: where on the floor they land when leaving the booth. */
  | { type: 'agent.setDj'; agentId: string; dj: boolean; spot?: FloorSpot }
  | { type: 'agent.move'; agentId: string; x: number; y: number }
  | { type: 'music.add'; url: string }
  | { type: 'music.play' }
  | { type: 'music.pause'; positionSec: number }
  | { type: 'music.skip' }
  | { type: 'music.shuffle' }
  /** Ask the next DJ in turn for music, optionally something in particular. */
  | { type: 'music.request'; text: string }
  | { type: 'music.remove'; trackId: string }
  /** `toIndex`: where in the queue it ends up, 0 for next. */
  | { type: 'music.move'; trackId: string; toIndex: number }
  | { type: 'music.ended'; trackId: string }
  /** A page learned the current track's length from the player; roomd skips it if it's over the limit. */
  | { type: 'music.duration'; trackId: string; durationSec: number }
  | { type: 'music.setMaxLength'; minutes: number | null }
  | { type: 'music.bpm'; trackId: string; bpm: number }
  /** Like the playing (or a queued) track; likes are per player and kept locally. */
  | { type: 'music.like'; trackId: string }
  | { type: 'music.unlike'; videoId: string }
  /** Queue a liked song again. */
  | { type: 'music.queueLiked'; videoId: string }
  /** First run: start the DJ and the tour guide. */
  | { type: 'setup.start' }
  /** First run: no tour, thanks. */
  | { type: 'setup.skip' }
  /** Look for agent programs again, e.g. after installing one. */
  | { type: 'setup.recheck' };

export const MAX_AGENT_NAME_LENGTH = 40;
/**
 * Invited as a DJ (with a vibe), not promoted from the floor: music crew, usually on a small, fast
 * model, so not one to hand development work. Off the booth they wait in the green room, not at a
 * desk, and the room leaves them out of broadcasts, the board and overlap warnings.
 */
export function isDjCrew(agent: Pick<Agent, 'vibe'>): boolean {
  return Boolean(agent.vibe);
}

export const MAX_AGENT_TAGS = 4;
export const MAX_AGENT_TAG_LENGTH = 24;

/** Trimmed, deduplicated (ignoring case) and cut to the limits. */
export function normalizeAgentTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_AGENT_TAG_LENGTH);
    if (tag && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out.slice(0, MAX_AGENT_TAGS);
}
/** Booth spots beside the human DJ. */
export const MAX_CO_DJS = 3;
export const MAX_VIBE_LENGTH = 500;
export const MAX_REQUEST_LENGTH = 300;

/** Client → host on /term/:agentId. Host → client frames are raw terminal output. */
export type TerminalClientMessage =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number };

export const ROOM_SOCKET_PATH = '/ws';
/** GET ?q=<partial path> → string[] of matching directories. */
export const FOLDER_COMPLETION_PATH = '/api/folders';
/** POST ?name=<file name>, body = the file → { path } of the saved copy. */
export const UPLOAD_PATH = '/api/upload';
export const TERMINAL_SOCKET_PREFIX = '/term/';
