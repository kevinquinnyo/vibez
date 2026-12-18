import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import type { AdapterKind, AgentType, AgentTypeInput, IconSpec, ProfileInfo, ToolIcons } from '../shared/protocol.ts';
import { AGENT_ICON_PATH, deriveMatch, isShellCommand } from '../shared/protocol.ts';
import type { Tool } from './tools.ts';

/** Something the invite form can start. */
export interface Profile extends ProfileInfo {
  /** Shell command run inside the agent's tmux session. */
  command: string;
  env: Record<string, string>;
}

export interface Config {
  port: number;
  /** Generated hook settings and the saved music queue. */
  stateDir: string;
  playerName: string;
  defaultCwd: string;
  /** The three below are swapped in place when agent types are edited; read them through `config`. */
  profiles: Profile[];
  tools: Tool[];
  agentTypes: AgentType[];
}

/** An agent type as written in vibez.config.json; everything but id, name and command is optional. */
export interface AgentTypeEntry {
  id: string;
  name?: string;
  command?: string;
  integration?: AdapterKind;
  match?: string;
  icon?: IconSpec;
  env?: Record<string, string>;
  dj?: boolean;
  remote?: boolean;
}

interface ConfigFile {
  port?: number;
  playerName?: string;
  defaultCwd?: string;
  agentTypes?: AgentTypeEntry[];
  /** The format before agent types: still read, and replaced by agentTypes on the first edit. */
  profiles?: Array<{ id: string; label?: string; adapter?: AdapterKind; command: string; dj?: boolean; remote?: boolean }>;
  tools?: Array<{ id: string; label?: string; match: string; icon: string | ToolIcons; remote?: boolean }>;
}

export const PROJECT_ROOT = resolve(import.meta.dirname, '..', '..');

/** VIBEZ_<name>, or the same setting under an older name of the project (vibewith, turntable). */
export function envSetting(name: string): string | undefined {
  return process.env[`VIBEZ_${name}`] ?? process.env[`VIBEWITH_${name}`] ?? process.env[`TURNTABLE_${name}`];
}

/** The new name, unless only the old one (from before the rename) exists. */
function legacyOr(fresh: string, legacy: string): string {
  return !existsSync(fresh) && existsSync(legacy) ? legacy : fresh;
}

const configPath = () => envSetting('CONFIG') ?? legacyOr(join(PROJECT_ROOT, 'vibez.config.json'), join(PROJECT_ROOT, 'turntable.config.json'));

export function expandHome(path: string): string {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

const BUILT_IN_TYPES: AgentTypeEntry[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    integration: 'claude',
    icon: { idle: '/tools/claude.svg', working: '/tools/claude-working.svg' },
  },
  { id: 'shell', name: 'Shell', command: process.env.SHELL ?? 'sh' },
];
export const BUILT_IN_IDS: ReadonlySet<string> = new Set(BUILT_IN_TYPES.map((t) => t.id));

/** Agent types recognized without a logo of their own still need one on the laptop. */
const FALLBACK_ICON: IconSpec = { builtin: 'terminal', color: '#7ec8ff' };
const CLAUDE_ICONS = BUILT_IN_TYPES[0]!.icon!;

const isShell = isShellCommand;

const ENV_PREFIX = /^([A-Za-z_][A-Za-z0-9_]*)=(\S+)\s+/;

/** `A=1 B=2 cmd args` → env {A, B} and `cmd args`, so the editor shows them as separate fields. */
function splitEnvPrefix(command: string): { command: string; env: Record<string, string> } {
  const env: Record<string, string> = {};
  let rest = command.trim();
  for (let m = rest.match(ENV_PREFIX); m; m = rest.match(ENV_PREFIX)) {
    env[m[1]!] = m[2]!;
    rest = rest.slice(m[0].length);
  }
  return { command: rest, env };
}

function iconUrls(icon: IconSpec): ToolIcons {
  const url = (file: string) => (/^(https?:)?\//.test(file) ? file : `/tools/${file}`);
  if (typeof icon === 'string') return { idle: url(icon) };
  if ('builtin' in icon) return { idle: `${AGENT_ICON_PATH}/builtin/${icon.builtin}.svg?c=${encodeURIComponent(icon.color)}` };
  return Object.fromEntries(Object.entries(icon).map(([state, file]) => [state, url(file as string)])) as unknown as ToolIcons;
}

/** The old profiles + tools, as agent types: a tool joins the profile it would recognize. */
function fromLegacy(file: ConfigFile): AgentTypeEntry[] {
  const tools = (file.tools ?? []).map((t) => ({ ...t, used: false }));
  const types: AgentTypeEntry[] = (file.profiles ?? []).map((p) => {
    const { command, env } = splitEnvPrefix(p.command);
    const tool = tools.find((t) => new RegExp(t.match).test(command));
    if (tool) tool.used = true;
    return {
      id: p.id,
      name: p.label ?? p.id,
      command,
      ...(p.adapter === 'claude' ? { integration: 'claude' as const } : {}),
      ...(tool ? { match: tool.match, icon: tool.icon } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(p.dj ? { dj: true } : {}),
      ...(p.remote || tool?.remote ? { remote: true } : {}),
    };
  });
  // tools nothing launches: recognized when run by hand from a shell
  for (const t of tools.filter((t) => !t.used)) types.push({ id: t.id, name: t.label ?? t.id, command: '', match: t.match, icon: t.icon, ...(t.remote ? { remote: true } : {}) });
  return types;
}

function readFile(): ConfigFile {
  const path = configPath();
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as ConfigFile) : {};
}

function entriesOf(file: ConfigFile): AgentTypeEntry[] {
  return file.agentTypes ?? fromLegacy(file);
}

/** Configured types replace built-ins with the same id; built-ins nobody configured follow. */
function buildCatalog(file: ConfigFile): Pick<Config, 'profiles' | 'tools' | 'agentTypes'> {
  const configured = entriesOf(file);
  const configuredIds = new Set(configured.map((t) => t.id));
  const entries = [...configured, ...BUILT_IN_TYPES.filter((t) => !configuredIds.has(t.id))];

  const agentTypes = entries.map((e): AgentType => {
    const command = e.command ?? '';
    return {
      id: e.id,
      name: e.name || e.id,
      command,
      integration: e.integration ?? 'generic',
      match: e.match ?? '',
      derivedMatch: deriveMatch(command),
      icon: e.icon ?? null,
      env: e.env ?? {},
      dj: Boolean(e.dj),
      remote: Boolean(e.remote),
      builtIn: BUILT_IN_IDS.has(e.id),
      configured: configuredIds.has(e.id),
    };
  });

  const profiles = agentTypes
    .filter((t) => t.command)
    .map(
      (t): Profile => ({
        id: t.id,
        label: t.name,
        adapter: t.integration,
        command: t.command,
        env: Object.fromEntries(Object.entries(t.env).map(([k, v]) => [k, expandHome(v)])),
        shell: isShell(t.command),
        ...(t.dj ? { dj: true } : {}),
      }),
    );

  // one logo per program: e.g. "Claude (work)" and "Claude (personal)" both run claude, the first one wins
  const tools: Tool[] = [];
  const seen = new Set<string>();
  for (const t of agentTypes) {
    const source = t.match || t.derivedMatch;
    if (!source || seen.has(source)) continue;
    seen.add(source);
    let match: RegExp;
    try {
      match = new RegExp(source);
    } catch {
      continue; // a broken pattern only costs that type its logo
    }
    const icon = t.icon ?? (t.integration === 'claude' ? CLAUDE_ICONS : FALLBACK_ICON);
    tools.push({ id: t.id, label: t.name, match, icons: iconUrls(icon) });
  }

  return { profiles, tools, agentTypes };
}

export function loadConfig(): Config {
  const file = readFile();
  return {
    ...buildCatalog(file),
    port: Number(envSetting('PORT') ?? file.port ?? 4747),
    stateDir: resolve(expandHome(envSetting('STATE_DIR') ?? legacyOr(join(PROJECT_ROOT, '.vibez'), join(PROJECT_ROOT, '.turntable')))),
    playerName: file.playerName ?? userInfo().username,
    defaultCwd: expandHome(file.defaultCwd ?? process.cwd()),
  };
}

/** Re-reads agent types into the running config, so edits apply without restarting roomd. */
export function reloadCatalog(config: Config): void {
  Object.assign(config, buildCatalog(readFile()));
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Writes one agent type into the config file, keeping everything else in it. */
export function saveAgentType(input: AgentTypeInput): void {
  const name = input.name.replace(/[\u0000-\u001f]/g, '').trim();
  if (!name) throw new Error('Give the agent type a name');
  if (!ID.test(input.id)) throw new Error('Agent type ids are lowercase letters, digits and dashes');
  const command = input.command.replace(/[\u0000-\u001f]/g, ' ').trim();
  if (input.match) {
    try {
      new RegExp(input.match);
    } catch {
      throw new Error('“Recognize as” is not a valid regular expression');
    }
  }
  for (const key of Object.keys(input.env)) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`“${key}” isn’t a valid environment variable name`);

  const entry: AgentTypeEntry = {
    id: input.id,
    name,
    command,
    ...(input.integration !== 'generic' ? { integration: input.integration } : {}),
    ...(input.match ? { match: input.match } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(Object.keys(input.env).length ? { env: input.env } : {}),
    ...(input.dj ? { dj: true } : {}),
    ...(input.remote ? { remote: true } : {}),
  };
  const file = readFile();
  const entries = entriesOf(file);
  const at = entries.findIndex((t) => t.id === entry.id);
  if (at >= 0) entries[at] = entry;
  else entries.push(entry);
  writeAgentTypes(file, entries);
}

export function deleteAgentType(id: string): void {
  const file = readFile();
  writeAgentTypes(
    file,
    entriesOf(file).filter((t) => t.id !== id),
  );
}

function writeAgentTypes(file: ConfigFile, agentTypes: AgentTypeEntry[]): void {
  const { profiles: _profiles, tools: _tools, ...rest } = file;
  writeFileSync(configPath(), `${JSON.stringify({ ...rest, agentTypes }, null, 2)}\n`);
}

export function configFileExists(): boolean {
  return existsSync(configPath());
}

/** The first config, from the agent programs found on this machine; never overwrites one. */
export function writeInitialConfig(agentTypes: AgentTypeEntry[]): void {
  if (configFileExists()) return;
  writeFileSync(configPath(), `${JSON.stringify({ agentTypes }, null, 2)}\n`);
}

/** Stable per user and machine, so a future relay can tell hosts apart. */
export function localPlayerId(): string {
  return `${userInfo().username}@${hostname()}`;
}

