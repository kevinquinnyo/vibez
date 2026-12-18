import { randomInt } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { extname, isAbsolute, join, normalize } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  type Agent,
  type AgentType,
  type SetupState,
  type ClientCommand,
  AGENT_ICON_PATH,
  FOLDER_COMPLETION_PATH,
  MAX_PROMPT_LENGTH,
  PROMPT_SUGGESTION_PATH,
  SEARCH_PATH,
  MAX_REQUEST_LENGTH,
  type MusicState,
  ROOM_SOCKET_PATH,
  UPLOAD_PATH,
  type ServerEvent,
  TERMINAL_SOCKET_PREFIX,
  isDjCrew,
} from '../shared/protocol.ts';
import { createClaudeAdapter, type ClaudeHookPayload, writeClaudeHookSettings } from './adapters/claude.ts';
import { genericAdapter } from './adapters/generic.ts';
import { RecentFolders, abbreviateHome, completeFolder } from './folders.ts';
import { Jukebox } from './jukebox.ts';
import { PROJECT_ROOT, configFileExists, loadConfig, localPlayerId, deleteAgentType, reloadCatalog, saveAgentType, writeInitialConfig } from './config.ts';
import { KNOWN_CLIS, STARTER_TRACKS, SetupMarker, canRunType, detectClis, initialAgentTypes, tourPrompt } from './setup.ts';
import { VIBES } from '../shared/vibes.ts';
import { Room } from './room.ts';
import { AgentSearch } from './search.ts';
import { IconStore, MAX_ICON_BYTES, builtinIconSvg } from './icons.ts';
import { MAX_MESSAGE_LENGTH, Postbox, SendError, djHired, djNudge,
  boardNews, djRequest, djWelcome, draftRequest, overlapWarning, remoteIntro, roomIntro, tagList, trackTooLong } from './postbox.ts';
import { ScreenRequests } from './screen-requests.ts';
import { SavedAgents } from './saved-agents.ts';
import { Likes } from './likes.ts';
import { Cards, normalizeTags } from './cards.ts';
import { Supervisor, TT_BIN_DIR, sessionName } from './supervisor.ts';
import { captureHistory, checkTmux, sessionIntroduced, setSessionIntroduced, typeIntoSession } from './tmux.ts';
import { MAX_UPLOAD_BYTES, Uploads } from './uploads.ts';
import { bridgeTerminal } from './terminal.ts';

const HOST = '127.0.0.1';
const MAX_HOOK_BODY_BYTES = 1_000_000;
const isDev = process.env.NODE_ENV !== 'production';

// a fresh install configures itself from the agent programs on this machine
if (!configFileExists()) writeInitialConfig(initialAgentTypes(detectClis()));
const config = loadConfig();
/** A room with history of its own is no first run, so it never gets the welcome tour. */
const freshState = !['music.json', 'cards.json', 'saved-agents.json', 'likes.json', 'recent-folders.json'].some((f) => existsSync(join(config.stateDir, f)));
const setupMarker = new SetupMarker(join(config.stateDir, 'setup.json'));
const hostUrl = `http://${HOST}:${config.port}`;
/** YouTube refuses many music videos to pages served from a bare IP, so the room lives on localhost. */
const roomUrl = `http://localhost:${config.port}`;
const allowedOrigins = new Set([hostUrl, roomUrl]);

const localPlayer = { id: localPlayerId(), name: config.playerName, avatarSeed: localPlayerId() };
/** The invite form needs only these; the full agent types (commands, environment) go to the editor. */
const profileInfo = () => config.profiles.map(({ id, label, adapter, shell, dj }) => ({ id, label, adapter, shell, ...(dj ? { dj } : {}) }));
const toolInfo = () => config.tools.map(({ id, label, icons }) => ({ id, label, icons }));
const room = new Room('local', localPlayer, profileInfo(), toolInfo(), config.agentTypes, config.defaultCwd);
const claudeSettingsPath = writeClaudeHookSettings(config.stateDir, join(TT_BIN_DIR, 'vz'));
const claude = createClaudeAdapter(claudeSettingsPath);
// declared before the jukebox, whose change callback reads them
let nudgedFor: string | null = null;
let djTurn = 0;
const jukebox = new Jukebox(join(config.stateDir, 'music.json'), (music) => {
  room.setMusic(music);
  nudgeNextDj(music);
});
room.setMusic(jukebox.snapshot());
const recentFolders = new RecentFolders(join(config.stateDir, 'recent-folders.json'));
const publishRecentFolders = () => room.setRecentFolders(recentFolders.list().map(abbreviateHome));
const savedAgents = new SavedAgents(join(config.stateDir, 'saved-agents.json'));
room.setSavedAgents(savedAgents.list());
const likes = new Likes(join(config.stateDir, 'likes.json'));
room.setLikes(localPlayer.id, likes.list(localPlayer.id));
publishRecentFolders();
const supervisor = new Supervisor(room, config, { claude, generic: genericAdapter }, hostUrl, claudeSettingsPath);
const agentSearch = new AgentSearch();
room.on('event', (event: ServerEvent) => {
  if (event.type === 'agent.left') agentSearch.forget(event.agentId);
});
const screenRequests = new ScreenRequests(
  join(config.stateDir, 'screen-requests.json'),
  (agentId, lines) => captureHistory(sessionName(agentId), lines),
  (agentId, args) => runScreenRequest(agentId, args),
);
const postbox = new Postbox(room, (to, text) => {
  screenRequests.expect(to.id, text);
  return typeIntoSession(sessionName(to.id), text);
});
setInterval(() => void postbox.flush(), 1000);
/** Agent types that run their commands elsewhere talk to the room through their screen instead of `vz`. */
const isRemote = (agent: Agent) => Boolean(agent.tool && config.agentTypes.find((t) => t.id === agent.tool)?.remote);
let scanning = false;
setInterval(() => {
  if (scanning) return;
  scanning = true;
  void Promise.all(room.all().filter(isRemote).map((a) => screenRequests.scan(a.id))).finally(() => (scanning = false));
}, 1500);
room.on('event', (event: ServerEvent) => {
  if (event.type === 'agent.left') screenRequests.forget(event.agentId);
});
room.on('event', (event: ServerEvent) => {
  if (event.type === 'agent.updated' || event.type === 'agent.joined') {
    void introduce(event.agent);
    announceBoard(event.agent);
  }
  if (event.type === 'agent.joined') cards.refresh();
  if (event.type === 'agent.left') cards.forget(event.agentId);
});
const cards = new Cards(
  join(config.stateDir, 'cards.json'),
  () => room.all(),
  (all, overlaps) => room.setCards(all, overlaps),
  (agent, other, overlap) => {
    postbox.announce(agent, overlapWarning(other, overlap.reason));
    if (agent.id === overlap.a) room.emit('event', { type: 'notice', message: `🧵 ${agent.handle} and ${other.handle} overlap: ${overlap.reason}` });
  },
);
cards.refresh();
/** Agents started before the room board existed never heard of it; tell each once, when it next runs an agent program. */
const BOARD_LAUNCHED_AT = 1797536333000;
const boardAnnouncedPath = join(config.stateDir, 'board-announced.json');
const boardAnnounced = new Set<string>(existsSync(boardAnnouncedPath) ? (JSON.parse(readFileSync(boardAnnouncedPath, 'utf8')) as string[]) : []);
function announceBoard(agent: Agent): void {
  if (!agent.tool || agent.dj || agent.createdAt >= BOARD_LAUNCHED_AT || boardAnnounced.has(agent.id)) return;
  boardAnnounced.add(agent.id);
  writeFileSync(boardAnnouncedPath, JSON.stringify([...boardAnnounced]));
  postbox.announce(agent, boardNews());
}

/** Agent ids whose current program has been told about the room (or is being checked). */
const introduced = new Map<string, string>();

/**
 * Claude agents hear about the room and `vz` from their SessionStart hook. Other agent programs have no hook,
 * so once roomd recognizes one running, the same intro is typed in as its first room message.
 */
async function introduce(agent: Agent): Promise<void> {
  const tool = agent.tool;
  const type = tool ? config.agentTypes.find((t) => t.id === tool) : undefined;
  if (!tool || !type || type.integration === 'claude') return;
  // a type switched to remote later needs telling again: it was taught a `vz` it can't run
  const key = type.remote ? `${tool}:screen` : tool;
  if (introduced.get(agent.id) === key) return;
  introduced.set(agent.id, key);
  const session = sessionName(agent.id);
  if ((await sessionIntroduced(session)) === key) return;
  await setSessionIntroduced(session, key);
  postbox.announce(agent, type.remote ? remoteIntro(agent, localPlayer.name) : roomIntro(agent, localPlayer.name, join(TT_BIN_DIR, 'vz')));
}
const uploads = new Uploads(join(config.stateDir, 'uploads'));
const iconStore = new IconStore(join(config.stateDir, 'agent-icons'));

const server = http.createServer();
const vite = isDev
  ? await (await import('vite')).createServer({
      configFile: join(PROJECT_ROOT, 'vite.config.ts'),
      root: join(PROJECT_ROOT, 'web'),
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
    })
  : null;

server.on('request', (req, res) => {
  const url = new URL(req.url ?? '/', hostUrl);
  // vz and tt were vz's names before the renames; agents may run an old copy for a moment
  url.pathname = url.pathname.replace(/^\/(?:tt|vz)\//, '/vz/');
  const hookMatch = url.pathname.match(/^\/hooks\/claude\/([a-f0-9]+)$/);
  if (req.method === 'POST' && hookMatch?.[1]) return handleClaudeHook(req, res, hookMatch[1]);
  if (req.method === 'GET' && url.pathname === FOLDER_COMPLETION_PATH) return void handleFolderCompletion(req, res, url);
  if (req.method === 'GET' && url.pathname === SEARCH_PATH) return void handleSearch(req, res, url);
  if (req.method === 'GET' && url.pathname === PROMPT_SUGGESTION_PATH) return void handlePromptSuggestion(req, res, url);
  if (url.pathname === '/vz/who' || url.pathname === '/vz/send' || url.pathname === '/vz/broadcast' || url.pathname === '/vz/draft') return handleTt(req, res, url);
  if (url.pathname === '/vz/status' || url.pathname === '/vz/board' || url.pathname === '/vz/card') return void handleTtCards(req, res, url);
  if (url.pathname.startsWith('/vz/music')) return handleTtMusic(req, res, url);
  if (req.method === 'POST' && url.pathname === UPLOAD_PATH) return handleUpload(req, res, url);
  if (req.method === 'POST' && url.pathname === AGENT_ICON_PATH) return handleIconUpload(req, res, url);
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith(`${AGENT_ICON_PATH}/`)) return serveAgentIcon(res, url);
  if (req.method === 'GET' && req.headers.host === `${HOST}:${config.port}`) {
    res.writeHead(302, { location: `${roomUrl}${req.url ?? '/'}` }).end();
    return;
  }
  if (vite) return vite.middlewares(req, res);
  serveStatic(url.pathname, res);
});

/** Other sites fail the Host or fetch-site check, so only the room's own page can read the answer. */
function fromRoomPage(req: http.IncomingMessage): boolean {
  const sameSite = !req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin';
  return allowedOrigins.has(`http://${req.headers.host}`) && sameSite;
}

/** Agents' screens and prompts: the room's own page only. */
async function handleSearch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  if (!fromRoomPage(req)) {
    res.writeHead(403).end();
    return;
  }
  const query = (url.searchParams.get('q') ?? '').slice(0, 200);
  const results = await agentSearch.search(room.all(), query);
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(results));
}

/** A starting point for saving an agent: what the human first asked it, from Claude's transcript. */
async function handlePromptSuggestion(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  if (!fromRoomPage(req)) {
    res.writeHead(403).end();
    return;
  }
  const agentId = url.searchParams.get('agent') ?? '';
  const prompts = room.get(agentId) ? await agentSearch.firstPrompts(agentId, 3) : [];
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ prompt: prompts.join('\n\n') }));
}

/** Lists directory names, so only the room's own page may ask. */
async function handleFolderCompletion(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  if (!fromRoomPage(req)) {
    res.writeHead(403).end();
    return;
  }
  const suggestions = await completeFolder(url.searchParams.get('q') ?? '');
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(suggestions));
}

/**
 * `vz` from inside an agent session. The custom header can't be sent cross-site without a
 * preflight we never grant, and an Origin header means a browser: either way web pages are out.
 */
function handleTt(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  const reply = (status: number, text: string): void => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
  };
  const me = room.get(String(req.headers['x-vibez-agent'] ?? req.headers['x-vibewith-agent'] ?? ''));
  if (req.headers.origin || !me) return reply(403, 'vz only works from inside a vibez agent session.');

  if (url.pathname === '/vz/who' && req.method === 'GET') return reply(200, postbox.directory(me));
  if (req.method !== 'POST') return reply(405, 'Use POST.');

  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk: string) => {
    body += chunk;
    if (body.length > Math.max(MAX_MESSAGE_LENGTH * 4, MAX_PROMPT_LENGTH * 2)) req.destroy();
  });
  req.on('end', () => {
    if (url.pathname === '/vz/draft') {
      const prompt = body.trim();
      if (!prompt) return reply(400, 'Send the prompt on stdin: vz draft <<\'EOF\' ... EOF');
      if (prompt.length > MAX_PROMPT_LENGTH) return reply(400, `Keep it under ${MAX_PROMPT_LENGTH} characters.`);
      room.emit('event', { type: 'agent.promptDraft', agentId: me.id, prompt });
      return reply(200, `Thanks: ${localPlayer.name} will see your draft in the save form.`);
    }
    try {
      reply(200, url.pathname === '/vz/broadcast' ? broadcastFrom(me, body) : sendFrom(me, url.searchParams.get('to') ?? '', body));
    } catch (err) {
      reply(err instanceof SendError ? 400 : 500, err instanceof Error ? err.message : String(err));
    }
  });
}

/** Throws SendError for anything the sender got wrong. */
function sendFrom(me: Agent, toHandle: string, body: string): string {
  const { to, deliverNow } = postbox.send(me, toHandle, body);
  if (deliverNow) return `Sent to ${to.handle}.`;
  if (to.tool === null) return `Queued: ${to.handle} has no agent running right now; it arrives once one starts.`;
  // at its prompt but held back a moment: just delivered to, settling, or the human is typing there
  if (to.state === 'idle' || to.state === 'done') return `Queued: ${to.handle} gets it in a moment.`;
  return `Queued: ${to.handle} is busy (${to.state.replace('_', ' ')}); it arrives when they're free.`;
}

function broadcastFrom(me: Agent, body: string): string {
  const sent = postbox.broadcast(me, body);
  if (!sent.length) return 'Nobody to send it to: no roommate has an agent running.';
  const preview = body.replace(/\s+/g, ' ').trim();
  room.emit('event', { type: 'notice', message: `📣 ${me.handle} to the room: ${preview.length > 90 ? `${preview.slice(0, 89)}…` : preview}` });
  return `Sent to ${sent.length} roommate${sent.length === 1 ? '' : 's'}: ${sent.map((a) => a.handle).join(', ')}. Busy ones get it when they're free; replies arrive as new prompts.`;
}

const STATUS_USAGE = 'Usage: vz status "<what you are doing>" [--touches area1,area2]';

/** Throws SendError on bad usage; returns the agent's card as it now stands. */
async function setStatusFrom(me: Agent, input: { clear: boolean; status: string | null; touches: string[] | null }): Promise<string> {
  const { clear, status, touches } = input;
  if (!clear && !status && !touches) throw new SendError(STATUS_USAGE);
  cards.setStatus(me, status ?? (clear ? null : ((await cards.card(me)).status ?? null)), clear ? [] : touches);
  return `${clear ? 'Cleared.' : 'Updated.'}\n\n${await describeCard(me, me)}`;
}

function findRoommate(name: string): Agent | undefined {
  const wanted = name.replace(/^@/, '').toLowerCase();
  return room.all().find((a) => a.handle.toLowerCase() === wanted);
}

/**
 * A [[vz ...]] request read off a remote agent's screen, run as that agent. Lookups answer with a
 * new prompt; send, broadcast and status stay quiet unless they fail, so a busy agent isn't
 * interrupted just to hear "Sent".
 */
async function runScreenRequest(agentId: string, args: string[]): Promise<void> {
  const me = room.get(agentId);
  if (!me) return;
  const [command = '', ...rest] = args;
  const answer = (text: string) => postbox.announce(me, `vz ${args.slice(0, 2).join(' ')}:\n\n${text}`);
  const problem = (text: string) => postbox.announce(me, `Your request "vz ${args.join(' ').slice(0, 60)}" didn't go through: ${text}`);
  try {
    switch (command) {
      case 'who':
        return answer(postbox.directory(me));
      case 'board':
        return answer(await describeBoard(me));
      case 'card': {
        const agent = rest[0] ? findRoommate(rest[0]) : me;
        return agent ? answer(await describeCard(agent, me)) : problem(`nobody called "${rest[0]}" here. Ask for vz who to see the room.`);
      }
      case 'send':
        if (rest.length < 2) return problem('write it as vz send Name "message".');
        sendFrom(me, rest[0]!, rest.slice(1).join(' '));
        return;
      case 'broadcast':
        if (!rest.length) return problem('write it as vz broadcast "message".');
        broadcastFrom(me, rest.join(' '));
        return;
      case 'status': {
        if (!rest.length) return answer(await describeCard(me, me));
        let touches: string[] | null = null;
        const words: string[] = [];
        for (let i = 0; i < rest.length; i++) {
          const arg = rest[i]!;
          if (arg === '--clear') return void (await setStatusFrom(me, { clear: true, status: null, touches: null }));
          if (arg === '--touches') touches = normalizeTags(rest[++i] ?? '');
          else if (arg.startsWith('--touches=')) touches = normalizeTags(arg.slice('--touches='.length));
          else words.push(arg);
        }
        await setStatusFrom(me, { clear: false, status: words.join(' ').trim() || null, touches });
        return;
      }
      default:
        return problem('the room understands vz who, send, broadcast, status, board and card.');
    }
  } catch (err) {
    problem(err instanceof Error ? err.message : String(err));
  }
}

/** Same trust rules as handleTt: only from inside an agent session. */
async function handleTtCards(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const reply = (status: number, text: string): void => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
  };
  const me = room.get(String(req.headers['x-vibez-agent'] ?? req.headers['x-vibewith-agent'] ?? ''));
  if (req.headers.origin || !me) return reply(403, 'vz only works from inside a vibez agent session.');
  if (url.pathname === '/vz/board') return reply(200, await describeBoard(me));
  if (url.pathname === '/vz/card') {
    const agent = findRoommate(url.searchParams.get('name') ?? '');
    if (!agent) return reply(404, `No roommate called "${url.searchParams.get('name')}". \`vz board\` lists them.`);
    return reply(200, await describeCard(agent, me));
  }
  if (req.method === 'GET') return reply(200, await describeCard(me, me));
  if (req.method !== 'POST') return reply(405, 'Use POST.');
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4000) return reply(413, 'Keep your status to a line.');
  }
  const form = new URLSearchParams(body);
  const clear = form.has('clear');
  const status = clear ? null : (form.get('status') ?? '').trim() || null;
  const touches = form.has('touches') ? normalizeTags(form.get('touches') ?? '') : null;
  try {
    return reply(200, await setStatusFrom(me, { clear, status, touches }));
  } catch (err) {
    return reply(err instanceof SendError ? 400 : 500, err instanceof Error ? err.message : String(err));
  }
}

function stateLabel(agent: Agent): string {
  return { starting: 'starting', idle: 'idle', working: 'working', needs_input: 'needs human', done: 'idle', exited: 'exited' }[agent.state];
}

/** Two lines per agent at most, so reading the whole room stays cheap. */
async function describeBoard(me: Agent): Promise<string> {
  const lines: string[] = [];
  for (const o of cards.overlapsOf(me.id)) {
    const other = room.get(o.a === me.id ? o.b : o.a);
    if (other) lines.push(`⚠ You overlap with ${other.handle}: ${o.reason}`);
  }
  if (lines.length) lines.push('');
  const agents = room.all().filter((a) => !a.dj && !isDjCrew(a)).sort((a, b) => (a.id === me.id ? -1 : b.id === me.id ? 1 : a.seat - b.seat));
  for (const agent of agents) {
    const card = await cards.card(agent);
    const where = card.repo ? `${card.repo}${card.branch ? `@${card.branch}` : ''}` : abbreviateHome(agent.cwd);
    const you = agent.id === me.id ? ' (you)' : '';
    lines.push(`${(agent.handle + you).padEnd(16)} ${stateLabel(agent).padEnd(11)} ${agent.name} · ${where}${tagList(agent)}`);
    const title = card.status ? null : await agentSearch.title(agent.id);
    const status = card.status ? `"${card.status}"` : title ? `(auto) ${title}` : agent.id === me.id ? '(no status yet: vz status "...")' : '';
    const tags = card.touches.map((t) => `#${t}`).join(' ');
    if (status || tags) lines.push(`${''.padEnd(16)} ${[status, tags].filter(Boolean).join('  ')}`);
  }
  const music = room.all().filter((a) => a.dj || isDjCrew(a));
  if (music.length) lines.push('', `Music crew (not for dev work): ${music.map((a) => `${a.handle}${a.dj ? ' (in the booth)' : ' (green room)'}`).join(', ')}`);
  lines.push('', 'Details: vz card <Name>   Your card: vz status "<doing what>" --touches <areas>');
  return lines.join('\n');
}

async function describeCard(agent: Agent, me: Agent): Promise<string> {
  const card = await cards.card(agent);
  const title = await agentSearch.title(agent.id);
  const overlaps = cards.overlapsOf(agent.id).flatMap((o) => {
    const other = room.get(o.a === agent.id ? o.b : o.a);
    return other ? [`  ${other.handle}: ${o.reason}`] : [];
  });
  return [
    `${agent.handle}${agent.id === me.id ? ' (you)' : ''}: ${agent.name}  [${stateLabel(agent)}]`,
    ...(agent.tags.length ? [`Tags: ${agent.tags.join(', ')} (set by ${localPlayer.name})`] : []),
    `Folder: ${abbreviateHome(agent.cwd)}${card.repo ? `  (repo ${card.repo}${card.branch ? `, branch ${card.branch}` : ''})` : ''}`,
    `Status: ${card.status ?? '(none set)'}`,
    ...(title && title !== card.status ? [`Conversation title: ${title}`] : []),
    `Touches: ${card.touches.length ? card.touches.map((t) => `#${t}`).join(' ') : '(none)'}`,
    `Recently edited: ${card.files.length ? card.files.slice(0, 8).join(', ') : '(nothing tracked)'}`,
    ...(overlaps.length ? ['Overlaps:', ...overlaps] : []),
  ].join('\n');
}

/** Browsers always send Origin on a POST, so this only takes files from the room's own page. */
function handleUpload(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  const fail = (status: number, error: string) =>
    void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error }));
  if (!allowedOrigins.has(req.headers.origin ?? '')) return fail(403, 'forbidden');
  if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD_BYTES) return fail(413, 'Files over 50 MB stay on your disk.');

  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_UPLOAD_BYTES) {
      fail(413, 'Files over 50 MB stay on your disk.');
      req.destroy();
    } else chunks.push(chunk);
  });
  req.on('end', () => {
    uploads
      .save(url.searchParams.get('name') ?? 'file', Buffer.concat(chunks))
      .then((path) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ path })))
      .catch((err: Error) => fail(500, err.message));
  });
}

/** An uploaded or built-in agent type logo. Uploaded SVGs could hold script, so they're sandboxed if opened directly. */
function serveAgentIcon(res: http.ServerResponse, url: URL): void {
  const name = url.pathname.slice(AGENT_ICON_PATH.length + 1);
  const headers = {
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  const builtin = name.match(/^builtin\/([a-z]+)\.svg$/);
  if (builtin) {
    const svg = builtinIconSvg(builtin[1]!, url.searchParams.get('c') ?? '');
    if (svg) return void res.writeHead(200, { ...headers, 'content-type': 'image/svg+xml' }).end(svg);
  } else {
    const icon = iconStore.read(name);
    if (icon) return void res.writeHead(200, { ...headers, 'content-type': icon.type }).end(icon.bytes);
  }
  res.writeHead(404).end();
}

/** Same rules as handleUpload: only the room's own page posts here. */
function handleIconUpload(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  const reply = (status: number, body: object) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (!allowedOrigins.has(req.headers.origin ?? '')) return reply(403, { error: 'forbidden' });
  if (Number(req.headers['content-length'] ?? 0) > MAX_ICON_BYTES) return reply(413, { error: 'Keep logos under 512 KB' });
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_ICON_BYTES) {
      reply(413, { error: 'Keep logos under 512 KB' });
      req.destroy();
    } else chunks.push(chunk);
  });
  req.on('end', () => {
    try {
      const file = iconStore.save(url.searchParams.get('n') ?? 'logo', Buffer.concat(chunks));
      reply(200, { url: `${AGENT_ICON_PATH}/${file}` });
    } catch (err) {
      reply(400, { error: (err as Error).message });
    }
  });
}

/** When the queue runs dry, ask one DJ to add more, taking turns. Once per track, so DJs aren't nagged. */
function nudgeNextDj(music: MusicState): void {
  if (music.queue.length > 0) return;
  const key = music.current?.id ?? 'silence';
  if (key === nudgedFor) return;
  const dj = nextDj();
  if (!dj) return;
  nudgedFor = key;
  postbox.announce(dj, djNudge(dj, music.current?.title ?? null));
}

/** DJs take turns: queue-ran-dry nudges and requests share one rotation. */
function nextDj(): Agent | undefined {
  const djs = room.all().filter((a) => a.dj).sort((a, b) => a.seat - b.seat);
  return djs.length ? djs[djTurn++ % djs.length] : undefined;
}

function requestMusic(text: string): void {
  const dj = nextDj();
  if (!dj) throw new Error('No DJs in the booth yet. Invite one, or drag an agent onto the booth.');
  postbox.announce(dj, djRequest(dj, localPlayer.name, text.trim().slice(0, MAX_REQUEST_LENGTH)));
  const waiting = dj.state === 'working' ? ' (they’ll get it when they finish what they’re doing)' : '';
  room.emit('event', { type: 'notice', message: `Asked ${dj.handle} for ${text.trim() ? 'your request' : 'more music'}${waiting}` });
}

/** DJs sometimes queue hour-long mixes; skip them and tell whoever added it why. */
function skipIfTooLong(trackId: string, durationSec: number): void {
  const track = jukebox.checkLength(trackId, durationSec, localPlayer.name);
  if (!track) return;
  const minutes = Math.round(durationSec / 60);
  const limit = jukebox.snapshot().maxTrackMinutes;
  room.emit('event', { type: 'notice', message: `Skipped "${track.title}": ${minutes} min is over the ${limit}-minute limit` });
  const dj = room.all().find((a) => a.handle === track.addedBy);
  if (dj) postbox.announce(dj, trackTooLong(track.title, minutes, limit ?? 0));
}

/** After an edit: re-read the config, and tell every page. Under `npm run dev` roomd also restarts on the file change. */
function publishCatalog(message: string): void {
  reloadCatalog(config);
  room.setCatalog(profileInfo(), toolInfo(), config.agentTypes);
  room.setSetup(setupState());
  room.emit('event', { type: 'notice', message });
}

// ---- first run ------------------------------------------------------------------------

/** Agent types this machine can start now, best tour guide first (Claude's hooks show the most). */
function runnableTypes(): AgentType[] {
  return config.agentTypes.filter(canRunType);
}

function tourType(): AgentType | undefined {
  const workers = runnableTypes().filter((t) => !t.dj && !t.remote);
  return workers.find((t) => t.integration === 'claude') ?? workers[0];
}

function setupState(): SetupState {
  const tour = tourType();
  return {
    needsAgentCli: runnableTypes().length === 0,
    installable: KNOWN_CLIS.map(({ name, install, url, apiKey }) => ({ name, install, url, apiKey })),
    welcome: !setupMarker.done() && Boolean(tour),
    tourWith: tour?.name ?? null,
  };
}

/** After installing an agent program: add any found program (and its DJ setup) the room doesn't have yet. */
function recheckSetup(): void {
  const known = new Set(config.agentTypes.map((t) => t.id));
  const added = detectClis().filter((cli) => !known.has(cli.entry.id) || (cli.dj && !known.has(cli.dj.id)));
  for (const entry of initialAgentTypes(added).filter((e) => !known.has(e.id))) {
    saveAgentType({ name: entry.name ?? entry.id, command: entry.command ?? '', integration: entry.integration ?? 'generic', match: '', icon: entry.icon ?? null, env: {}, dj: Boolean(entry.dj), remote: false, id: entry.id });
  }
  publishCatalog(added.length ? `Found ${added.map((c) => c.name).join(', ')}: you can invite agents now` : runnableTypes().length ? 'All set' : 'Still no agent program found');
}

/** Programs that take a first prompt as an argument and hold it until they're ready for it. */
const takesPromptArg = (type: AgentType) => /(^|\/)(claude|codex)$/.test(type.command.trim().split(/\s+/).find((w) => !w.includes('=')) ?? '');

/** Called once, when the guide's session is up (Claude: its SessionStart hook). */
const sessionStartWaiters = new Map<string, () => void>();

/**
 * The welcome: a tour guide on the floor who shows the room off by using it, then a DJ in the
 * booth with a random vibe. The DJ waits for the guide's session, so a program that asks to
 * trust the folder asks once, not twice at the same time.
 */
async function startTour(): Promise<void> {
  const type = tourType();
  if (!type) throw new Error('There is no agent program to run the tour with yet. Install one first.');
  setupMarker.markDone();
  room.setSetup(setupState());
  const found = runnableTypes().filter((t) => !t.dj).map((t) => t.name).join(', ') || 'none yet';
  const prompt = tourPrompt({ player: localPlayer.name, readme: join(PROJECT_ROOT, 'README.md'), found });
  const guide = await supervisor.spawn({ profile: type.id, name: 'tour guide', cwd: PROJECT_ROOT, ...(takesPromptArg(type) ? { promptArg: prompt } : {}) });
  if (!takesPromptArg(type)) postbox.prompt(guide, prompt);
  await supervisor.setTags(guide.id, ['tour guide']);

  let hired = false;
  const hire = () => {
    if (hired) return;
    hired = true;
    clearTimeout(fallback);
    room.off('event', watch);
    sessionStartWaiters.delete(guide.id);
    void hireStarterDj();
  };
  // without hooks, the program showing up in the terminal is the best sign it's running
  const watch = (event: ServerEvent) => {
    if (type.integration !== 'claude' && event.type === 'agent.updated' && event.agent.id === guide.id && event.agent.tool) hire();
  };
  room.on('event', watch);
  sessionStartWaiters.set(guide.id, hire);
  const fallback = setTimeout(hire, 3 * 60_000);
}

async function hireStarterDj(): Promise<void> {
  const runnable = runnableTypes();
  const type = runnable.find((t) => t.dj) ?? tourType();
  if (!type) return;
  try {
    const dj = await supervisor.spawn({ profile: type.id, dj: true, vibe: VIBES[randomInt(VIBES.length)]!, cwd: PROJECT_ROOT });
    postbox.announce(dj, djHired(dj, localPlayer.name));
  } catch (err) {
    room.emit('event', { type: 'notice', message: `Couldn't start the DJ: ${err instanceof Error ? err.message : String(err)}` });
  }
  // if the DJ can't find music (no web search, or videos that won't embed), don't leave the room silent
  setTimeout(() => {
    const { current, queue } = jukebox.snapshot();
    if (current || queue.length) return;
    void (async () => {
      for (const url of STARTER_TRACKS) await jukebox.add(url, 'vibez').catch(() => {});
    })();
  }, 3 * 60_000);
}

function describeMusic(): string {
  const { current, queue, playing, maxTrackMinutes } = jukebox.snapshot();
  const line = (t: { title: string; addedBy: string }) => `${t.title}  (added by ${t.addedBy})`;
  return [
    current ? `${playing ? 'Now playing' : 'Paused'}: ${line(current)}` : 'Nothing playing.',
    queue.length ? 'Up next:' : 'The queue is empty.',
    ...queue.map((t, i) => `  ${i + 1}. ${line(t)}`),
    ...(maxTrackMinutes ? [`Tracks over ${maxTrackMinutes} minutes are skipped.`] : []),
    ...likedLines(),
  ].join('\n');
}

/** What the human liked lately: the best hint a DJ gets about their taste. */
function likedLines(): string[] {
  const liked = likes.list(localPlayer.id).slice(0, 10);
  if (!liked.length) return [];
  return ['', `${localPlayer.name} liked these lately (pick in this spirit; don't just replay them):`, ...liked.map((t) => `  ♥ ${t.title}`)];
}

/** Same trust rules as handleTt. Anyone may look; only booth DJs change the music. */
function handleTtMusic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
  const reply = (status: number, text: string): void => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
  };
  const me = room.get(String(req.headers['x-vibez-agent'] ?? req.headers['x-vibewith-agent'] ?? ''));
  if (req.headers.origin || !me) return reply(403, 'vz only works from inside a vibez agent session.');
  if (req.method === 'GET' && url.pathname === '/vz/music') return reply(200, describeMusic());
  if (req.method !== 'POST') return reply(405, 'Use POST.');
  if (!me.dj) return reply(403, `Only DJs pick the music. Ask ${localPlayer.name} to invite you into the booth.`);

  if (url.pathname === '/vz/music/shuffle') {
    jukebox.shuffle();
    return reply(200, `Shuffled.\n\n${describeMusic()}`);
  }
  if (url.pathname === '/vz/music/skip') {
    jukebox.skip();
    return reply(200, `Skipped.\n\n${describeMusic()}`);
  }
  if (url.pathname !== '/vz/music/add') return reply(404, 'Unknown music command.');
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk: string) => {
    body += chunk;
    if (body.length > 2000) req.destroy();
  });
  req.on('end', () => {
    jukebox
      .add(body.trim(), me.handle)
      .then(() => reply(200, `Queued.\n\n${describeMusic()}`))
      .catch((err: Error) => reply(400, err.message));
  });
}

function handleClaudeHook(req: http.IncomingMessage, res: http.ServerResponse, agentId: string): void {
  // Hooks come from curl, never a browser; an Origin header means a web page is forging state.
  if (req.headers.origin) {
    res.writeHead(403).end();
    return;
  }
  let body = '';
  req.on('data', (chunk: Buffer) => {
    body += chunk;
    if (body.length > MAX_HOOK_BODY_BYTES) req.destroy();
  });
  req.on('end', () => {
    const agent = room.get(agentId);
    let payload: ClaudeHookPayload = {};
    try {
      payload = JSON.parse(body) as ClaudeHookPayload;
    } catch {
      // malformed hook payloads are not worth crashing over
    }
    // Claude adds a SessionStart hook's stdout to its context: that's how it learns its name and `vz`.
    if (agent && payload.hook_event_name === 'SessionStart') {
      const additionalContext = roomIntro(agent, localPlayer.name, join(TT_BIN_DIR, 'vz'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
    } else {
      res.writeHead(204).end();
    }
    if (!agent) return;
    supervisor.noteClaudeHook(agent.id);
    // /clear starts a new task: its old card and overlap strings no longer say anything true
    if (payload.hook_event_name === 'SessionStart' && payload.source === 'clear') cards.forget(agent.id);
    if (payload.hook_event_name === 'SessionStart') sessionStartWaiters.get(agent.id)?.();
    const edited = payload.tool_input?.file_path ?? payload.tool_input?.notebook_path;
    if (payload.hook_event_name === 'PostToolUse' && /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(payload.tool_name ?? '') && typeof edited === 'string' && isAbsolute(edited))
      cards.noteEdit(agent.id, edited);
    agentSearch.noteTranscript(agent.id, payload.transcript_path);
    const patch = claude.handleHook(agent, payload, Date.now());
    if (patch) room.update(agentId, patch);
  });
}

const STATIC_ROOT = join(PROJECT_ROOT, 'web', 'dist');
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

function serveStatic(pathname: string, res: http.ServerResponse): void {
  const requested = normalize(join(STATIC_ROOT, pathname));
  const isFile = requested.startsWith(STATIC_ROOT) && existsSync(requested) && statSync(requested).isFile();
  const file = isFile ? requested : join(STATIC_ROOT, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(500).end('No build found. Run `npm run build` first, or use `npm run dev`.');
    return;
  }
  res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
  const url = new URL(req.url ?? '/', hostUrl);
  const isRoom = url.pathname === ROOM_SOCKET_PATH;
  const isTerminal = url.pathname.startsWith(TERMINAL_SOCKET_PREFIX);
  if (!isRoom && !isTerminal) return; // e.g. Vite HMR, which has its own listener

  if (!allowedOrigins.has(req.headers.origin ?? '')) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    if (isRoom) return joinRoom(ws);
    const agentId = url.pathname.slice(TERMINAL_SOCKET_PREFIX.length);
    const agent = room.get(agentId);
    // Only the owner may attach; other players will only ever see avatars unless explicitly shared.
    if (!agent || agent.ownerId !== localPlayer.id) return ws.close(4404, 'no such agent');
    bridgeTerminal(ws, sessionName(agentId), Number(url.searchParams.get('cols')), Number(url.searchParams.get('rows')), () =>
      postbox.noteHumanTyping(agentId),
    );
  });
});

async function handleCommand(cmd: ClientCommand): Promise<void> {
  switch (cmd.type) {
    case 'agent.spawn': {
      const agent = await supervisor.spawn(cmd);
      if (agent.dj) postbox.announce(agent, djHired(agent, localPlayer.name));
      if (cmd.prompt?.trim()) postbox.prompt(agent, cmd.prompt.slice(0, MAX_PROMPT_LENGTH));
      if (agent.dj) return;
      recentFolders.use(agent.cwd);
      return publishRecentFolders();
    }
    case 'agent.kill':
      return supervisor.kill(cmd.agentId);
    case 'agent.rename':
      return supervisor.rename(cmd.agentId, cmd.name);
    case 'agent.setTags':
      return supervisor.setTags(cmd.agentId, cmd.tags);
    case 'agent.dismiss':
      return supervisor.dismiss(cmd.agentId);
    case 'savedAgent.save': {
      savedAgents.save(cmd);
      room.setSavedAgents(savedAgents.list());
      room.emit('event', { type: 'notice', message: `Saved "${cmd.name.trim()}": pick it from Saved agent when you invite` });
      return;
    }
    case 'agentType.save':
      saveAgentType(cmd.agentType);
      return publishCatalog(`Saved agent type “${cmd.agentType.name.trim()}”`);
    case 'agentType.delete':
      deleteAgentType(cmd.id);
      return publishCatalog('Agent type removed');
    case 'savedAgent.delete':
      savedAgents.remove(cmd.id);
      return room.setSavedAgents(savedAgents.list());
    case 'agent.draftPrompt': {
      const agent = room.get(cmd.agentId);
      if (!agent) throw new Error('No such agent');
      if (agent.tool === null) throw new Error(`${agent.handle} has no agent CLI running to ask`);
      postbox.announce(agent, draftRequest(agent, localPlayer.name));
      room.emit('event', { type: 'notice', message: `Asked ${agent.handle} to write it; the draft fills in here when it's done` });
      return;
    }
    case 'agent.move':
      return supervisor.move(cmd.agentId, cmd.x, cmd.y);
    case 'agent.setDj': {
      const changed = await supervisor.setDj(cmd.agentId, cmd.dj, cmd.spot);
      const agent = room.get(cmd.agentId);
      if (changed && cmd.dj && agent) postbox.announce(agent, djWelcome(agent, localPlayer.name));
      return;
    }
    case 'music.add':
      return jukebox.add(cmd.url, localPlayer.name);
    case 'music.play':
      return jukebox.play();
    case 'music.pause':
      return jukebox.pause(cmd.positionSec);
    case 'music.skip':
      return jukebox.skip();
    case 'music.shuffle':
      return jukebox.shuffle();
    case 'music.request':
      return requestMusic(cmd.text);
    case 'music.remove':
      return jukebox.remove(cmd.trackId);
    case 'music.move':
      return jukebox.move(cmd.trackId, cmd.toIndex);
    case 'music.ended':
      return jukebox.ended(cmd.trackId);
    case 'music.duration':
      return skipIfTooLong(cmd.trackId, cmd.durationSec);
    case 'music.setMaxLength':
      jukebox.setMaxLength(cmd.minutes);
      room.emit('event', {
        type: 'notice',
        message: cmd.minutes === null ? 'Tracks of any length will play' : `DJ picks over ${cmd.minutes} minutes will be skipped`,
      });
      return;
    case 'music.bpm':
      return jukebox.setBpm(cmd.trackId, cmd.bpm);
    case 'music.like': {
      const { current, queue } = jukebox.snapshot();
      const track = [current, ...queue].find((t) => t?.id === cmd.trackId);
      if (!track) throw new Error('That track is no longer playing or queued');
      likes.like(localPlayer.id, track);
      return room.setLikes(localPlayer.id, likes.list(localPlayer.id));
    }
    case 'music.unlike':
      likes.unlike(localPlayer.id, cmd.videoId);
      return room.setLikes(localPlayer.id, likes.list(localPlayer.id));
    case 'setup.start':
      return startTour();
    case 'setup.skip':
      setupMarker.markDone();
      return room.setSetup(setupState());
    case 'setup.recheck':
      return recheckSetup();
    case 'music.queueLiked': {
      const liked = likes.list(localPlayer.id).find((t) => t.videoId === cmd.videoId);
      if (!liked) throw new Error('That song is not in your likes');
      await jukebox.add(`https://www.youtube.com/watch?v=${liked.videoId}`, localPlayer.name);
      room.emit('event', { type: 'notice', message: `Queued “${liked.title}” from your likes` });
      return;
    }
    default:
      // Vite serves the newest page even to an old roomd; say so instead of silently ignoring it.
      throw new Error(`roomd doesn't know "${(cmd as { type?: string }).type}"; it may be older than the page. Restart it.`);
  }
}

function joinRoom(ws: WebSocket): void {
  const send = (event: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(event));
  send({ type: 'room.snapshot', room: room.snapshot(localPlayer.id) });
  room.on('event', send);
  ws.on('close', () => room.off('event', send));

  ws.on('message', async (raw) => {
    try {
      await handleCommand(JSON.parse(raw.toString()) as ClientCommand);
    } catch (err) {
      send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  });
}

try {
  await checkTmux();
} catch (err) {
  console.error(`\n  ✋ ${(err as Error).message.replaceAll('\n', '\n  ')}\n`);
  process.exit(1);
}
await supervisor.start();
if (!setupMarker.done() && (!freshState || room.all().length)) setupMarker.markDone();
room.setSetup(setupState());
for (const agent of room.all()) recentFolders.remember(agent.cwd);
publishRecentFolders();
server.listen(config.port, HOST, () => {
  console.log(`\n  🎧 vibez is spinning at ${roomUrl}\n`);
});

const shutdown = async () => {
  supervisor.stop();
  await vite?.close();
  server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
