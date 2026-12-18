import { EventEmitter } from 'node:events';
import type { Agent, AgentCard, AgentType, LikedTrack, Overlap, SetupState, MusicState, Player, ProfileInfo, RoomSnapshot, SavedAgent, ServerEvent, ToolInfo } from '../shared/protocol.ts';
import { DEFAULT_MAX_TRACK_MINUTES, isDjCrew } from '../shared/protocol.ts';

export type AgentPatch = Partial<Pick<Agent, 'name' | 'state' | 'bubble' | 'lastAction' | 'tempo' | 'tool' | 'dj' | 'spot' | 'tags'>>;

export class Room extends EventEmitter<{ event: [ServerEvent] }> {
  private readonly agents = new Map<string, Agent>();
  private readonly players = new Map<string, Player>();
  private music: MusicState | null = null;
  private recentFolders: string[] = [];
  private savedAgents: SavedAgent[] = [];
  private likes = new Map<string, LikedTrack[]>();
  private setup: SetupState = { needsAgentCli: false, installable: [], welcome: false, tourWith: null };
  private cards: Record<string, AgentCard> = {};
  private overlaps: Overlap[] = [];

  constructor(
    readonly id: string,
    readonly dj: Player,
    private profiles: ProfileInfo[],
    private tools: ToolInfo[],
    private agentTypes: AgentType[],
    private readonly defaultCwd: string,
  ) {
    super();
    this.players.set(dj.id, dj);
  }

  snapshot(forPlayerId: string): RoomSnapshot {
    return {
      roomId: this.id,
      you: forPlayerId,
      djId: this.dj.id,
      players: [...this.players.values()],
      agents: [...this.agents.values()],
      profiles: this.profiles,
      tools: this.tools,
      defaultCwd: this.defaultCwd,
      recentFolders: this.recentFolders,
      savedAgents: this.savedAgents,
      agentTypes: this.agentTypes,
      cards: this.cards,
      overlaps: this.overlaps,
      likes: this.likes.get(forPlayerId) ?? [],
      setup: this.setup,
      music: this.music ?? { current: null, queue: [], playing: false, positionSec: 0, positionAt: Date.now(), maxTrackMinutes: DEFAULT_MAX_TRACK_MINUTES },
    };
  }

  get(agentId: string): Agent | undefined {
    return this.agents.get(agentId);
  }

  all(): Agent[] {
    return [...this.agents.values()];
  }

  /** Callers spawning concurrently pass seats they've claimed but not yet added. */
  freeSeat(reserved: ReadonlySet<number> = new Set()): number {
    // DJ crew sit in the green room, never at a desk
    const taken = new Set([...reserved, ...this.all().filter((a) => !isDjCrew(a)).map((a) => a.seat)]);
    let seat = 0;
    while (taken.has(seat)) seat++;
    return seat;
  }

  add(agent: Agent): void {
    this.agents.set(agent.id, agent);
    this.emit('event', { type: 'agent.joined', agent });
  }

  update(agentId: string, patch: AgentPatch): void {
    const agent = this.agents.get(agentId);
    if (!agent) return;
    const changed = (Object.keys(patch) as Array<keyof AgentPatch>).some((k) => agent[k] !== patch[k]);
    if (!changed) return;
    const next = { ...agent, ...patch };
    this.agents.set(agentId, next);
    this.emit('event', { type: 'agent.updated', agent: next });
  }

  setMusic(music: MusicState): void {
    this.music = music;
    this.emit('event', { type: 'music.updated', music });
  }

  setCatalog(profiles: ProfileInfo[], tools: ToolInfo[], agentTypes: AgentType[]): void {
    this.profiles = profiles;
    this.tools = tools;
    this.agentTypes = agentTypes;
    this.emit('event', { type: 'catalog.updated', profiles, tools, agentTypes });
  }

  setCards(cards: Record<string, AgentCard>, overlaps: Overlap[]): void {
    this.cards = cards;
    this.overlaps = overlaps;
    this.emit('event', { type: 'cards.updated', cards, overlaps });
  }

  setSetup(setup: SetupState): void {
    this.setup = setup;
    this.emit('event', { type: 'setup.updated', setup });
  }

  setLikes(playerId: string, likes: LikedTrack[]): void {
    this.likes.set(playerId, likes);
    this.emit('event', { type: 'likes.updated', playerId, likes });
  }

  setSavedAgents(savedAgents: SavedAgent[]): void {
    this.savedAgents = savedAgents;
    this.emit('event', { type: 'savedAgents.updated', savedAgents });
  }

  setRecentFolders(recentFolders: string[]): void {
    this.recentFolders = recentFolders;
    this.emit('event', { type: 'folders.updated', recentFolders });
  }

  remove(agentId: string): void {
    if (this.agents.delete(agentId)) this.emit('event', { type: 'agent.left', agentId });
  }
}
