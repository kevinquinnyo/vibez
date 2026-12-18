import type { Adapter } from './adapter.ts';

/** Output in the last few seconds counts as working; spinners keep busy CLIs "active". */
const ACTIVE_WINDOW_MS = 3000;

export const genericAdapter: Adapter = {
  kind: 'generic',
  launchCommand: (profileCommand) => profileCommand,
  onTick(_agent, pane, now) {
    // no bubbles of its own; clears any left by a hand-started Claude that has exited
    return { state: now - pane.activityAt < ACTIVE_WINDOW_MS ? 'working' : 'idle', bubble: null };
  },
  forget() {},
};
