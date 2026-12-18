import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_MAX_TRACK_MINUTES, MAX_BPM, MIN_BPM, type MusicState, type Track, livePosition } from '../shared/protocol.ts';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const OEMBED_TIMEOUT_MS = 5000;

export function parseYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return VIDEO_ID.test(trimmed) ? trimmed : null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  let candidate: string | null | undefined;
  if (host === 'youtu.be') candidate = url.pathname.split('/')[1];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    candidate =
      url.pathname === '/watch'
        ? url.searchParams.get('v')
        : url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)?.[1];
  }
  return candidate && VIDEO_ID.test(candidate) ? candidate : null;
}

/** oEmbed needs no API key and refuses private or non-embeddable videos, which we couldn't play anyway. */
async function fetchTitle(videoId: string): Promise<string> {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl)}`, {
    signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS),
  }).catch(() => null);
  const fallback = `YouTube video ${videoId}`;
  if (!res) return fallback; // offline or slow: still queue it, the player will tell us if it's unplayable
  if (!res.ok) throw new Error("That video is private, removed, or doesn't allow embedding");
  // Live streams come back with neither field.
  const { title, author_name: author } = (await res.json()) as { title?: string; author_name?: string };
  if (!title) return author ? `${author} (live)` : fallback;
  return author && !title.toLowerCase().includes(author.toLowerCase()) ? `${author} – ${title}` : title;
}

const emptyState = (): MusicState => ({
  current: null,
  queue: [],
  playing: false,
  positionSec: 0,
  positionAt: Date.now(),
  maxTrackMinutes: DEFAULT_MAX_TRACK_MINUTES,
});

export class Jukebox {
  private state: MusicState;

  constructor(
    private readonly savePath: string,
    private readonly onChange: (music: MusicState) => void,
  ) {
    this.state = existsSync(savePath) ? { ...emptyState(), ...JSON.parse(readFileSync(savePath, 'utf8')) } : emptyState();
  }

  snapshot(): MusicState {
    return this.state;
  }

  async add(url: string, addedBy: string): Promise<void> {
    const videoId = parseYouTubeId(url);
    if (!videoId) throw new Error('That doesn’t look like a YouTube link');
    const track: Track = { id: randomBytes(4).toString('hex'), videoId, title: await fetchTitle(videoId), addedBy, bpm: null };
    if (this.state.current) this.commit({ queue: [...this.state.queue, track] });
    else this.start(track);
  }

  play(): void {
    if (this.state.current && !this.state.playing) this.commit({ playing: true, positionAt: Date.now() });
  }

  pause(positionSec: number): void {
    if (!this.state.playing) return;
    const now = Date.now();
    const position = Number.isFinite(positionSec) && positionSec >= 0 ? positionSec : livePosition(this.state, now);
    this.commit({ playing: false, positionSec: position, positionAt: now });
  }

  skip(): void {
    this.advance();
  }

  /** Reorders what's up next once; the current track keeps playing. */
  shuffle(): void {
    const queue = [...this.state.queue];
    for (let i = queue.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [queue[i], queue[j]] = [queue[j]!, queue[i]!];
    }
    this.commit({ queue });
  }

  /** Several clients may report the same ending; only the first one for the current track counts. */
  ended(trackId: string): void {
    if (this.state.current?.id === trackId) this.advance();
  }

  /**
   * Skips the current track if it's over the length limit, returning it; several pages may report the same track.
   * Tracks `exempt` added (the human's own picks) always play.
   */
  checkLength(trackId: string, durationSec: number, exempt: string): Track | null {
    const track = this.state.current;
    const limit = this.state.maxTrackMinutes;
    if (!track || track.id !== trackId || limit === null || track.addedBy === exempt) return null;
    if (!Number.isFinite(durationSec) || durationSec <= limit * 60) return null;
    this.advance();
    return track;
  }

  setMaxLength(minutes: number | null): void {
    if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 600)) throw new Error('Pick a length between 1 and 600 minutes');
    this.commit({ maxTrackMinutes: minutes });
  }

  /** Moves a queued track so it ends up at `toIndex` (0 plays next). */
  move(trackId: string, toIndex: number): void {
    const from = this.state.queue.findIndex((t) => t.id === trackId);
    if (from < 0) throw new Error('That track is no longer in the queue');
    if (!Number.isInteger(toIndex)) throw new Error('Bad queue position');
    const queue = [...this.state.queue];
    const [track] = queue.splice(from, 1);
    queue.splice(Math.max(0, Math.min(queue.length, toIndex)), 0, track!);
    this.commit({ queue });
  }

  remove(trackId: string): void {
    this.commit({ queue: this.state.queue.filter((t) => t.id !== trackId) });
  }

  setBpm(trackId: string, bpm: number): void {
    if (!Number.isFinite(bpm) || bpm < MIN_BPM || bpm > MAX_BPM) throw new Error(`BPM must be between ${MIN_BPM} and ${MAX_BPM}`);
    const rounded = Math.round(bpm);
    const withBpm = (t: Track) => (t.id === trackId ? { ...t, bpm: rounded } : t);
    this.commit({ current: this.state.current && withBpm(this.state.current), queue: this.state.queue.map(withBpm) });
  }

  private advance(): void {
    const [next, ...rest] = this.state.queue;
    if (next) this.start(next, rest);
    else this.commit({ current: null, playing: false, positionSec: 0, positionAt: Date.now() });
  }

  private start(track: Track, queue = this.state.queue): void {
    this.commit({ current: track, queue, playing: true, positionSec: 0, positionAt: Date.now() });
  }

  private commit(patch: Partial<MusicState>): void {
    this.state = { ...this.state, ...patch };
    mkdirSync(dirname(this.savePath), { recursive: true });
    writeFileSync(this.savePath, JSON.stringify(this.state, null, 2));
    this.onChange(this.state);
  }
}
