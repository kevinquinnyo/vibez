import { type ClientCommand, DEFAULT_MAX_TRACK_MINUTES, type LikedTrack, type MusicState, livePosition } from '../src/shared/protocol.ts';

/** Minimal slice of the YouTube IFrame Player API we use. */
interface YouTubePlayer {
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
}

declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, options: object) => YouTubePlayer };
    onYouTubeIframeAPIReady?: () => void;
  }
}

const PlayerState = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } as const;
const DRIFT_TOLERANCE_SEC = 4;
const AUTOPLAY_CHECK_MS = 2500;
const TAP_RESET_MS = 2000;
const TAPS_NEEDED = 4;
const VOLUME_KEY = 'vibez.volume';

const jukebox = document.querySelector<HTMLDivElement>('#jukebox')!;
const playerHost = jukebox.querySelector<HTMLDivElement>('#yt-player')!;
const unmuteButton = jukebox.querySelector<HTMLButtonElement>('.tv-unmute')!;
const titleEl = jukebox.querySelector<HTMLSpanElement>('.np-title')!;
const toggleButton = jukebox.querySelector<HTMLButtonElement>('.np-toggle')!;
const skipButton = jukebox.querySelector<HTMLButtonElement>('.np-skip')!;
const shuffleButton = jukebox.querySelector<HTMLButtonElement>('.np-shuffle')!;
const maxLengthButton = jukebox.querySelector<HTMLButtonElement>('.np-maxlen')!;
const volumeInput = jukebox.querySelector<HTMLInputElement>('.np-volume')!;
const tapButton = jukebox.querySelector<HTMLButtonElement>('.np-tap')!;
const addForm = jukebox.querySelector<HTMLFormElement>('.np-add')!;
const queueList = jukebox.querySelector<HTMLOListElement>('.np-queue')!;
const likeButton = jukebox.querySelector<HTMLButtonElement>('.np-like')!;
const likedPanel = jukebox.querySelector<HTMLDetailsElement>('.np-liked')!;
const likedCount = likedPanel.querySelector<HTMLSpanElement>('.np-liked-count')!;
const likedList = likedPanel.querySelector<HTMLUListElement>('.np-liked-list')!;
let likes: LikedTrack[] = [];

let music: MusicState | null = null;
let player: YouTubePlayer | null = null;
let playerReady: Promise<YouTubePlayer> | null = null;
let loadedTrackId: string | null = null;
let lastPlayerState: number = PlayerState.UNSTARTED;
/** The track whose length this page already reported, so it's sent once per track. */
let lengthReportedFor: string | null = null;
let taps: number[] = [];
/** document-timeline time of a beat, so bobbing lands on the beat and not just at its speed. */
let beatOrigin = 0;
let volume = Number(localStorage.getItem(VOLUME_KEY) ?? 70);

let send: (cmd: ClientCommand) => void = () => {};
let toast: (message: string) => void = () => {};
let onBeatChange: () => void = () => {};

export function initJukebox(deps: {
  send: typeof send;
  toast: typeof toast;
  onBeatChange: typeof onBeatChange;
}): void {
  ({ send, toast, onBeatChange } = deps);
  volumeInput.value = String(volume);
  setInterval(() => void sync(), 2000);
}

/** Your liked songs, most recent first. */
export function setLikes(next: LikedTrack[]): void {
  likes = next;
  render();
  renderLikes();
}

function renderLikes(): void {
  likedPanel.hidden = !likes.length;
  likedCount.textContent = `(${likes.length})`;
  likedList.replaceChildren(
    ...likes.map((track) => {
      const li = document.createElement('li');
      const link = document.createElement('a');
      link.href = `https://www.youtube.com/watch?v=${encodeURIComponent(track.videoId)}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = track.title;
      link.title = `${track.title}\nliked ${new Date(track.likedAt).toLocaleDateString()} · queued by ${track.addedBy}\nOpens on YouTube`;
      const queue = document.createElement('button');
      queue.type = 'button';
      queue.textContent = '+';
      queue.title = 'Queue it again';
      queue.addEventListener('click', () => send({ type: 'music.queueLiked', videoId: track.videoId }));
      const unlike = document.createElement('button');
      unlike.type = 'button';
      unlike.className = 'unlike';
      unlike.textContent = '×';
      unlike.title = 'Remove from your likes';
      unlike.addEventListener('click', () => send({ type: 'music.unlike', videoId: track.videoId }));
      li.append(link, queue, unlike);
      return li;
    }),
  );
}

export function setMusic(next: MusicState): void {
  const beatBefore = beatSeconds();
  const playingBefore = isMusicPlaying();
  music = next;
  render();
  void sync();
  if (beatSeconds() !== beatBefore || isMusicPlaying() !== playingBefore) onBeatChange();
}

export function isMusicPlaying(): boolean {
  return Boolean(music?.playing && music.current);
}

export function beatSeconds(): number | null {
  const bpm = music?.current?.bpm;
  return isMusicPlaying() && bpm ? 60 / bpm : null;
}

export function beatPhaseOrigin(): number {
  return beatOrigin;
}

// ---- player -----------------------------------------------------------------

/** Loaded lazily so nothing is fetched from YouTube until there is something to play. */
function ensurePlayer(): Promise<YouTubePlayer> {
  playerReady ??= new Promise((resolve) => {
    window.onYouTubeIframeAPIReady = () => {
      const created = new window.YT!.Player(playerHost, {
        host: 'https://www.youtube-nocookie.com',
        width: '100%',
        height: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1, origin: location.origin },
        events: {
          onReady: () => {
            player = created;
            created.setVolume(volume);
            resolve(created);
          },
          onStateChange: (e: { data: number }) => handleStateChange(e.data),
          onError: (e: { data: number }) => {
            const track = music?.current;
            if (!track) return;
            toast(`Can't play "${track.title}" (YouTube error ${e.data}), skipping`);
            send({ type: 'music.ended', trackId: track.id });
          },
        },
      });
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.append(script);
  });
  return playerReady;
}

function handleStateChange(state: number): void {
  const track = music?.current;
  const previous = lastPlayerState;
  lastPlayerState = state;
  if (!track || !player) return;

  if (state === PlayerState.ENDED) send({ type: 'music.ended', trackId: track.id });
  // Someone used the video's own controls; make the room follow. Autoplay blocks never reach PLAYING, so they don't count.
  else if (state === PlayerState.PAUSED && previous === PlayerState.PLAYING && music?.playing)
    send({ type: 'music.pause', positionSec: player.getCurrentTime() });
  else if (state === PlayerState.PLAYING && !music?.playing) send({ type: 'music.play' });
  if (state === PlayerState.PLAYING) reportLength(track.id);
}

/** Only the player knows how long a video is; roomd decides whether that's too long. Live streams report 0. */
function reportLength(trackId: string): void {
  if (!player || !music?.maxTrackMinutes || lengthReportedFor === trackId) return;
  const durationSec = player.getDuration();
  if (!(durationSec > 0)) return;
  lengthReportedFor = trackId;
  if (durationSec > music.maxTrackMinutes * 60) send({ type: 'music.duration', trackId, durationSec });
}

async function sync(): Promise<void> {
  if (!music?.current) {
    loadedTrackId = null;
    player?.stopVideo();
    return;
  }
  const p = await ensurePlayer();
  const track = music.current;
  const expected = livePosition(music, Date.now());

  if (loadedTrackId !== track.id) {
    loadedTrackId = track.id;
    const options = { videoId: track.videoId, startSeconds: expected };
    if (music.playing) {
      p.loadVideoById(options);
      setTimeout(checkAutoplay, AUTOPLAY_CHECK_MS);
    } else p.cueVideoById(options);
    return;
  }

  const state = p.getPlayerState();
  if (state === PlayerState.ENDED) return; // waiting for the room to advance
  if (music.playing) {
    if (state !== PlayerState.PLAYING && state !== PlayerState.BUFFERING) p.playVideo();
    if (state === PlayerState.PLAYING && Math.abs(p.getCurrentTime() - expected) > DRIFT_TOLERANCE_SEC) p.seekTo(expected, true);
  } else if (state === PlayerState.PLAYING) p.pauseVideo();
}

/** Browsers block sound until the page has been interacted with; fall back to muted playback. */
function checkAutoplay(): void {
  if (!player || !music?.playing) return;
  const state = player.getPlayerState();
  if (state === PlayerState.PLAYING || state === PlayerState.BUFFERING || state === PlayerState.ENDED) return;
  player.mute();
  player.playVideo();
  unmuteButton.hidden = false;
}

// ---- rendering ----------------------------------------------------------------

function render(): void {
  const current = music?.current ?? null;
  jukebox.classList.toggle('idle', !current);
  jukebox.classList.toggle('playing', isMusicPlaying());
  titleEl.textContent = current ? current.title : 'nothing playing';
  titleEl.title = current ? `${current.title}\nadded by ${current.addedBy}` : '';
  toggleButton.textContent = music?.playing ? '⏸' : '▶';
  toggleButton.disabled = skipButton.disabled = tapButton.disabled = !current;
  shuffleButton.disabled = (music?.queue.length ?? 0) < 2;
  const limit = music?.maxTrackMinutes ?? null;
  maxLengthButton.setAttribute('aria-pressed', String(limit !== null));
  maxLengthButton.textContent = limit ? `⏱ ${limit}m` : '⏱ any';
  maxLengthButton.title = limit
    ? `Tracks DJs queue that run over ${limit} minutes are skipped (yours always play). Click to allow any length.`
    : `Tracks of any length play. Click to skip DJ picks over ${DEFAULT_MAX_TRACK_MINUTES} minutes.`;
  tapButton.textContent = current?.bpm ? `♩ ${current.bpm}` : 'tap ♩';
  const liked = Boolean(current && likes.some((t) => t.videoId === current.videoId));
  likeButton.hidden = !current;
  likeButton.textContent = liked ? '♥' : '♡';
  likeButton.setAttribute('aria-pressed', String(liked));
  likeButton.title = liked ? 'You liked this. Click to unlike' : 'Like this song: it goes in your liked list, and the DJs see what you like';

  queueList.replaceChildren(
    ...(music?.queue ?? []).map((track, index) => {
      const li = document.createElement('li');
      li.draggable = true;
      li.dataset.trackId = track.id;
      li.dataset.index = String(index);
      const title = document.createElement('span');
      title.textContent = track.title;
      const credit = document.createElement('small');
      credit.className = 'added-by';
      credit.textContent = ` · ${track.addedBy}`;
      title.append(credit);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.title = 'Remove from queue';
      remove.addEventListener('click', () => send({ type: 'music.remove', trackId: track.id }));
      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'play-next';
      next.textContent = '⤒';
      next.title = 'Play next';
      next.hidden = index === 0;
      next.addEventListener('click', () => send({ type: 'music.move', trackId: track.id, toIndex: 0 }));
      li.append(title, next, remove);
      return li;
    }),
  );
}

// ---- reordering the queue -----------------------------------------------------------

let draggedId: string | null = null;

/** Above or below the middle of the row under the pointer: where the dragged track would land. */
function dropSpot(e: DragEvent): { li: HTMLLIElement; after: boolean } | null {
  const li = (e.target as Element).closest?.<HTMLLIElement>('.np-queue li');
  if (!li) return null;
  const box = li.getBoundingClientRect();
  return { li, after: e.clientY > box.top + box.height / 2 };
}

function clearDropMarks(): void {
  for (const li of queueList.querySelectorAll('.drop-before, .drop-after')) li.classList.remove('drop-before', 'drop-after');
}

queueList.addEventListener('dragstart', (e) => {
  const li = (e.target as Element).closest<HTMLLIElement>('li');
  if (!li?.dataset.trackId) return;
  draggedId = li.dataset.trackId;
  li.classList.add('dragging');
  e.dataTransfer!.effectAllowed = 'move';
  e.dataTransfer!.setData('text/plain', li.textContent ?? '');
});

queueList.addEventListener('dragover', (e) => {
  const spot = draggedId ? dropSpot(e) : null;
  if (!spot) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = 'move';
  clearDropMarks();
  spot.li.classList.add(spot.after ? 'drop-after' : 'drop-before');
});

queueList.addEventListener('drop', (e) => {
  const spot = dropSpot(e);
  const from = (music?.queue ?? []).findIndex((t) => t.id === draggedId);
  if (spot && draggedId && from >= 0) {
    e.preventDefault();
    let to = Number(spot.li.dataset.index) + (spot.after ? 1 : 0);
    if (to > from) to--; // the dragged track leaves its old spot first
    if (to !== from) send({ type: 'music.move', trackId: draggedId, toIndex: to });
  }
  clearDropMarks();
});

queueList.addEventListener('dragend', () => {
  draggedId = null;
  clearDropMarks();
  queueList.querySelector('.dragging')?.classList.remove('dragging');
});

// ---- controls -------------------------------------------------------------------

toggleButton.addEventListener('click', () => {
  if (!music?.current) return;
  if (music.playing) send({ type: 'music.pause', positionSec: player?.getCurrentTime() ?? livePosition(music, Date.now()) });
  else send({ type: 'music.play' });
});

skipButton.addEventListener('click', () => send({ type: 'music.skip' }));
likeButton.addEventListener('click', () => {
  const current = music?.current;
  if (!current) return;
  if (likes.some((t) => t.videoId === current.videoId)) send({ type: 'music.unlike', videoId: current.videoId });
  else {
    send({ type: 'music.like', trackId: current.id });
    likeButton.classList.remove('pop');
    void likeButton.offsetWidth; // restart the animation
    likeButton.classList.add('pop');
  }
});
shuffleButton.addEventListener('click', () => send({ type: 'music.shuffle' }));
maxLengthButton.addEventListener('click', () =>
  send({ type: 'music.setMaxLength', minutes: music?.maxTrackMinutes ? null : DEFAULT_MAX_TRACK_MINUTES }),
);

volumeInput.addEventListener('input', () => {
  volume = Number(volumeInput.value);
  localStorage.setItem(VOLUME_KEY, String(volume));
  player?.setVolume(volume);
});

unmuteButton.addEventListener('click', () => {
  player?.unMute();
  player?.setVolume(volume);
  unmuteButton.hidden = true;
});

tapButton.addEventListener('click', () => {
  const track = music?.current;
  if (!track) return;
  const now = document.timeline.currentTime as number;
  if (taps.length && now - taps[taps.length - 1]! > TAP_RESET_MS) taps = [];
  taps = [...taps.slice(-7), now];
  tapButton.classList.remove('pulse');
  void tapButton.offsetWidth; // restart the pulse animation
  tapButton.classList.add('pulse');
  if (taps.length < TAPS_NEEDED) {
    tapButton.textContent = `tap ${'•'.repeat(taps.length)}`;
    return;
  }
  const averageMs = (taps[taps.length - 1]! - taps[0]!) / (taps.length - 1);
  beatOrigin = now;
  send({ type: 'music.bpm', trackId: track.id, bpm: 60_000 / averageMs });
  onBeatChange();
});

/** A link is queued; anything else is a request for the DJs, and nothing at all asks them for more. */
function sendFromQueueBox(requestIfEmpty: boolean): void {
  const input = addForm.elements.namedItem('url') as HTMLInputElement;
  const text = input.value.trim();
  if (!text && !requestIfEmpty) return;
  send(/^(https?:\/\/|www\.|youtu)/i.test(text) ? { type: 'music.add', url: text } : { type: 'music.request', text });
  input.value = '';
}

addForm.addEventListener('submit', (e) => {
  e.preventDefault();
  sendFromQueueBox(false);
});
jukebox.querySelector('.np-request')!.addEventListener('click', () => sendFromQueueBox(true));
