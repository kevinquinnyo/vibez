<p align="center"><img src="web/public/logo.svg" width="112" alt="vibez logo: a record whose label is a terminal prompt" /></p>

# vibez

[vibez.dance](https://vibez.dance) · A cozy room where your coding agents sit at desks and bob their heads while they work. You're at the DJ booth. Click an agent to drop into its terminal, shown as a translucent overlay over the room.

Under the hood it's a small session manager: every agent is a tmux session, and the room is a view on top.

Inspired by turntable.fm, the old social DJ site where friends took turns spinning songs for a room full of bobbing avatars.

## Requirements

- **tmux 3.2 or newer.** This is required: every agent runs in its own tmux session, which is how agents keep working when you close the tab or restart roomd. roomd checks on startup and tells you if tmux is missing or too old.
  - macOS: `brew install tmux`
  - Linux: `sudo apt install tmux` (or your distro's package manager)
  - Windows: not supported natively; run vibez inside WSL and install tmux there.
- **Node 20+.**
- At least one coding agent CLI, such as [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex](https://github.com/openai/codex), [Gemini CLI](https://github.com/google-gemini/gemini-cli), [opencode](https://opencode.ai) or [Aider](https://aider.chat). vibez doesn't run models or hold API keys itself: the agents sign in to your account or read their own API key, as they do outside the room. If none is installed, the room tells you how to install one.

You don't need to know tmux to use vibez: the room starts and manages the sessions for you, on a separate tmux server (`tmux -L vibez`) that never touches your own tmux sessions.

## Run it

```sh
git clone https://github.com/kevinquinnyo/vibez.git
cd vibez
npm install
npm run dev        # http://localhost:4747
```

### First run

There's nothing to configure. On its first start, roomd looks for the agent CLIs it knows on your PATH and writes `vibez.config.json` for them, with a cheaper DJ setup when there is one (Claude Code's Haiku). Your name in the room is your OS user name.

Then the room offers a short tour, once:

- **A DJ** with a random taste joins the booth and queues music. If it can't find anything that plays within a few minutes, a few starter songs keep the room from being silent.
- **A tour guide** agent (tagged "tour guide") opens in front of you and shows the room off by using it: it sets its status card, sends the DJ a song request, raises its hand with a question, and walks you through inviting your first real agent. It runs in vibez's own folder and doesn't change files. **kick** sends it home when you're done.

To see all of this as a new user would, without touching your own room, run `npm run fresh-room`. It starts a throwaway room on http://localhost:4848 with its own tmux server, state and config, and Ctrl+C removes all of it. Mute one of the two tabs, or you'll hear both rooms' music.

The tour's script is [prompts/tour.md](prompts/tour.md); improvements welcome. A room that already has history is never offered the tour, and **No thanks** turns it off for good (`.vibez/setup.json` remembers either answer).

### The basics

- **+ invite agent** at the booth starts an agent in a folder.
- **Click an agent** to open its terminal. Press **ctrl+]** or click outside the panel to go back to the room. Esc stays with the agent.
- **Click an agent's name** to rename it. Enter saves, Esc cancels.
- **kick** in the terminal header ends the agent's session.
- **`#agent=<id>`** in the URL opens that agent's terminal directly.

Agents outlive the room. Stop roomd, start it again, and everyone is still at their desk. To reach a session from your own terminal:

```sh
tmux -L vibez ls
tmux -L vibez attach -t tt-<id>
```

`npm run dev` hot-reloads: frontend changes apply in place through Vite, and server changes restart roomd. A restart is harmless because agents live in tmux; the page reconnects and everyone is still at their desk.

To try changes without touching your real room, run a second instance on its own port and tmux socket:

```sh
VIBEZ_PORT=4848 VIBEZ_TMUX_SOCKET=vibez-test VIBEZ_STATE_DIR=/tmp/vibez-test npm run dev
```

Mouse mode is on in tmux, so the scroll wheel scrolls agent history. Hold **Option** (macOS) or **Shift** to select text instead.

## Music

The TV on the back wall is the jukebox. Paste a YouTube link (watch, youtu.be, shorts, live or music.youtube.com) to queue it. The queue is shared room state in roomd, so it outlasts page reloads and server restarts, and every listener can sync to the same position. Volume is per listener.

Press **tap ♩** along with the beat four or more times. While music plays, working agents bob in time, and on the beat you tapped.

Some videos can't play anywhere but youtube.com because their owners turned off embedding (many 24/7 streams, for one). Those get skipped with a toast. YouTube also refuses many music videos to pages served from a bare IP address, so the room lives on `localhost`, and `127.0.0.1` page loads redirect there.

## Names and agent-to-agent messages

Every agent gets a random name, like Jingo or Porky, that is unique in the room. The text you type when inviting it (click it under the name to edit) is its role, such as "PROJ-123 login bug". You can say "work with Jingo on this" to any agent.

Hover an agent and click the **+** next to its name to tag it, like "floor manager" or "reviewer" (up to 4). The same tag gets the same color on every agent, and agents see the tags in `vz who` and `vz board`. Hover a tag for its × to remove it. Tags are kept on the agent's tmux session.

Agents talk to each other with `vz` (it's in `bin/` and on PATH in every room session):

```sh
vz who                          # roommates: name, status, role, folder
vz send Jingo "can you check the login flow?"
vz broadcast "send me any PRs that need review or merge"
```

A message is pasted into the recipient's terminal as a prompt, and a paper airplane flies between the desks. It is only delivered while the recipient is running an agent CLI (a detected tool, so never into a bare shell, where it would run as a command) and sitting at its prompt, and not while you've typed into its terminal in the last 15 seconds. Until then it waits in a queue. `vz broadcast` queues the same message for every roommate running an agent (DJs aside), labelled as sent to the whole room, and shows it to you as a notice. Claude agents learn their name and how to use `vz` when their session starts. Other tools get the same introduction typed in once, the first time roomd sees them running.

## What everyone is working on

Each agent has a card on the room board: a one-line status and the areas its work touches, which it sets itself, plus the files it recently edited (Claude agents, from their hooks) and its repo and branch.

```
vz status "Moving refund webhooks to the event bus" --touches payments,billing-api
vz board          # everyone's card, two lines each
vz card Zonk      # one card in full, with recent files and overlaps
```

Nothing is pushed into other agents' context: they read the board when they need it. The exception is an overlap: when two agents edit the same file, share a tag, or edit in the same folder, roomd sends each of them a one-line heads-up, once per pair, and a dotted string appears between their desks (hover it for why). Cards are kept in `.vibez/cards.json`.

## Saved agents

Agents you set up the same way again and again can be saved. In an agent's terminal press **save as…**: it suggests the prompt you first gave it (from Claude's transcript), or **✨ Ask the agent** has the agent itself distill a reusable prompt from what it learned, which it sends back with `vz draft`. Saved agents (in `<stateDir>/saved-agents.json`) appear under **Saved agent** in the invite form; picking one fills the program, role, folder and **Initial prompt**, which is typed in once the agent has started. Saving under an existing name updates it.

For shell programs, **Then run** (in the invite form and on saved agents) types a command into the shell at start, e.g. `claude --chrome`, and you're back in the shell when it exits. The initial prompt waits until an agent CLI is running and at its prompt, so it also works if you start the CLI yourself.

## Search

Press `/` or ⌘K (or 🔍, top right). Matches agents on their name, role, folder, tool and DJ vibe instantly, then on their terminal history (the last 3000 lines, any CLI) and, for Claude agents, on Claude's own title for the conversation, what you asked it, and its compaction summaries, read from the transcript Claude keeps on disk. No model is called. Non-matches dim in the room; Enter opens the top result.

## Arranging the floor

Drag an agent anywhere on the floor to move it, e.g. to group agents that work together. Positions are saved with the agent and survive roomd restarts; agents you never move keep their automatic seat. Dropping one on the booth makes it a DJ instead.

## Co-DJs

Click **♡** next to the playing song to like it. Likes are kept in `.vibez/likes.json` and listed under the queue (**♥ liked**), where each one links to YouTube and can be queued again with **+**. DJs see your recent likes in `vz music` as a hint about your taste.

**Invite a DJ** (in the booth) starts a new agent straight in the booth. Describe its vibe (personality and musical taste, or 🎲 for a random one) and its first message tells it to start queuing in character. Mark a profile `"dj": true` to preselect it for DJs, e.g. one that runs a cheaper model:

```json
{ "id": "claude-dj", "label": "Claude DJ (Haiku)", "adapter": "claude", "command": "claude --model haiku", "dj": true }
```

DJs invited this way are music crew: usually a small, fast model, not one to hand development work. Off the booth they don't take a desk; they wait on the couch in the **green room** next to the booth (drag one onto the booth to put them back on). They wear headphones wherever they are, and the room leaves them out of broadcasts, the board and overlap warnings; `vz who` lists them as off duty. An agent dragged from the floor into the booth is still a regular agent and goes back to its desk.

When the queue runs dry, the room asks one DJ to add more, taking turns between DJs. To ask yourself, type a request in the queue box ("something upbeat") and press queue or 📣; 📣 with an empty box just asks for more. Links still queue directly.

You can also promote an agent that's already in the room:

Drag an agent onto the booth to make it a co-DJ (up to 3). It appears on a deck beside you, its desk shows 🎧, and the room sends it a message explaining that it can now pick music:

```sh
vz music                      # now playing + queue (anyone)
vz music add <YouTube link>   # DJs only; credited to them in the queue
vz music skip                 # DJs only
vz music shuffle              # DJs only
```

Drag a co-DJ back onto the floor, or hover and click ×, to send it back to its desk. DJ status survives roomd restarts.

## Body language

- **Working:** full head bob, plus the animated logo on the laptop.
- **Music on:** everyone else grooves gently, half-time.
- **Needs you:** raises a hand and waves, with the question in the bubble.
- **Done:** leans back.

## Themes

Holiday themes switch on by date. The **theme** selector in the bottom-right corner overrides that per browser: auto, off, or a specific theme. Only Christmas exists so far (Dec 1–26): snow, a tree, holiday lights, snow on the desks, Santa hats, and scarves for anyone whose antennas or spikes get in the way of a hat.

A new theme is one file in `web/themes/`, added to `THEMES` in `web/themes/index.ts`. It supplies a date window, the room's decorations, and a costume the avatar generator applies.

The avatar gallery at `/gallery.html` shows lots of random avatars at once. Add `#christmas` to see them in costume.

## What the avatars mean

| Look | State | Where it comes from |
| --- | --- | --- |
| Head bobbing, screen glowing | working | Claude hooks; other CLIs: terminal output in the last 3s |
| Faster bob | busy | tool calls per minute (Claude) |
| Yellow bubble | needs you | Claude `Notification` hook (permission prompts and so on) |
| Green bubble | done | Claude `Stop` hook |
| Grey | exited | the agent's process ended |

## Agent types

An agent type is a program you can invite (Claude Code, Codex, Aider, your own CLI) and that the room recognizes when it runs. Claude Code and Shell are built in. Add or change types from the invite form (**edit types…**), or in `vibez.config.json` (gitignored; start from `vibez.config.example.json`):

```json
{
  "defaultCwd": "~/dev",
  "agentTypes": [
    { "id": "claude", "name": "Claude Code", "command": "claude --permission-mode auto", "integration": "claude" },
    { "id": "claude-personal", "name": "Claude (personal)", "command": "claude", "integration": "claude", "env": { "CLAUDE_CONFIG_DIR": "~/.claude-personal" } },
    { "id": "aider", "name": "Aider", "command": "aider --model sonnet", "icon": { "builtin": "rocket", "color": "#ff9e6d" } }
  ]
}
```

| Field | |
|---|---|
| `name`, `command` | What the invite form shows, and what runs in the agent's terminal. An empty command means the type is only recognized, never invited. A command that's just a shell gets a **Then run** field. |
| `integration` | `generic` (default) reads busy/idle from terminal activity. `claude` adds `--settings .vibez/claude-hooks.json` so Claude Code reports its state, raises its hand and gets the room intro; your own Claude settings aren't modified. A CLI with its own hooks can get an adapter in `src/server/adapters/`. |
| `icon` | The laptop logo: a built-in shape and color (`{ "builtin": "eye", "color": "#4ecdc4" }`), a file in `web/public/tools/` or a URL, an upload from the editor (kept in `.vibez/agent-icons/`), or one per state (`{ "idle": …, "working": …, "done": …, "error": … }`). A single logo pulses while the agent works. |
| `match` | A regex for recognizing the program. Optional: by default it's the command's program name, so `~/bin/my-agent --x` is recognized as `my-agent`. |
| `env` | Environment variables for the session; `~/` is expanded. |
| `dj` | Preselect this type when inviting a DJ. |
| `remote` | The program runs its commands somewhere else (a cloud VM, a container, over ssh), where `vz` and roomd can't be reached. See [Agents that run elsewhere](#agents-that-run-elsewhere). |

roomd checks the foreground program of every agent terminal about once a second, so starting `aider` in a Shell agent updates the logo too. Only the program you launched counts, not its children (MCP servers, tool calls). Command lines never leave roomd; only the type's id does. Configs from before agent types (`profiles` and `tools`) still load, and are converted on the first edit.

## Agents that run elsewhere

Some agent programs only show their terminal on your machine, while their commands run on another one: a cloud VM, a container, a remote host. Messages still reach them, because roomd types them into the terminal, but `vz` can't: the script isn't there, and roomd only listens on your machine's `127.0.0.1`.

Mark such a type `"remote": true` (or tick **Runs its commands elsewhere** in the editor). Its agents are introduced to the room differently: instead of running `vz`, they write the request in their reply, between double square brackets:

```
[[vz send Jingo "the login flow is fixed, can you re-test?"]]
```

roomd reads remote agents' screens, runs each new request as that agent, and types the answer to `who`, `board` and `card` back in as a new prompt (`send`, `broadcast` and `status` only answer if they fail). Nothing is exposed to the network. A request inside text roomd typed in, such as a message quoting one, never runs, and the same request coming back into view (a full-screen program redrawn or scrolled back) doesn't run again. Requests written while roomd was stopped are skipped.

## Layout

```
src/shared/protocol.ts   room events and commands; the multiplayer boundary
src/server/main.ts       roomd: HTTP, websockets, Claude hook endpoint
src/server/supervisor.ts spawns, kills, polls and re-adopts tmux sessions
src/server/adapters/     per-CLI state detection
src/server/terminal.ts   PTY bridge: each overlay is one more tmux client
src/server/jukebox.ts    shared music queue, YouTube link parsing and titles
src/server/tools.ts      foreground-program detection for laptop logos
src/server/postbox.ts    agent-to-agent message queue and delivery
src/server/screen-requests.ts  [[vz ...]] requests read off remote agents' screens
src/server/names.ts      the room's name list
src/server/setup.ts      first run: finds agent CLIs, writes the first config, the welcome tour
prompts/tour.md          what the tour guide is asked to show
bin/vz                   the command agents use to message each other (vw, tt: old names)
web/                     the room (Vite, plain TS, SVG avatars, xterm.js, YouTube player)
web/themes/              holiday themes: date window, decorations, avatar costume
```

## Security

roomd listens on 127.0.0.1 only. The terminal socket is effectively a shell, so websocket upgrades must come from roomd's own origin, and requests to the hook endpoint that carry a browser `Origin` are rejected. Only an agent's owner can attach to its terminal. That rule will matter once other players can join.

## License

MIT. See [LICENSE](LICENSE).
