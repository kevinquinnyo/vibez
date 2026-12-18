import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import type { Agent } from '../../shared/protocol.ts';
import type { AgentPatch } from '../room.ts';
import { type Adapter, shellQuote, truncate } from './adapter.ts';

const TEMPO_WINDOW_MS = 60_000;

const HOOK_COMMAND =
  `curl -s -m 2 -X POST -H 'content-type: application/json' ` +
  `--data-binary @- "\${VIBEZ_URL:-\${VIBEWITH_URL:-$TURNTABLE_URL}}/hooks/claude/\${VIBEZ_AGENT_ID:-\${VIBEWITH_AGENT_ID:-$TURNTABLE_AGENT_ID}}" || true`;

const TOOL_EVENTS = ['PreToolUse', 'PostToolUse'];
const OTHER_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop'];

export interface ClaudeHookPayload {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  message?: string;
  transcript_path?: string;
  /** SessionStart only: startup, resume, clear or compact. */
  source?: string;
}

/**
 * Passed via --settings, so the user's own Claude config is never modified. Besides the hooks,
 * it lets agents run `vz` without asking: auto mode otherwise blocks one agent messaging others,
 * and talking to roommates is what the room is for. Only `vz` (and its old names `vw` and `tt`) itself, by name or by full path.
 */
export function writeClaudeHookSettings(dir: string, vzPath: string): string {
  mkdirSync(dir, { recursive: true });
  const hook = { type: 'command', command: HOOK_COMMAND };
  const hooks = Object.fromEntries([
    ...TOOL_EVENTS.map((e) => [e, [{ matcher: '*', hooks: [hook] }]]),
    ...OTHER_EVENTS.map((e) => [e, [{ hooks: [hook] }]]),
  ]);
  const path = join(dir, 'claude-hooks.json');
  // vw and tt are vz's old names, still used by agents started before the renames
  const names = ['vz', 'vw', 'tt'];
  const permissions = { allow: names.flatMap((name) => [`Bash(${name} *)`, `Bash(${join(dirname(vzPath), name)} *)`]) };
  writeFileSync(path, JSON.stringify({ hooks, permissions }, null, 2));
  return path;
}

/** Tools that stop and wait for a human answer before anything else happens. */
function waitingQuestion(name: string | undefined, input: Record<string, unknown> = {}): string | null {
  if (name === 'ExitPlanMode') return 'plan ready for your review';
  if (name !== 'AskUserQuestion') return null;
  const [first] = Array.isArray(input.questions) ? (input.questions as Array<{ question?: unknown }>) : [];
  return typeof first?.question === 'string' ? first.question : 'has a question for you';
}

function describeTool(name: string, input: Record<string, unknown> = {}): string {
  const command = input.command;
  const file = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof command === 'string') return truncate(`$ ${command}`, 80);
  if (typeof file === 'string') return `${name} ${basename(file)}`;
  if (typeof input.pattern === 'string') return truncate(`${name} ${input.pattern}`, 80);
  return name;
}

export function createClaudeAdapter(settingsPath: string): Adapter & {
  handleHook(agent: Agent, payload: ClaudeHookPayload, now: number): AgentPatch | null;
} {
  const toolCallTimes = new Map<string, number[]>();

  const tempo = (agentId: string, now: number): number => {
    const recent = (toolCallTimes.get(agentId) ?? []).filter((t) => now - t < TEMPO_WINDOW_MS);
    toolCallTimes.set(agentId, recent);
    return recent.length;
  };

  return {
    kind: 'claude',
    launchCommand: (profileCommand) => `${profileCommand} --settings ${shellQuote(settingsPath)}`,
    onTick: (agent, _pane, now) => ({ tempo: tempo(agent.id, now) }),
    forget: (agentId) => toolCallTimes.delete(agentId),

    handleHook(agent, payload, now) {
      switch (payload.hook_event_name) {
        case 'SessionStart':
          return { state: 'idle', bubble: null };
        case 'UserPromptSubmit':
          return { state: 'working', bubble: null };
        case 'PreToolUse': {
          const question = waitingQuestion(payload.tool_name, payload.tool_input);
          if (question) return { state: 'needs_input', bubble: truncate(question, 70) };
          toolCallTimes.set(agent.id, [...(toolCallTimes.get(agent.id) ?? []), now]);
          return {
            state: 'working',
            bubble: null,
            lastAction: describeTool(payload.tool_name ?? 'tool', payload.tool_input),
            tempo: tempo(agent.id, now),
          };
        }
        case 'PostToolUse':
          return { state: 'working', bubble: null };
        case 'Notification': {
          const message = payload.message ?? 'needs you';
          // Idle nudge after a finished turn: still "done", just louder.
          if (/waiting for your input/i.test(message)) return { state: 'done', bubble: 'waiting on you' };
          // already showing the actual question, which beats a generic "needs your permission"
          if (agent.state === 'needs_input' && agent.bubble) return null;
          return { state: 'needs_input', bubble: truncate(message, 70) };
        }
        case 'Stop':
          return { state: 'done', bubble: 'done ✓' };
        default:
          return null;
      }
    },
  };
}
