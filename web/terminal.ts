import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { TERMINAL_SOCKET_PREFIX, UPLOAD_PATH, type Agent, type TerminalClientMessage } from '../src/shared/protocol.ts';

interface OpenTerminal {
  agentId: string;
  focus(): void;
  paste(text: string): void;
  close(): void;
}

let current: OpenTerminal | null = null;
let reportError: (message: string) => void = () => {};

/** Only web links, in a new tab that can't reach back into the room. */
function openLink(uri: string): void {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') window.open(url.href, '_blank', 'noopener,noreferrer');
}

export function onTerminalError(report: (message: string) => void): void {
  reportError = report;
}

const overlay = document.querySelector<HTMLDivElement>('#term-overlay')!;
const panel = overlay.querySelector<HTMLDivElement>('.term-panel')!;
const title = overlay.querySelector<HTMLSpanElement>('.term-title')!;
const host = overlay.querySelector<HTMLDivElement>('.term-host')!;
const fullButton = overlay.querySelector<HTMLButtonElement>('.term-full')!;
const FULL_KEY = 'vibez.terminalFull';

function setFull(full: boolean): void {
  overlay.classList.toggle('full', full);
  fullButton.textContent = full ? '⤡' : '⤢';
  fullButton.title = full ? 'exit full screen' : 'full screen';
  localStorage.setItem(FULL_KEY, full ? '1' : '0');
}
setFull(localStorage.getItem(FULL_KEY) === '1');
fullButton.addEventListener('click', () => {
  setFull(!overlay.classList.contains('full'));
  current?.focus();
});

overlay.addEventListener('mousedown', (e) => {
  if (!panel.contains(e.target as Node)) closeTerminal();
});

// A file dropped anywhere else would make the browser open it and leave the room.
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

const carriesFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));

panel.addEventListener('dragover', (e) => {
  if (!current || !carriesFiles(e)) return;
  e.dataTransfer!.dropEffect = 'copy';
  panel.classList.add('dropping');
});
panel.addEventListener('dragleave', (e) => {
  if (!panel.contains(e.relatedTarget as Node | null)) panel.classList.remove('dropping');
});
panel.addEventListener('drop', (e) => {
  panel.classList.remove('dropping');
  if (current && carriesFiles(e)) void dropFiles(current, [...e.dataTransfer!.files]);
});

/** Shell-style escaping, as a terminal does when you drop a file on it. */
const escapePath = (path: string) => path.replace(/[^\w@%+=:,./-]/g, '\\$&');

/** The browser can't reveal where a dropped file lives, so roomd keeps a copy and the agent gets its path. */
async function dropFiles(target: OpenTerminal, files: File[]): Promise<void> {
  const paths: string[] = [];
  for (const file of files) {
    try {
      const res = await fetch(`${UPLOAD_PATH}?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
      const body = (await res.json()) as { path?: string; error?: string };
      if (!res.ok || !body.path) throw new Error(body.error ?? `upload failed (${res.status})`);
      paths.push(escapePath(body.path));
    } catch (err) {
      reportError(`Couldn't drop ${file.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (paths.length && current === target) target.paste(`${paths.join(' ')} `);
}
overlay.querySelector('.term-close')!.addEventListener('click', () => closeTerminal());

export function openAgentId(): string | null {
  return current?.agentId ?? null;
}

export function setTerminalTitle(agent: Agent): void {
  if (current?.agentId === agent.id) title.textContent = `${agent.handle} · ${agent.name} · ${agent.cwd}`;
}

export function closeTerminal(): void {
  current?.close();
  current = null;
  overlay.classList.remove('open');
}

export function openTerminal(agent: Agent): void {
  closeTerminal();

  const term = new Terminal({
    allowTransparency: true,
    // OSC 8 hyperlinks, e.g. a short label a program links to a full URL
    linkHandler: { activate: (_event, uri) => openLink(uri), allowNonHttpProtocols: false },
    cursorBlink: true,
    fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
    fontSize: 13,
    macOptionClickForcesSelection: true,
    // tmux keeps the history and scrolls it on the wheel; a local scrollback only adds a scrollbar over the text
    scrollback: 0,
    theme: { background: 'rgba(0,0,0,0)', foreground: '#ece7f5', cursor: '#ffcf5c', selectionBackground: '#ffcf5c55' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_event, uri) => openLink(uri)));
  host.replaceChildren();
  overlay.classList.add('open');
  term.open(host);
  fit.fit();

  const url = new URL(`${TERMINAL_SOCKET_PREFIX}${agent.id}`, location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('cols', String(term.cols));
  url.searchParams.set('rows', String(term.rows));
  const ws = new WebSocket(url);

  const send = (msg: TerminalClientMessage) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));
  ws.onmessage = (e) => term.write(e.data as string);
  ws.onclose = () => {
    if (current?.agentId === agent.id) closeTerminal();
  };
  const input = term.onData((data) => send({ type: 'input', data }));

  // Esc belongs to the agent, so the escape hatch is ctrl+] (telnet-style).
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && e.ctrlKey && e.key === ']') {
      closeTerminal();
      return false;
    }
    // xterm sends a plain CR for shift+enter; ESC CR is the newline-without-submit agent CLIs expect
    if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.type === 'keydown') send({ type: 'input', data: '\x1b\r' });
      return false;
    }
    return true;
  });

  const resize = new ResizeObserver(() => {
    fit.fit();
    send({ type: 'resize', cols: term.cols, rows: term.rows });
  });
  resize.observe(host);

  current = {
    agentId: agent.id,
    focus() {
      term.focus();
    },
    paste(text) {
      term.paste(text);
      term.focus();
    },
    close() {
      resize.disconnect();
      input.dispose();
      ws.onclose = null;
      ws.close();
      term.dispose();
    },
  };
  setTerminalTitle(agent);
  term.focus();
}
