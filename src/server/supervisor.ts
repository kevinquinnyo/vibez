import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { type AdapterKind, type Agent, FLOOR_BOUNDS, type FloorSpot, MAX_AGENT_NAME_LENGTH, MAX_CO_DJS, MAX_VIBE_LENGTH, isDjCrew, normalizeAgentTags } from '../shared/protocol.ts';
import { type Adapter, shellQuote } from './adapters/adapter.ts';
import { PROJECT_ROOT, type Config, type Profile, expandHome } from './config.ts';
import { pickHandle } from './names.ts';
import type { Room } from './room.ts';
import { detectTool, foregroundCommands } from './tools.ts';
import { SESSION_PREFIX, captureScreen, killSession, listPanes, newSession, setSessionMeta, runInSession } from './tmux.ts';

export const TT_BIN_DIR = join(PROJECT_ROOT, 'bin');

const POLL_INTERVAL_MS = 1000;
/** Claude's question and permission prompts all end with this hint; it is gone once one closes. */
const OPEN_PROMPT = /esc to cancel/i;

/** What we persist on the tmux session so agents survive a roomd restart. */
interface AgentMeta {
  /** Missing on agents started before handles existed; assigned when adopted. */
  handle?: string;
  name: string;
  dj?: boolean;
  vibe?: string;
  tags?: string[];
  spot?: FloorSpot;
  profile: string;
  adapter: AdapterKind;
  cwd: string;
  seat: number;
  avatarSeed: string;
  ownerId: string;
  createdAt: number;
}

export interface SpawnRequest {
  profile: string;
  name?: string;
  cwd?: string;
  /** Straight into the booth. */
  dj?: boolean;
  vibe?: string;
  /** For shell profiles: a command line typed in at start, e.g. `claude --chrome`. */
  run?: string;
  /**
   * A first prompt passed on the command line (`claude "..."`), for programs that take one: they
   * submit it only once they're ready, after any trust-this-folder question.
   */
  promptArg?: string;
}

export const sessionName = (agentId: string): string => `${SESSION_PREFIX}${agentId}`;

function clampSpot(x: number, y: number): FloorSpot {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Bad floor position');
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)) * 10) / 10;
  return { x: clamp(x, FLOOR_BOUNDS.minX, FLOOR_BOUNDS.maxX), y: clamp(y, FLOOR_BOUNDS.minY, FLOOR_BOUNDS.maxY) };
}

function agentFromMeta(id: string, meta: AgentMeta & { handle: string }): Agent {
  return { id, ...meta, dj: meta.dj ?? false, vibe: meta.vibe ?? null, tags: meta.tags ?? [], spot: meta.spot ?? null, state: 'starting', bubble: null, lastAction: null, tempo: 0, tool: null };
}

function metaFromAgent(agent: Agent): AgentMeta {
  const { handle, name, dj, vibe, tags, spot, profile, adapter, cwd, seat, avatarSeed, ownerId, createdAt } = agent;
  return { handle, name, dj, ...(vibe ? { vibe } : {}), ...(tags.length ? { tags } : {}), ...(spot ? { spot } : {}), profile, adapter, cwd, seat, avatarSeed, ownerId, createdAt };
}

function parseMeta(raw: string): AgentMeta | null {
  try {
    return raw ? (JSON.parse(raw) as AgentMeta) : null;
  } catch {
    return null;
  }
}

export class Supervisor {
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  private readonly reservedSeats = new Set<number>();
  private readonly reservedHandles = new Set<string>();
  /** Agents whose Claude, started by hand in a shell, reports through hooks: last hook time. */
  private readonly claudeHookAt = new Map<string, number>();
  /** Consecutive polls without an open prompt on screen; the hook can arrive before it's drawn. */
  private readonly promptMissing = new Map<string, number>();

  constructor(
    private readonly room: Room,
    private readonly config: Config,
    private readonly adapters: Record<AdapterKind, Adapter>,
    private readonly hostUrl: string,
    private readonly claudeSettingsPath: string,
  ) {}

  async start(): Promise<void> {
    await this.poll();
    this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async spawn(req: SpawnRequest): Promise<Agent> {
    const profile = this.config.profiles.find((p) => p.id === req.profile);
    if (!profile) throw new Error(`Unknown profile "${req.profile}"`);

    const cwd = resolve(expandHome(req.cwd?.trim() || this.config.defaultCwd));
    const dir = await stat(cwd).catch(() => null);
    if (!dir?.isDirectory()) throw new Error(`Not a directory: ${cwd}`);

    if (req.dj) this.assertBoothSpace();
    const id = randomBytes(4).toString('hex');
    const seat = this.room.freeSeat(this.reservedSeats);
    const handle = this.newHandle();
    this.reservedSeats.add(seat);
    this.reservedHandles.add(handle.toLowerCase());
    try {
      return await this.launch(id, seat, handle, profile, cwd, req);
    } finally {
      this.reservedSeats.delete(seat);
      this.reservedHandles.delete(handle.toLowerCase());
    }
  }

  private newHandle(): string {
    const taken = new Set([...this.reservedHandles, ...this.room.all().map((a) => a.handle.toLowerCase())]);
    return pickHandle(taken);
  }

  private async launch(id: string, seat: number, handle: string, profile: Profile, cwd: string, req: SpawnRequest): Promise<Agent> {
    const vibe = req.vibe?.trim().slice(0, MAX_VIBE_LENGTH);
    const meta: AgentMeta & { handle: string } = {
      handle,
      name: req.name?.trim() || (req.dj ? 'DJ' : basename(cwd)),
      ...(req.dj ? { dj: true } : {}),
      ...(req.dj && vibe ? { vibe } : {}),
      profile: profile.id,
      adapter: profile.adapter,
      cwd,
      seat,
      avatarSeed: randomBytes(8).toString('hex'),
      ownerId: this.room.dj.id,
      createdAt: Date.now(),
    };

    await newSession({
      session: sessionName(id),
      cwd,
      // tmux ignores PATH from -e and uses its client's, so prepend it in the command itself
      command: `export PATH=${shellQuote(TT_BIN_DIR)}:"$PATH"; ${this.adapters[profile.adapter].launchCommand(profile.command)}${req.promptArg ? ` ${shellQuote(req.promptArg)}` : ''}`,
      env: { ...profile.env, VIBEZ_AGENT_ID: id, VIBEZ_URL: this.hostUrl, VIBEZ_CLAUDE_SETTINGS: this.claudeSettingsPath },
      meta: JSON.stringify(meta),
    });

    const run = req.run?.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    if (run && profile.shell) await runInSession(sessionName(id), run);

    const agent = agentFromMeta(id, meta);
    this.room.add(agent);
    return agent;
  }

  async rename(agentId: string, requested: string): Promise<void> {
    const agent = this.room.get(agentId);
    if (!agent) throw new Error('No such agent');
    const name = requested.replace(/[\u0000-\u001f]/g, '').trim();
    if (!name) throw new Error('Name cannot be empty');
    if (name.length > MAX_AGENT_NAME_LENGTH) throw new Error(`Name must be ${MAX_AGENT_NAME_LENGTH} characters or fewer`);

    await setSessionMeta(sessionName(agentId), JSON.stringify(metaFromAgent({ ...agent, name })));
    this.room.update(agentId, { name });
  }

  async setTags(agentId: string, requested: string[]): Promise<void> {
    const agent = this.room.get(agentId);
    if (!agent) throw new Error('No such agent');
    const tags = normalizeAgentTags(Array.isArray(requested) ? requested.filter((t) => typeof t === 'string') : []);
    await setSessionMeta(sessionName(agentId), JSON.stringify(metaFromAgent({ ...agent, tags })));
    this.room.update(agentId, { tags });
  }

  /** Put the agent somewhere on the floor, e.g. next to the agents it works with. */
  async move(agentId: string, x: number, y: number): Promise<void> {
    const agent = this.room.get(agentId);
    if (!agent) throw new Error('No such agent');
    const spot = clampSpot(x, y);
    await setSessionMeta(sessionName(agentId), JSON.stringify(metaFromAgent({ ...agent, spot })));
    this.room.update(agentId, { spot });
  }

  /** A hook proves Claude drives this agent, whatever profile started it. */
  noteClaudeHook(agentId: string): void {
    if (this.room.get(agentId)?.adapter !== 'claude') this.claudeHookAt.set(agentId, Date.now());
  }

  /** Hook-reported Claude beats the activity guess until Claude leaves the foreground. */
  private adapterFor(agent: Agent, tool: string | null, now: number): Adapter {
    const lastHook = this.claudeHookAt.get(agent.id);
    if (lastHook === undefined) return this.adapters[agent.adapter];
    // SessionStart can beat process detection by a poll or two
    if (tool !== 'claude' && now - lastHook > 5_000) {
      this.claudeHookAt.delete(agent.id);
      return this.adapters[agent.adapter];
    }
    return this.adapters.claude;
  }

  /** Esc on a question or permission prompt fires no hook, so check the screen instead. */
  private async lowerHandIfDismissed(agent: Agent): Promise<void> {
    const screen = await captureScreen(sessionName(agent.id)).catch(() => null);
    if (screen === null || OPEN_PROMPT.test(screen)) return void this.promptMissing.delete(agent.id);
    const misses = (this.promptMissing.get(agent.id) ?? 0) + 1;
    this.promptMissing.set(agent.id, misses);
    if (misses < 2) return;
    this.promptMissing.delete(agent.id);
    const stillWaiting = this.room.get(agent.id);
    if (stillWaiting?.state === 'needs_input') this.room.update(agent.id, { state: 'idle', bubble: null });
  }

  /** Returns whether anything changed. */
  async setDj(agentId: string, dj: boolean, landing?: FloorSpot): Promise<boolean> {
    const agent = this.room.get(agentId);
    if (!agent) throw new Error('No such agent');
    if (agent.dj === dj) return false;
    if (dj) this.assertBoothSpace();
    // crew go to the green room, which has no floor spots
    const patch = { dj, ...(!dj && landing && !isDjCrew(agent) ? { spot: clampSpot(landing.x, landing.y) } : {}) };
    await setSessionMeta(sessionName(agentId), JSON.stringify(metaFromAgent({ ...agent, ...patch })));
    this.room.update(agentId, patch);
    return true;
  }

  private assertBoothSpace(): void {
    if (this.room.all().filter((a) => a.dj).length >= MAX_CO_DJS) {
      throw new Error(`The booth fits ${MAX_CO_DJS} co-DJs. Take one off the booth first.`);
    }
  }

  dismiss(agentId: string): void {
    const agent = this.room.get(agentId);
    if (!agent) return;
    this.promptMissing.delete(agentId);
    this.room.update(agentId, { state: agent.state === 'needs_input' ? 'idle' : agent.state, bubble: null });
  }

  async kill(agentId: string): Promise<void> {
    const agent = this.room.get(agentId);
    if (!agent) return;
    await killSession(sessionName(agentId)).catch(() => {});
    this.adapters[agent.adapter].forget(agentId);
    this.room.remove(agentId);
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      // an agent launched while tmux was being listed would look vanished
      const knownBeforeListing = new Set(this.room.all().map((a) => a.id));
      const [panes, foreground] = await Promise.all([listPanes(), foregroundCommands()]);
      const now = Date.now();
      const live = new Set<string>();

      for (const pane of panes) {
        const id = pane.session.slice(SESSION_PREFIX.length);
        live.add(id);

        let agent = this.room.get(id);
        if (!agent) {
          const meta = parseMeta(pane.meta);
          if (!meta) continue;
          agent = { ...agentFromMeta(id, { ...meta, handle: meta.handle || this.newHandle() }), state: 'idle' };
          this.room.add(agent);
          if (!meta.handle) await setSessionMeta(pane.session, JSON.stringify(metaFromAgent(agent))).catch(() => {});
        }

        if (pane.dead) {
          this.room.update(id, { state: 'exited', bubble: `exited (${pane.exitStatus ?? '?'})`, tempo: 0, tool: null });
          continue;
        }

        const tool = detectTool(this.config.tools, foreground.get(pane.tty));
        const adapter = this.adapterFor(agent, tool, now);
        const patch = adapter.onTick(agent, pane, now);
        this.room.update(id, { ...patch, tool });
        if (adapter.kind === 'claude' && agent.state === 'needs_input') await this.lowerHandIfDismissed(agent);
      }

      for (const agent of this.room.all()) {
        if (!live.has(agent.id) && knownBeforeListing.has(agent.id)) {
          this.adapters[agent.adapter].forget(agent.id);
          this.claudeHookAt.delete(agent.id);
          this.room.remove(agent.id);
        }
      }
    } finally {
      this.polling = false;
    }
  }
}
