import * as pty from 'node-pty';
import type { WebSocket } from 'ws';
import type { TerminalClientMessage } from '../shared/protocol.ts';
import { TMUX_SOCKET, cleanEnv, exactTarget } from './tmux.ts';

const clampDimension = (value: number, fallback: number): number =>
  Number.isInteger(value) && value > 0 && value < 1000 ? value : fallback;

/** Closing the socket only detaches this client; the agent keeps running in tmux. */
export function bridgeTerminal(ws: WebSocket, session: string, cols: number, rows: number, onHumanInput: () => void): void {
  const term = pty.spawn('tmux', ['-L', TMUX_SOCKET, 'attach-session', '-t', exactTarget(session)], {
    name: 'xterm-256color',
    cols: clampDimension(cols, 120),
    rows: clampDimension(rows, 36),
    env: { ...cleanEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>,
  });

  term.onData((data) => {
    if (ws.readyState === ws.OPEN) ws.send(data);
  });
  term.onExit(() => ws.close());

  ws.on('message', (raw) => {
    let msg: TerminalClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === 'input') {
      term.write(msg.data);
      onHumanInput();
    }
    else if (msg.type === 'resize') term.resize(clampDimension(msg.cols, term.cols), clampDimension(msg.rows, term.rows));
  });

  ws.on('close', () => term.kill());
}
