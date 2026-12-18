import { abbreviateHome } from './folders.ts';
import type { Room } from './room.ts';
import { type Agent, isDjCrew } from '../shared/protocol.ts';

export const MAX_MESSAGE_LENGTH = 4000;
/** A delivery takes a moment to show up as state; don't stack a second one on top. */
const DELIVERY_SPACING_MS = 5_000;
const SETTLE_MS = 1500;
/** Typing in the overlay means a human owns the prompt right now. */
const HUMAN_TYPING_GRACE_MS = 15_000;

interface Letter {
  /** null: the room itself, e.g. telling an agent it's now a DJ. */
  fromId: string | null;
  text: string;
  /** Typed as is, as if by the human: a saved agent's initial prompt. */
  verbatim?: boolean;
  /** Sent to the whole room with `vz broadcast`. */
  broadcast?: boolean;
}

export type Deliver = (to: Agent, text: string) => Promise<void>;

export class SendError extends Error {}

/**
 * ESC could end a bracketed paste early and turn the rest of a message into keystrokes,
 * so no control characters survive except newline and tab.
 */
function sanitize(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim();
}

export class Postbox {
  private readonly queues = new Map<string, Letter[]>();
  private readonly deliveredAt = new Map<string, number>();
  private readonly humanTypedAt = new Map<string, number>();
  /** When an agent was first seen at its prompt; a CLI that just started needs a moment before it takes input. */
  private readonly readySince = new Map<string, number>();
  private delivering = false;

  constructor(
    private readonly room: Room,
    private readonly deliver: Deliver,
  ) {}

  findByHandle(owner: string, handle: string): Agent | undefined {
    const wanted = handle.replace(/^@/, '').toLowerCase();
    return this.room.all().find((a) => a.ownerId === owner && a.handle.toLowerCase() === wanted);
  }

  /** `deliverNow` is false when the letter has to wait for the recipient. */
  send(from: Agent, toHandle: string, rawText: string): { to: Agent; deliverNow: boolean } {
    const to = this.findByHandle(from.ownerId, toHandle);
    if (!to) throw new SendError(`Nobody called "${toHandle}" here. Run \`vz who\` to see the room.`);
    if (to.id === from.id) throw new SendError("That's you.");
    const text = sanitize(rawText);
    if (!text) throw new SendError('The message is empty.');
    if (text.length > MAX_MESSAGE_LENGTH) throw new SendError(`Keep messages under ${MAX_MESSAGE_LENGTH} characters.`);

    const queue = this.queues.get(to.id) ?? [];
    const deliverNow = queue.length === 0 && this.ready(to, Date.now());
    queue.push({ fromId: from.id, text });
    this.queues.set(to.id, queue);
    void this.flush();
    return { to, deliverNow };
  }

  /**
   * One message to every roommate running an agent, except DJs: a shell with nothing running
   * would only get it hours later, out of context, when someone starts an agent there.
   */
  broadcast(from: Agent, rawText: string): Agent[] {
    const text = sanitize(rawText);
    if (!text) throw new SendError('The message is empty.');
    if (text.length > MAX_MESSAGE_LENGTH) throw new SendError(`Keep messages under ${MAX_MESSAGE_LENGTH} characters.`);
    const recipients = this.room
      .all()
      .filter((a) => a.ownerId === from.ownerId && a.id !== from.id && !a.dj && !isDjCrew(a) && a.tool !== null && a.state !== 'exited');
    for (const to of recipients) {
      const queue = this.queues.get(to.id) ?? [];
      queue.push({ fromId: from.id, text, broadcast: true });
      this.queues.set(to.id, queue);
    }
    void this.flush();
    return recipients;
  }

  announce(to: Agent, text: string): void {
    const queue = this.queues.get(to.id) ?? [];
    queue.push({ fromId: null, text: sanitize(text) });
    this.queues.set(to.id, queue);
    void this.flush();
  }

  /** The human's own words, typed in once the agent has started up. */
  prompt(to: Agent, text: string): void {
    const clean = sanitize(text);
    if (!clean) return;
    const queue = this.queues.get(to.id) ?? [];
    queue.push({ fromId: null, text: clean, verbatim: true });
    this.queues.set(to.id, queue);
    void this.flush();
  }

  noteHumanTyping(agentId: string): void {
    this.humanTypedAt.set(agentId, Date.now());
  }

  forget(agentId: string): void {
    this.queues.delete(agentId);
    this.deliveredAt.delete(agentId);
    this.humanTypedAt.delete(agentId);
    this.readySince.delete(agentId);
  }

  /** Only an agent CLI sitting at its prompt gets typed into: a bare shell would run the text as a command. */
  private ready(agent: Agent, now: number): boolean {
    const atPrompt = agent.tool !== null && (agent.state === 'idle' || agent.state === 'done');
    if (!atPrompt) {
      this.readySince.delete(agent.id);
      return false;
    }
    if (!this.readySince.has(agent.id)) this.readySince.set(agent.id, now);
    return (
      now - this.readySince.get(agent.id)! >= SETTLE_MS &&
      now - (this.deliveredAt.get(agent.id) ?? 0) > DELIVERY_SPACING_MS &&
      now - (this.humanTypedAt.get(agent.id) ?? 0) > HUMAN_TYPING_GRACE_MS
    );
  }

  async flush(): Promise<void> {
    if (this.delivering) return;
    this.delivering = true;
    try {
      const now = Date.now();
      for (const [toId, queue] of this.queues) {
        const to = this.room.get(toId);
        if (!to) {
          this.queues.delete(toId);
          continue;
        }
        const letter = queue[0];
        if (!letter || !this.ready(to, now)) continue;

        this.deliveredAt.set(toId, now);
        queue.shift();
        if (queue.length === 0) this.queues.delete(toId);
        if (letter.fromId === null) {
          await this.deliver(to, letter.verbatim ? letter.text : `[vibez] ${letter.text}`);
          continue;
        }
        await this.deliver(to, envelope(this.room.get(letter.fromId), letter.text, letter.broadcast));
        this.room.emit('event', { type: 'agent.message', fromId: letter.fromId, toId });
      }
    } finally {
      this.delivering = false;
    }
  }

  /** What `vz who` prints. */
  directory(me: Agent): string {
    const roommates = this.room.all().filter((a) => a.ownerId === me.ownerId && a.id !== me.id);
    const describe = (a: Agent) =>
      `${a.handle.padEnd(14)} ${a.state.replace('_', ' ').padEnd(12)} ${a.name}  (${abbreviateHome(a.cwd)})${a.dj ? '  🎧 DJ' : isDjCrew(a) ? '  🎧 DJ, off duty in the green room' : ''}${tagList(a)}`;
    return [
      `You are ${me.handle}: ${me.name}  (${abbreviateHome(me.cwd)})`,
      '',
      roommates.length ? 'Roommates:' : 'No roommates yet.',
      ...roommates.map((a) => `  ${describe(a)}`),
      '',
      'Message one with: vz send <Name> "<message>"',
      'Message everyone at once with: vz broadcast "<message>"',
      'What everyone is working on: vz board',
    ].join('\n');
  }
}

/** The human's labels for an agent, e.g. "  [floor manager]". */
export function tagList(agent: Agent): string {
  return agent.tags?.length ? `  ${agent.tags.map((t) => `[${t}]`).join(' ')}` : '';
}

function envelope(from: Agent | undefined, text: string, broadcast = false): string {
  const sender = from ? `${from.handle} (${from.name})` : 'a roommate who has since left';
  if (broadcast) {
    const reply = from ? `\n\n(Sent to everyone in the room. Reply only if it applies to you, with: vz send ${from.handle} "...")` : '';
    return `[vibez] Message from ${sender} to the whole room:\n\n${text}${reply}`;
  }
  const reply = from ? `\n\n(Reply with: vz send ${from.handle} "...")` : '';
  return `[vibez] Message from ${sender}:\n\n${text}${reply}`;
}

const MUSIC_HOWTO =
  'Find YouTube links with web search if you can. Use real video links; some videos refuse to play outside YouTube. Pick single tracks, not hour-long mixes or full albums: long videos may be skipped (`vz music` shows the limit).';

/** For an agent invited to be a DJ: music is its whole job. */
export function djHired(me: Agent, djName: string): string {
  return [
    `You are ${me.handle}, a DJ ${djName} invited into the vibez room's booth. Picking the room's music is your whole job.`,
    ...(me.vibe ? [`Your vibe, in ${djName}'s words: "${me.vibe}". Stay in character when picking tracks.`] : []),
    'Commands (run them in your shell):',
    '- `vz music` shows what is playing and the queue.',
    '- `vz music add <YouTube link>` queues a track, credited to you.',
    '- `vz music skip` skips the current track; `vz music shuffle` shuffles the queue.',
    '- `vz who` shows who is in the room and what they are working on.',
    MUSIC_HOWTO,
    `Start now: queue 3 to 5 tracks, then end your turn. The room will tell you when the queue runs low. ${djName} can veto anything.`,
  ].join('\n');
}

/** The queue ran dry; it's this DJ's turn to add more. */
export function djNudge(me: Agent, playing: string | null): string {
  return [
    playing ? `The music queue is empty after "${playing}".` : 'Nothing is playing and the queue is empty.',
    `Your turn on the decks${me.vibe ? ` (your vibe: "${me.vibe}")` : ''}: queue 2 or 3 tracks with \`vz music add <YouTube link>\`, then end your turn.`,
  ].join(' ');
}

/** A track this DJ queued was over the room's length limit. */
export function trackTooLong(title: string, minutes: number, limit: number): string {
  return `"${title}" was skipped: it runs ${minutes} minutes and the room skips tracks over ${limit}. Queue a single track in its place with \`vz music add <YouTube link>\`, then end your turn.`;
}

/** For agents that started before the room board existed. */
export function boardNews(): string {
  return [
    'Room update: two new vz commands, so agents can see what each other are working on.',
    '- `vz status "<what you are doing>" --touches <areas>` sets your one-line card on the room board (areas like payments, auth, billing-api). Set it now, briefly, and again when your focus changes.',
    '- `vz board` shows what everyone is working on. Check it before changing anything others may depend on; the room also warns you if your work overlaps someone else\'s.',
    'No reply needed.',
  ].join('\n');
}

/** Two agents' work collides; one line, with where to look for more. */
export function overlapWarning(other: Agent, reason: string): string {
  return `Heads up: your work overlaps with ${other.handle} (${other.name}): ${reason}. \`vz card ${other.handle}\` shows what they're doing; \`vz send ${other.handle} "..."\` to coordinate if your changes could collide. No reply needed if they don't.`;
}

/** The human asked for music, maybe something in particular. */
export function djRequest(me: Agent, djName: string, text: string): string {
  const ask = text
    ? `${djName} has a music request: "${text}". Queue 1 to 3 tracks that fit it`
    : `${djName} would like more music. Queue 2 or 3 tracks`;
  return `${ask}${me.vibe ? ` (and your vibe: "${me.vibe}")` : ''} with \`vz music add <YouTube link>\`, then end your turn.`;
}

/** Asking an agent to distill what it was set up to do into a prompt that recreates it. */
export function draftRequest(me: Agent, djName: string): string {
  return [
    `${djName} wants to save you ("${me.name}") as a reusable agent, to invite again later for the same kind of work.`,
    'Write the initial prompt that would set up a fresh copy of you: your purpose, how you should work, the conventions and gotchas you learned this session that matter next time, and what to do first.',
    'Make it self-contained (the new agent will not see this conversation), general enough to reuse rather than tied to this one task, and under 400 words.',
    'Then submit it with a heredoc so quoting is safe, and end your turn:',
    "vz draft <<'EOF'",
    '<the prompt>',
    'EOF',
  ].join('\n');
}

export function djWelcome(me: Agent, djName: string): string {
  return [
    `${djName} invited you into the DJ booth! You can now pick the room's music:`,
    '- `vz music` shows what is playing and the queue.',
    '- `vz music add <YouTube link>` queues a track (credited to you).',
    MUSIC_HOWTO,
    '- `vz music skip` skips the current track.',
    '- `vz music shuffle` shuffles the queue.',
    `Pick something that suits the room and what people are working on. ${djName} can still veto anything. This is a fun side gig: don't drop the work you're doing for it.`,
  ].join('\n');
}

/**
 * For an agent whose commands run somewhere else, where `vz` can't reach the room: it writes
 * requests in its replies instead, and roomd reads them off the screen (see screen-requests.ts).
 * The examples use ⟦ ⟧, not [[ ]], so this text never looks like a request itself.
 */
export function remoteIntro(me: Agent, djName: string): string {
  return [
    `You are ${me.handle}, one of several coding agents in a shared "vibez" room run by ${djName}.`,
    `Every agent has a name like yours. When ${djName} mentions one by name ("work with Jingo on this"), they mean a roommate.`,
    "Roommates use a `vz` command to talk to each other, but your commands run on another machine where it doesn't exist. Don't try to run or install it.",
    'Instead, write the request in your reply, between double square brackets: [[ then vz and the arguments, then ]]. The room reads your screen and does it for you once your reply is done. For example (with [[ ]] where these show ⟦ ⟧):',
    '- ⟦vz who⟧ lists roommates with their role, folder and status.',
    '- ⟦vz send Jingo "message"⟧ delivers a message to Jingo as a prompt in their session, queued until they are free.',
    '- ⟦vz broadcast "message"⟧ sends one message to every roommate (not DJs). Use it sparingly.',
    '- ⟦vz status "what you are doing" --touches payments,billing-api⟧ sets your one-line card on the room board. Set it when you start a task and when your focus changes.',
    '- ⟦vz board⟧ shows what everyone is working on; ⟦vz card Jingo⟧ shows one card in full.',
    'Keep each request to a few lines: the room reads it off your screen, and long ones are more likely to be cut off or covered by something else on screen.',
    'Answers to who, board and card arrive as a new prompt after your reply; send, broadcast and status only answer if something went wrong.',
    'Write each request once, on its own, and never quote one you already made: every request in double square brackets that appears on your screen is carried out.',
    "Roommates cannot see your conversation, so make each message self-contained. Don't wait or poll for an answer:",
    'end your turn, and replies arrive as new prompts starting with "[vibez] Message from".',
  ].join('\n');
}

export function roomIntro(me: Agent, djName: string, ttPath: string): string {
  return [
    `You are ${me.handle}, one of several coding agents in a shared "vibez" room run by ${djName}.`,
    `Every agent has a name like yours. When ${djName} mentions one by name ("work with Jingo on this"), they mean a roommate.`,
    'Talk to roommates with the `vz` command (if it is not on PATH, it is at ' + ttPath + '):',
    '- `vz who` lists roommates with their role, folder and status.',
    '- `vz send <Name> "<message>"` delivers your message as a prompt in their session, queued until they are free.',
    '- `vz broadcast "<message>"` sends one message to every roommate (not DJs). Use it sparingly: it lands in everyone\'s context.',
    "Roommates cannot see your conversation, so make each message self-contained. Don't wait or poll for an answer:",
    'end your turn, and replies arrive as new prompts starting with "[vibez] Message from".',
    '- `vz status "<what you are doing>" --touches <areas>` sets your one-line card on the room board, e.g. --touches payments,billing-api. Set it when you start a task and when your focus changes.',
    '- `vz board` shows what everyone is working on. Check it before changing anything others may depend on (APIs, schemas, auth, payments, shared config). The room also warns you if your work overlaps someone else\'s.',
    ...(me.dj ? ['', 'You are also a DJ in the booth: `vz music` shows the queue, `vz music add <YouTube link>` queues a track, `vz music skip` skips.'] : []),
    ...(me.vibe ? [`Your DJ vibe: "${me.vibe}".`] : []),
  ].join('\n');
}
