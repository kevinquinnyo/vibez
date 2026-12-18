import './storage-migrate.ts';
import './style.css';
import {
  ICON_COLORS,
  isDjCrew,
  MAX_AGENT_NAME_LENGTH,
  MAX_AGENT_TAGS,
  MAX_AGENT_TAG_LENGTH,
  MAX_CO_DJS,
  FLOOR_BOUNDS,
  ROOM_SOCKET_PATH,
  type Agent,
  type AgentCard,
  type ClientCommand,
  type Overlap,
  type RoomSnapshot,
  type ServerEvent,
  type ToolInfo,
} from '../src/shared/protocol.ts';
import { agentSvg, carriedSvg, coDjSvg, djSvg, loungeSvg, speciesName } from './avatar.ts';
import { makeCarryable } from './carry.ts';
import { initSaveAgent, openSaveAgent, receiveDraft } from './saved-agents.ts';
import { initSearch } from './search.ts';
import { initTooltips } from './tooltip.ts';
import { initSetup, isAwaitedGuide, setSetup } from './setup.ts';
import { VIBES } from '../src/shared/vibes.ts';
import { initAgentTypes, refreshAgentTypes } from './agent-types.ts';
import { initFolderPicker, setRecentFolders } from './folders.ts';
import { activeTheme, initThemes } from './themes/index.ts';
import { beatPhaseOrigin, beatSeconds, initJukebox, isMusicPlaying, setLikes, setMusic } from './music.ts';
import { closeTerminal, onTerminalError, openAgentId, openTerminal, setTerminalTitle } from './terminal.ts';

const floor = document.querySelector<HTMLDivElement>('#floor')!;
const booth = document.querySelector<HTMLDivElement>('#booth')!;
const djFigure = booth.querySelector<HTMLDivElement>('.dj')!;
const djName = booth.querySelector<HTMLDivElement>('.dj-name')!;
const coDjs = booth.querySelector<HTMLDivElement>('.co-djs')!;
let coDjKey = '';
/** Agents that just joined, waiting for their figure to be drawn so it can make an entrance. */
const arriving = new Set<string>();
const ARRIVAL_MS = 2600;

function celebrateArrivals(): void {
  for (const id of arriving) {
    const el = elements.get(id) ?? coDjElements.get(id);
    if (!el) continue;
    arriving.delete(id);
    el.classList.add('arriving');
    const burst = document.createElement('div');
    burst.className = 'arrival-burst';
    burst.innerHTML = Array.from({ length: 12 }, (_, i) => `<i style="--a:${i * 30}deg;--d:${i % 3}"></i>`).join('');
    el.append(burst);
    setTimeout(() => {
      el.classList.remove('arriving');
      burst.remove();
    }, ARRIVAL_MS);
  }
}

/** Booth figures of agents who are DJing; they stand here instead of at their desks. */
const coDjElements = new Map<string, HTMLDivElement>();
const greenRoom = document.querySelector<HTMLDivElement>('#green-room')!;
const greenRoomSeats = greenRoom.querySelector<HTMLDivElement>('.gr-seats')!;
const greenRoomElements = new Map<string, HTMLDivElement>();
let greenRoomKey = '';
/** At a desk on the floor: not in the booth, and not DJ crew (who wait in the green room). */
const onFloor = (a: Agent) => !a.dj && !isDjCrew(a);
const spawnDialog = document.querySelector<HTMLDialogElement>('#spawn')!;
const spawnForm = spawnDialog.querySelector<HTMLFormElement>('form')!;
const toast = document.querySelector<HTMLDivElement>('#toast')!;
const emptyHint = document.querySelector<HTMLDivElement>('#empty-hint')!;

let room: RoomSnapshot | null = null;
let cards: Record<string, AgentCard> = {};
let overlaps: Overlap[] = [];
let tools = new Map<string, ToolInfo>();
const agents = new Map<string, Agent>();
const elements = new Map<string, HTMLDivElement>();
let socket: WebSocket | null = null;

// ---- connection -------------------------------------------------------------

/** Commands sent while roomd was restarting or the socket was reconnecting; delivered once it's back. */
const outbox: Array<{ cmd: ClientCommand; at: number }> = [];
/** Older than this and the click probably no longer means what it did. */
const OUTBOX_MAX_AGE_MS = 15_000;

function connect(retryDelay = 250): void {
  const url = new URL(ROOM_SOCKET_PATH, location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url);
  socket = ws;
  let opened = false;
  ws.onopen = () => {
    opened = true;
    document.body.classList.remove('offline');
    const now = Date.now();
    for (const { cmd, at } of outbox.splice(0)) if (now - at < OUTBOX_MAX_AGE_MS) ws.send(JSON.stringify(cmd));
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data as string) as ServerEvent);
  ws.onclose = () => {
    document.body.classList.add('offline');
    // back off only while roomd stays down; a restart after a good connection retries quickly
    const delay = opened ? 250 : retryDelay;
    setTimeout(() => connect(Math.min(delay * 2, 3000)), delay);
  };
}

function send(cmd: ClientCommand): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(cmd));
  else outbox.push({ cmd, at: Date.now() });
}

function handle(event: ServerEvent): void {
  switch (event.type) {
    case 'room.snapshot':
      room = event.room;
      tools = new Map(event.room.tools.map((t) => [t.id, t]));
      setRecentFolders(event.room.recentFolders);
      agents.clear();
      for (const agent of event.room.agents) agents.set(agent.id, agent);
      renderBooth();
      renderSavedAgents();
      setMusic(event.room.music);
      setLikes(event.room.likes ?? []);
      setSetup(event.room.setup);
      cards = event.room.cards;
      overlaps = event.room.overlaps;
      openFromHash();
      break;
    case 'cards.updated':
      cards = event.cards;
      overlaps = event.overlaps;
      break;
    case 'setup.updated':
      setSetup(event.setup);
      break;
    case 'likes.updated':
      if (event.playerId === room?.you) setLikes(event.likes);
      break;
    case 'music.updated':
      setMusic(event.music);
      break;
    case 'folders.updated':
      setRecentFolders(event.recentFolders);
      break;
    case 'catalog.updated':
      if (room) Object.assign(room, { profiles: event.profiles, tools: event.tools, agentTypes: event.agentTypes });
      tools = new Map(event.tools.map((t) => [t.id, t]));
      renderBooth();
      refreshAgentTypes();
      break;
    case 'savedAgents.updated':
      if (room) room.savedAgents = event.savedAgents;
      renderSavedAgents();
      break;
    case 'agent.promptDraft': {
      const agent = agents.get(event.agentId);
      if (agent) receiveDraft(agent, event.prompt);
      break;
    }
    case 'agent.message':
      flyPaperPlane(event.fromId, event.toId);
      break;
    case 'agent.joined':
      if (invitePending) clearInviteForm();
      arriving.add(event.agent.id);
      showToast(`👋 ${event.agent.handle} joined${event.agent.dj ? ' the booth' : ''} (${event.agent.name})`, 'info');
    // falls through
    case 'agent.updated':
      agents.set(event.agent.id, event.agent);
      // the tour guide gets its tag just after it joins
      if (isAwaitedGuide(event.agent)) openTerminal(event.agent);
      break;
    case 'agent.left':
      agents.delete(event.agentId);
      if (openAgentId() === event.agentId) closeTerminal();
      break;
    case 'notice':
      showToast(event.message, 'info');
      break;
    case 'error':
      invitePending = false; // most likely the invite failed: keep what was typed
      showToast(event.message);
      break;
  }
  renderFloor();
  renderBoothFull();
  celebrateArrivals();
}

// ---- rendering --------------------------------------------------------------

const ROW_SIZES = [4, 5, 6, 7, 8, 9];

function centerOutColumns(size: number): number[] {
  const center = (size - 1) / 2;
  return Array.from({ length: size }, (_, col) => col).sort(
    (a, b) => Math.abs(a - center) - Math.abs(b - center) || a - b,
  );
}

/** Fixed slots so agents never shuffle; each row fills from the middle out. */
function seatPosition(seat: number): { x: number; y: number; scale: number; row: number } {
  let row = 0;
  let index = seat;
  while (row < ROW_SIZES.length - 1 && index >= ROW_SIZES[row]!) index -= ROW_SIZES[row++]!;
  const size = ROW_SIZES[row]!;
  const col = centerOutColumns(size)[Math.min(index, size - 1)]!;
  const spread = 56 + row * 8;
  return {
    x: 50 - spread / 2 + (col + 0.5) * (spread / size),
    y: 6 + row * 22,
    scale: 0.82 + row * 0.07,
    row,
  };
}

/** Scale and stacking follow depth, so a moved agent fits in with the seated rows around it. */
function placement(agent: Agent): { x: number; y: number; scale: number; layer: number } {
  if (!agent.spot) {
    const pos = seatPosition(agent.seat);
    return { x: pos.x, y: pos.y, scale: pos.scale, layer: pos.row };
  }
  const depth = Math.max(0, (agent.spot.y - 6) / 22); // fractional row
  return { x: agent.spot.x, y: agent.spot.y, scale: 0.82 + depth * 0.07, layer: Math.min(9, depth) };
}

/** The floor spot whose agent would have its head under the pointer, which is where a carried agent is held. */
function floorSpotAt(at: { x: number; y: number }, el: HTMLElement | null): { x: number; y: number } {
  const box = floor.getBoundingClientRect();
  const headOffset = el ? el.getBoundingClientRect().height * 0.12 : 18;
  const x = ((at.x - box.left) / box.width) * 100;
  const y = ((at.y - headOffset - box.top) / box.height) * 100;
  return {
    x: Math.min(FLOOR_BOUNDS.maxX, Math.max(FLOOR_BOUNDS.minX, x)),
    y: Math.min(FLOOR_BOUNDS.maxY, Math.max(FLOOR_BOUNDS.minY, y)),
  };
}

function bobSeconds(agent: Agent): number {
  return Math.max(0.38, Math.min(0.9, 0.8 - agent.tempo * 0.02));
}

function renderAgent(agent: Agent): HTMLDivElement {
  let el = elements.get(agent.id);
  if (!el) {
    el = document.createElement('div');
    el.className = 'agent';
    el.innerHTML = `
      <div class="bubble"></div>
      <div class="figure">${agentSvg(agent.avatarSeed, activeTheme()?.costume)}</div>
      <div class="nameplate"><span class="handle-row"><span class="handle"></span><button type="button" class="tag-add" title="Add a tag, like &quot;floor manager&quot; or &quot;reviewer&quot;" aria-label="Add a tag">+</button></span><span class="tags"></span><span class="name" title="click to edit"></span><span class="action"></span></div>`;
    el.addEventListener('click', () => {
      const latest = agents.get(agent.id);
      if (latest) openTerminal(latest);
    });
    makeCarryable(el, {
      figure: () => carriedSvg(agent.avatarSeed, activeTheme()?.costume),
      // the booth makes them a DJ; anywhere else on the floor just moves them there
      zoneAt: (target) => target?.closest('#booth') ?? (target?.closest('#jukebox, dialog') ? null : (target?.closest('#room') ?? null)),
      drop: (zone, at) => {
        if (zone.id === 'booth') send({ type: 'agent.setDj', agentId: agent.id, dj: true });
        else send({ type: 'agent.move', agentId: agent.id, ...floorSpotAt(at, el!) });
      },
    });
    el.querySelector<HTMLDivElement>('.bubble')!.addEventListener('click', (e) => {
      e.stopPropagation();
      send({ type: 'agent.dismiss', agentId: agent.id });
    });
    el.querySelector<HTMLButtonElement>('.tag-add')!.addEventListener('click', (e) => {
      e.stopPropagation();
      startTagging(el!.querySelector<HTMLSpanElement>('.tags')!, agent.id);
    });
    el.querySelector<HTMLSpanElement>('.name')!.addEventListener('click', (e) => {
      e.stopPropagation();
      startRename(e.currentTarget as HTMLSpanElement, agent.id);
    });
    elements.set(agent.id, el);
    floor.append(el);
  }

  const pos = placement(agent);
  const tool = agent.tool ? tools.get(agent.tool) : undefined;
  const kept = ['search-match', 'arriving'].filter((c) => el!.classList.contains(c)).map((c) => ` ${c}`).join('');
  // a logo with no working variant of its own pulses instead
  const staticLogo = tool && !tool.icons.working ? ' static-logo' : '';
  el.className = `agent state-${agent.state}${tool ? ' has-tool' : ''}${staticLogo}${agent.dj ? ' is-dj' : ''}${kept}`;
  const logo = el.querySelector<SVGImageElement>('.laptop-logo')!;
  const icon = tool ? toolIcon(tool, agent) : '';
  if (logo.getAttribute('href') !== icon) logo.setAttribute('href', icon);
  el.style.setProperty('--x', `${pos.x}%`);
  el.style.setProperty('--y', `${pos.y}%`);
  el.style.setProperty('--scale', String(pos.scale));
  el.style.setProperty('--bob', `${beatSeconds() ?? bobSeconds(agent)}s`);
  el.style.zIndex = String(10 + Math.round(pos.layer));
  const card = cards[agent.id];
  const theirOverlaps = overlaps.flatMap((o) => {
    const other = agents.get(o.a === agent.id ? o.b : o.b === agent.id ? o.a : '');
    return other ? [`🧵 overlaps ${other.handle}: ${o.reason}`] : [];
  });
  el.title = [
    `${agent.handle}: ${agent.name}`,
    card?.status && `📝 ${card.status}`,
    card?.touches.length && card.touches.map((t) => `#${t}`).join(' '),
    agent.vibe && `vibe: ${agent.vibe}`,
    `${speciesName(agent.avatarSeed)}, ${agent.cwd}${card?.repo ? ` (${card.repo}${card.branch ? `@${card.branch}` : ''})` : ''}`,
    card?.files.length && `recently edited: ${card.files.slice(0, 4).join(', ')}`,
    ...theirOverlaps,
    tool?.label,
    agent.state.replace('_', ' '),
    agent.lastAction,
  ]
    .filter(Boolean)
    .join('\n');

  const bubble = el.querySelector<HTMLDivElement>('.bubble')!;
  bubble.textContent = agent.bubble ?? '';
  bubble.classList.toggle('show', Boolean(agent.bubble));
  bubble.title = agent.state === 'needs_input' ? 'click to lower their hand' : 'click to dismiss';
  const nameEl = el.querySelector<HTMLSpanElement>('.name')!;
  if (!nameEl.dataset.editing) nameEl.textContent = agent.name;
  renderTags(el.querySelector<HTMLSpanElement>('.tags')!, agent);
  el.querySelector('.handle')!.textContent = agent.dj ? `🎧 ${agent.handle}` : agent.handle;
  el.querySelector('.action')!.textContent = agent.lastAction ?? '';
  return el;
}

function flyPaperPlane(fromId: string, toId: string): void {
  const figureOf = (id: string) =>
    elements.get(id)?.querySelector('.figure') ?? coDjElements.get(id)?.querySelector('svg') ?? greenRoomElements.get(id)?.querySelector('svg');
  const from = figureOf(fromId);
  const to = figureOf(toId);
  if (!from || !to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const start = { x: a.left + a.width / 2, y: a.top + a.height * 0.45 };
  const end = { x: b.left + b.width / 2, y: b.top + b.height * 0.45 };
  const peak = Math.min(start.y, end.y) - 80;
  const facing = end.x >= start.x ? 1 : -1;

  const plane = document.createElement('div');
  plane.className = 'paper-plane';
  plane.innerHTML = `<svg viewBox="0 0 24 24"><path d="M2 11 L22 3 L15 21 L11 13 Z" fill="#fffaf0"/><path d="M11 13 L22 3" stroke="#c9bfae" stroke-width="1"/></svg>`;
  document.body.append(plane);
  const at = (x: number, y: number, turn: number) => ({ transform: `translate(${x}px, ${y}px) scaleX(${facing}) rotate(${turn}deg)` });
  plane
    .animate(
      [at(start.x, start.y, -20), at((start.x + end.x) / 2, peak, 0), at(end.x, end.y, 25)],
      { duration: 1400, easing: 'ease-in-out' },
    )
    .finished.then(() => plane.remove());
}

function toolIcon({ icons }: ToolInfo, agent: Agent): string {
  if (agent.state === 'working') return icons.working ?? icons.idle;
  if (agent.state === 'done') return icons.done ?? icons.idle;
  if (agent.state === 'exited') return icons.error ?? icons.idle;
  return icons.idle;
}

const FIT_CROWD_KEY = 'vibez.fitCrowd';
const fitCrowdBox = document.querySelector<HTMLInputElement>('#fit-crowd')!;
fitCrowdBox.checked = localStorage.getItem(FIT_CROWD_KEY) !== 'off';
fitCrowdBox.addEventListener('change', () => {
  localStorage.setItem(FIT_CROWD_KEY, fitCrowdBox.checked ? 'on' : 'off');
  fitCrowd();
});
/** Share of the floor agents may cover before they start shrinking, and how small they may get. */
const CROWD_COVERAGE = 0.32;
const MIN_CROWD_SCALE = 0.55;

/**
 * Shrinks everyone on the floor together once their combined size passes a share of the floor,
 * so a big window fits more agents at full size than a small one does.
 */
function fitCrowd(): void {
  let factor = 1;
  const sample = elements.values().next().value as HTMLDivElement | undefined;
  if (fitCrowdBox.checked && sample) {
    const width = sample.offsetWidth; // unscaled
    const covered = [...elements.values()].reduce((sum, el) => {
      const scale = Number(el.style.getPropertyValue('--scale')) || 1;
      return sum + (width * scale) ** 2 * 1.3; // figure plus nameplate is about 1.3 times as tall as wide
    }, 0);
    const room = floor.clientWidth * floor.clientHeight * CROWD_COVERAGE;
    if (covered > room) factor = Math.max(MIN_CROWD_SCALE, Math.sqrt(room / covered));
  }
  floor.style.setProperty('--crowd', factor.toFixed(3));
}
new ResizeObserver(() => {
  fitCrowd();
  drawOverlaps();
}).observe(floor);

const overlapLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
overlapLayer.classList.add('overlap-strings');
floor.prepend(overlapLayer);

/** A slack string between the desks of agents whose work overlaps; hover it for why. */
function drawOverlaps(): void {
  const box = floor.getBoundingClientRect();
  overlapLayer.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  const anchor = (id: string) => {
    const el = elements.get(id);
    const desk = el?.querySelector('.figure')?.getBoundingClientRect();
    return desk ? { x: desk.left + desk.width / 2 - box.left, y: desk.top + desk.height * 0.8 - box.top } : null;
  };
  overlapLayer.replaceChildren(
    ...overlaps.flatMap((o) => {
      const [a, b] = [anchor(o.a), anchor(o.b)];
      if (!a || !b) return [];
      const sag = Math.min(80, Math.hypot(b.x - a.x, b.y - a.y) * 0.18);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', `M${a.x},${a.y} Q${(a.x + b.x) / 2},${Math.max(a.y, b.y) + sag} ${b.x},${b.y}`);
      path.setAttribute('data-tip', `🧵 ${agents.get(o.a)?.handle} & ${agents.get(o.b)?.handle}\n${o.reason}`);
      return [path];
    }),
  );
}

function renderFloor(): void {
  // DJs leave their desks for the booth; their seat stays theirs for when they come back
  for (const [id, el] of elements) {
    if (!agents.has(id) || !onFloor(agents.get(id)!)) {
      el.remove();
      elements.delete(id);
    }
  }
  for (const agent of agents.values()) {
    if (onFloor(agent)) renderAgent(agent);
    setTerminalTitle(agent);
  }
  const working = [...agents.values()].some((a) => a.state === 'working');
  floor.classList.toggle('groove', isMusicPlaying());
  renderCoDjs();
  renderGreenRoom();
  booth.classList.toggle('live', working || isMusicPlaying());
  booth.style.setProperty('--bob', `${beatSeconds() ?? 0.5}s`);
  emptyHint.hidden = agents.size > 0;
  fitCrowd();
  drawOverlaps();
  alignHeadsToBeat();
}

/** Pin every bob animation to one beat origin so the whole room moves together, on the beat. */
function alignHeadsToBeat(): void {
  if (!beatSeconds()) return;
  const origin = beatPhaseOrigin();
  requestAnimationFrame(() => {
    for (const head of document.querySelectorAll<SVGGElement>('.state-working .head, .groove .head, #booth.live .head')) {
      for (const animation of head.getAnimations()) animation.startTime = origin;
    }
  });
}

/** Co-DJ slots alternate left and right of the booth, moving outward. */
function renderCoDjs(): void {
  const djs = [...agents.values()].filter((a) => a.dj).sort((a, b) => a.seat - b.seat);
  const key = `${activeTheme()?.id ?? ''}|${djs.map((a) => `${a.id}:${a.handle}`).join(',')}`;
  if (key !== coDjKey) {
    coDjKey = key;
    buildCoDjs(djs);
  }
  // what changes often: bubbles, raised hands, state
  for (const agent of djs) {
    const el = coDjElements.get(agent.id);
    if (!el) continue;
    el.className = el.className.replace(/ ?state-\S+/g, '') + ` state-${agent.state}`;
    const bubble = el.querySelector<HTMLDivElement>('.bubble')!;
    bubble.textContent = agent.bubble ?? '';
    bubble.classList.toggle('show', Boolean(agent.bubble));
    bubble.title = agent.state === 'needs_input' ? 'click to lower their hand' : 'click to dismiss';
    const vibe = el.querySelector<HTMLDivElement>('.co-dj-vibe')!;
    vibe.classList.toggle('none', !agent.vibe);
    vibe.textContent = agent.vibe ?? `No vibe given: promoted from the floor${agent.name ? ` (${agent.name})` : ''}`;
  }
}

function buildCoDjs(djs: Agent[]): void {
  coDjElements.clear();
  coDjs.replaceChildren(
    ...djs.map((agent, slot) => {
      const el = document.createElement('div');
      const crew = isDjCrew(agent);
      el.className = `co-dj ${slot % 2 === 0 ? 'left' : 'right'}${crew ? ' crew' : ''}`;
      el.style.setProperty('--step', String(Math.floor(slot / 2)));
      el.innerHTML = `<div class="bubble"></div>${coDjSvg(agent.avatarSeed, activeTheme()?.costume, crew)}<div class="co-dj-name"></div><div class="co-dj-vibe"></div><button type="button" class="co-dj-leave" aria-label="${crew ? 'To the green room' : 'Back to their desk'}">×</button>`;
      el.querySelector('.co-dj-name')!.textContent = agent.handle;
      el.querySelector('.co-dj-leave')!.addEventListener('click', (e) => {
        e.stopPropagation();
        send({ type: 'agent.setDj', agentId: agent.id, dj: false });
      });
      el.querySelector('.bubble')!.addEventListener('click', (e) => {
        e.stopPropagation();
        send({ type: 'agent.dismiss', agentId: agent.id });
      });
      el.addEventListener('click', () => {
        const latest = agents.get(agent.id);
        if (latest) openTerminal(latest);
      });
      coDjElements.set(agent.id, el);
      makeCarryable(el, {
        figure: () => carriedSvg(agent.avatarSeed, activeTheme()?.costume),
        // crew go to the green room wherever they're dropped; others land on the floor where dropped
        zoneAt: (target) => {
          if (crew && target?.closest('#green-room')) return greenRoom;
          if (!target || target.closest('#booth, #jukebox, dialog')) return null;
          return target.closest('#room') ? (crew ? greenRoom : target.closest('#room')) : null;
        },
        drop: (_zone, at) => send({ type: 'agent.setDj', agentId: agent.id, dj: false, ...(crew ? {} : { spot: floorSpotAt(at, null) }) }),
      });
      return el;
    }),
  );
}

/**
 * Off-duty DJ crew, on the couch next to the booth: a queue for the booth, not desks on the work
 * floor. Drag one onto the booth to put them back on.
 */
function renderGreenRoom(): void {
  const crew = [...agents.values()].filter((a) => !a.dj && isDjCrew(a)).sort((a, b) => a.seat - b.seat);
  greenRoom.hidden = !crew.length;
  const key = `${activeTheme()?.id ?? ''}|${crew.map((a) => `${a.id}:${a.handle}`).join(',')}`;
  if (key !== greenRoomKey) {
    greenRoomKey = key;
    greenRoomElements.clear();
    greenRoomSeats.replaceChildren(...crew.map(buildLounger));
  }
  for (const agent of crew) {
    const el = greenRoomElements.get(agent.id);
    if (!el) continue;
    el.className = `gr-member state-${agent.state}`;
    const bubble = el.querySelector<HTMLDivElement>('.bubble')!;
    bubble.textContent = agent.bubble ?? '';
    bubble.classList.toggle('show', Boolean(agent.bubble));
    bubble.title = agent.state === 'needs_input' ? 'click to lower their hand' : 'click to dismiss';
    el.title = `${agent.handle}: off duty\n🎧 ${agent.vibe}\nClick for their terminal. Drag onto the booth to DJ.`;
  }
}

function buildLounger(agent: Agent): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'gr-member';
  el.innerHTML = `<div class="bubble"></div>${loungeSvg(agent.avatarSeed, activeTheme()?.costume)}<div class="gr-name"></div>`;
  el.querySelector('.gr-name')!.textContent = agent.handle;
  el.querySelector('.bubble')!.addEventListener('click', (e) => {
    e.stopPropagation();
    send({ type: 'agent.dismiss', agentId: agent.id });
  });
  el.addEventListener('click', () => {
    const latest = agents.get(agent.id);
    if (latest) openTerminal(latest);
  });
  makeCarryable(el, {
    figure: () => carriedSvg(agent.avatarSeed, activeTheme()?.costume),
    zoneAt: (target) => target?.closest('#booth') ?? null,
    drop: () => send({ type: 'agent.setDj', agentId: agent.id, dj: true }),
  });
  greenRoomElements.set(agent.id, el);
  return el;
}

function renderBooth(): void {
  if (!room) return;
  const dj = room.players.find((p) => p.id === room!.djId);
  if (!dj) return;
  djFigure.innerHTML = djSvg(dj.avatarSeed, activeTheme()?.costume);
  djName.textContent = dj.name;

  const select = spawnForm.elements.namedItem('profile') as HTMLSelectElement;
  select.replaceChildren(...room.profiles.map((p) => new Option(p.label, p.id)));
  (spawnForm.elements.namedItem('cwd') as HTMLInputElement).placeholder = room.defaultCwd;
}

/** The same tag gets the same color on every agent, so "reviewer" reads as one group at a glance. */
function tagColor(tag: string): string {
  let hash = 0;
  for (const ch of tag.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return ICON_COLORS[hash % ICON_COLORS.length]!;
}

function renderTags(row: HTMLSpanElement, agent: Agent): void {
  const tags = agent.tags ?? [];
  const key = JSON.stringify(tags);
  if (row.dataset.editing || row.dataset.key === key) return;
  row.dataset.key = key;
  const pills = tags.map((tag) => {
    const pill = document.createElement('span');
    pill.className = 'tag';
    pill.style.setProperty('--tag', tagColor(tag));
    pill.textContent = tag;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'tag-remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove the ${tag} tag`);
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      send({ type: 'agent.setTags', agentId: agent.id, tags: tags.filter((t) => t !== tag) });
    });
    pill.append(remove);
    pill.addEventListener('click', (e) => e.stopPropagation());
    return pill;
  });
  row.replaceChildren(...pills);
  row.classList.toggle('empty', !tags.length);
  row.closest('.agent')!.querySelector<HTMLButtonElement>('.tag-add')!.hidden = tags.length >= MAX_AGENT_TAGS;
}

function startTagging(row: HTMLSpanElement, agentId: string): void {
  const input = document.createElement('input');
  input.className = 'rename tag-input';
  input.maxLength = MAX_AGENT_TAG_LENGTH;
  input.spellcheck = false;
  input.placeholder = 'tag';
  if (row.dataset.editing) return;
  row.dataset.editing = 'true';
  row.append(input);
  input.focus();

  let finished = false;
  const finish = (commit: boolean) => {
    if (finished) return;
    finished = true;
    delete row.dataset.editing;
    delete row.dataset.key; // redraw from the agent as the server has it
    const agent = agents.get(agentId);
    const tag = input.value.trim();
    if (commit && tag && agent) send({ type: 'agent.setTags', agentId, tags: [...(agent.tags ?? []), tag] });
    if (agent) renderTags(row, agent);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

function startRename(nameEl: HTMLSpanElement, agentId: string): void {
  if (nameEl.dataset.editing) return;
  const current = agents.get(agentId)?.name ?? '';
  const input = document.createElement('input');
  input.className = 'rename';
  input.value = current;
  input.maxLength = MAX_AGENT_NAME_LENGTH;
  input.spellcheck = false;
  nameEl.dataset.editing = 'true';
  nameEl.replaceChildren(input);
  input.focus();
  input.select();

  let finished = false;
  const finish = (commit: boolean) => {
    if (finished) return;
    finished = true;
    const name = input.value.trim();
    const changed = commit && name && name !== current;
    delete nameEl.dataset.editing;
    // Optimistic; the server's agent.updated (or an error re-render) settles it.
    nameEl.textContent = changed ? name : current;
    if (changed) send({ type: 'agent.rename', agentId, name });
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

/** `#agent=<id>` deep-links straight into an agent's terminal. */
function openFromHash(): void {
  const id = new URLSearchParams(location.hash.slice(1)).get('agent');
  const agent = id ? agents.get(id) : undefined;
  if (agent && openAgentId() !== agent.id) openTerminal(agent);
}

let toastTimer: number | undefined;
/** Errors by default; `info` for good news, like someone joining. */
function showToast(message: string, kind: 'error' | 'info' = 'error'): void {
  toast.textContent = message;
  toast.classList.toggle('info', kind === 'info');
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 4000);
}

// ---- controls ---------------------------------------------------------------


const profileSelect = spawnForm.elements.namedItem('profile') as HTMLSelectElement;
const boothFull = spawnForm.querySelector<HTMLDivElement>('.booth-full')!;
const inviteButton = spawnForm.querySelector<HTMLButtonElement>('button[value="spawn"]')!;
/** An invite was sent and its agent hasn't joined yet; the typed fields clear only once it does. */
let invitePending = false;

function clearInviteForm(): void {
  invitePending = false;
  (spawnForm.elements.namedItem('name') as HTMLInputElement).value = '';
  vibeField.value = '';
  promptField.value = '';
  runField.value = '';
  savedSelect.value = '';
  savedDelete.hidden = true;
}

const savedSelect = spawnForm.elements.namedItem('saved') as HTMLSelectElement;
const savedDelete = spawnForm.querySelector<HTMLButtonElement>('.saved-delete')!;
const promptField = spawnForm.elements.namedItem('prompt') as HTMLTextAreaElement;
const runField = spawnForm.elements.namedItem('run') as HTMLInputElement;

/** "Then run" only means something when the program is a shell to type it into. */
function showRunFieldFor(form: HTMLFormElement): void {
  const profile = room?.profiles.find((p) => p.id === (form.elements.namedItem('profile') as HTMLSelectElement).value);
  form.classList.toggle('shell-profile', Boolean(profile?.shell));
}
profileSelect.addEventListener('change', () => showRunFieldFor(spawnForm));

function renderSavedAgents(): void {
  const saved = room?.savedAgents ?? [];
  const chosen = savedSelect.value;
  savedSelect.replaceChildren(new Option('— start fresh —', ''), ...saved.map((s) => new Option(s.name, s.id)));
  savedSelect.value = saved.some((s) => s.id === chosen) ? chosen : '';
  savedDelete.hidden = !savedSelect.value;
  spawnForm.querySelector<HTMLDivElement>('.saved-agent-field')!.hidden = saved.length === 0;
}

/** Picking a saved agent fills the form; everything stays editable before inviting. */
savedSelect.addEventListener('change', () => {
  const saved = room?.savedAgents.find((s) => s.id === savedSelect.value);
  savedDelete.hidden = !saved;
  if (!saved) return;
  if (room?.profiles.some((p) => p.id === saved.profile)) profileSelect.value = saved.profile;
  showRunFieldFor(spawnForm);
  runField.value = saved.run;
  (spawnForm.elements.namedItem('name') as HTMLInputElement).value = saved.role || saved.name;
  (spawnForm.elements.namedItem('cwd') as HTMLInputElement).value = saved.cwd;
  promptField.value = saved.prompt;
});
savedDelete.addEventListener('click', () => {
  const saved = room?.savedAgents.find((s) => s.id === savedSelect.value);
  if (saved && confirm(`Forget the saved agent "${saved.name}"?`)) send({ type: 'savedAgent.delete', id: saved.id });
});

/** In DJ mode with the booth full: list the DJs so one can be sent back without leaving the form. */
function renderBoothFull(): void {
  const djs = [...agents.values()].filter((a) => a.dj);
  const full = spawnDialog.dataset.mode === 'dj' && djs.length >= MAX_CO_DJS;
  boothFull.hidden = !full;
  inviteButton.disabled = full;
  if (!full) return;
  const key = djs.map((a) => a.id).join(',');
  if (boothFull.dataset.key === key) return;
  boothFull.dataset.key = key;
  const note = document.createElement('p');
  note.textContent = `The booth is full (${MAX_CO_DJS} DJs). Take one off the booth to make room:`;
  boothFull.replaceChildren(
    note,
    ...djs.map((dj) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'booth-full-dj';
      button.textContent = `🎧 ${dj.handle} ×`;
      button.title = dj.vibe ? `${dj.handle}: ${dj.vibe}` : dj.handle;
      button.addEventListener('click', () => send({ type: 'agent.setDj', agentId: dj.id, dj: false }));
      return button;
    }),
  );
}
const vibeField = spawnForm.elements.namedItem('vibe') as HTMLTextAreaElement;
/** What was picked for agents, so a DJ invite's default doesn't stick to the next agent invite. */
let agentProfile = '';

function openInvite(asDj: boolean): void {
  if (spawnDialog.dataset.mode !== 'dj') agentProfile = profileSelect.value;
  spawnDialog.dataset.mode = asDj ? 'dj' : 'agent';
  vibeField.required = asDj;
  renderBoothFull();
  const djProfile = room?.profiles.find((p) => p.dj);
  if (asDj && djProfile) profileSelect.value = djProfile.id;
  else if (!asDj && agentProfile) profileSelect.value = agentProfile;
  showRunFieldFor(spawnForm);
  spawnDialog.showModal();
  if (asDj) vibeField.focus();
}

document.querySelector('#invite')!.addEventListener('click', () => openInvite(false));
document.querySelector('#invite-dj')!.addEventListener('click', () => openInvite(true));
spawnForm.querySelector('.vibe-dice')!.addEventListener('click', () => {
  const others = VIBES.filter((v) => v !== vibeField.value);
  vibeField.value = others[Math.floor(Math.random() * others.length)]!;
});

spawnForm.addEventListener('submit', (e) => {
  if ((e.submitter as HTMLButtonElement | null)?.value !== 'spawn') return;
  const data = new FormData(spawnForm);
  const asDj = spawnDialog.dataset.mode === 'dj';
  send({
    type: 'agent.spawn',
    profile: String(data.get('profile')),
    ...(asDj
      ? { dj: true, vibe: String(data.get('vibe') ?? '') }
      : {
          name: String(data.get('name') ?? ''),
          cwd: String(data.get('cwd') ?? ''),
          run: spawnForm.classList.contains('shell-profile') ? String(data.get('run') ?? '') : '',
          prompt: String(data.get('prompt') ?? ''),
        }),
  });
  invitePending = true;
});

initFolderPicker(spawnForm, () => {
  spawnForm.requestSubmit(spawnForm.querySelector<HTMLButtonElement>('button[value="spawn"]'));
  spawnDialog.close();
});

document.querySelector('#term-overlay .term-save')!.addEventListener('click', () => {
  const agent = agents.get(openAgentId() ?? '');
  if (agent) void openSaveAgent(agent);
});

document.querySelector('#term-overlay .term-kick')!.addEventListener('click', () => {
  const id = openAgentId();
  const agent = id ? agents.get(id) : undefined;
  if (!agent || !confirm(`Kick ${agent.name}? This ends its session.`)) return;
  send({ type: 'agent.kill', agentId: agent.id });
  closeTerminal();
});

/** Avatars are drawn once per agent, so a costume change means building them again. */
function redrawAvatars(): void {
  for (const el of elements.values()) el.remove();
  elements.clear();
  coDjKey = '';
  renderBooth();
  renderFloor();
}

initThemes(redrawAvatars);
initJukebox({ send, toast: showToast, onBeatChange: renderFloor });
onTerminalError(showToast);
initAgentTypes({ send, agentTypes: () => room?.agentTypes ?? [], toast: showToast });
initSaveAgent({ send, profiles: () => room?.profiles ?? [], toast: (message) => showToast(message, 'info'), onProfileChange: showRunFieldFor });
initSetup(send);
initTooltips();
initSearch({
  agents: () => [...agents.values()],
  figuresOf: (id) => [elements.get(id), coDjElements.get(id)].filter((el): el is HTMLDivElement => Boolean(el)),
  open: openTerminal,
  busy: () => openAgentId() !== null || spawnDialog.open,
});
connect();
