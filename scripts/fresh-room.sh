#!/bin/sh
# A throwaway room, to see vibez as a new user would (first-run setup, the tour) or to try
# changes: its own port, tmux server, state and config, all removed when it stops.
# Your real room keeps running untouched. Ctrl+C stops it and cleans up.
set -eu
cd "$(dirname "$0")/.."

port=${VIBEZ_PORT:-4848}
socket=${VIBEZ_TMUX_SOCKET:-vibez-fresh-$$}
dir=$(mktemp -d "${TMPDIR:-/tmp}/vibez-fresh.XXXXXX")

cleanup() {
  [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null
  tmux -L "$socket" kill-server 2>/dev/null || true
  rm -rf "$dir"
  echo "fresh room stopped; its agents and files are gone"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "fresh room at http://localhost:$port  (ctrl+c stops it and cleans up)"
VIBEZ_PORT=$port VIBEZ_TMUX_SOCKET=$socket VIBEZ_STATE_DIR="$dir/state" VIBEZ_CONFIG="$dir/vibez.config.json" \
  node node_modules/.bin/tsx src/server/main.ts &
pid=$!
wait "$pid"
