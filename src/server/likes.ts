/**
 * Songs each person liked, kept on this machine in .vibez/likes.json. Keyed by player, so a
 * shared room later keeps everyone's taste apart. A song is its YouTube video: liking the same
 * video again, from any queue, is the same like.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LikedTrack, Track } from '../shared/protocol.ts';

type SaveFile = Record<string, LikedTrack[]>;

export class Likes {
  private byPlayer: SaveFile;

  constructor(private readonly savePath: string) {
    this.byPlayer = existsSync(savePath) ? (JSON.parse(readFileSync(savePath, 'utf8')) as SaveFile) : {};
  }

  /** Most recently liked first. */
  list(playerId: string): LikedTrack[] {
    return this.byPlayer[playerId] ?? [];
  }

  has(playerId: string, videoId: string): boolean {
    return this.list(playerId).some((t) => t.videoId === videoId);
  }

  like(playerId: string, track: Track): void {
    if (this.has(playerId, track.videoId)) return;
    const liked: LikedTrack = { videoId: track.videoId, title: track.title, addedBy: track.addedBy, likedAt: Date.now() };
    this.write(playerId, [liked, ...this.list(playerId)]);
  }

  unlike(playerId: string, videoId: string): void {
    this.write(
      playerId,
      this.list(playerId).filter((t) => t.videoId !== videoId),
    );
  }

  private write(playerId: string, tracks: LikedTrack[]): void {
    this.byPlayer[playerId] = tracks;
    mkdirSync(dirname(this.savePath), { recursive: true });
    writeFileSync(this.savePath, JSON.stringify(this.byPlayer, null, 2));
  }
}
