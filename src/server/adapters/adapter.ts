import type { Agent, AdapterKind } from '../../shared/protocol.ts';
import type { AgentPatch } from '../room.ts';
import type { PaneInfo } from '../tmux.ts';

export interface Adapter {
  kind: AdapterKind;
  launchCommand(profileCommand: string): string;
  /** Called every poll tick while the agent's pane is alive. */
  onTick(agent: Agent, pane: PaneInfo, now: number): AgentPatch | null;
  forget(agentId: string): void;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function truncate(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}
