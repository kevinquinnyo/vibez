import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolInfo } from '../shared/protocol.ts';

const execFileAsync = promisify(execFile);

export interface Tool extends ToolInfo {
  /** Tested against the command line of the terminal's foreground process. */
  match: RegExp;
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/;

/**
 * Command line of the foreground process group's leader, per terminal.
 * Only the leader counts: an agent's own children (MCP servers, tool calls) share its group
 * and could match some other tool. Command lines can hold secrets, so they never leave this module.
 */
export async function foregroundCommands(): Promise<Map<string, string>> {
  let out: string;
  try {
    ({ stdout: out } = await execFileAsync('ps', ['-A', '-o', 'pid=,pgid=,tpgid=,tty=,args='], { maxBuffer: 8 * 1024 * 1024 }));
  } catch {
    return new Map();
  }
  const leaders = new Map<string, string>();
  for (const line of out.split('\n')) {
    const [, pid, pgid, tpgid, tty, args] = line.match(PS_LINE) ?? [];
    if (pid && pid === pgid && pgid === tpgid && tty && args) leaders.set(tty, args);
  }
  return leaders;
}

export function detectTool(tools: readonly Tool[], command: string | undefined): string | null {
  if (!command) return null;
  return tools.find((tool) => tool.match.test(command))?.id ?? null;
}
