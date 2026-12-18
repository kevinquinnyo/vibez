import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const KEEP_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Files dropped onto a terminal overlay. A browser never learns a dropped file's real path,
 * so the bytes come here and the agent gets this copy's path instead.
 */
export class Uploads {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.pruneOld();
  }

  async save(originalName: string, bytes: Buffer): Promise<string> {
    const extension = extname(originalName).replace(/[^.a-zA-Z0-9]/g, '').slice(0, 10);
    const stem = originalName
      .slice(0, originalName.length - extname(originalName).length)
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^[-.]+|-+$/g, '')
      .slice(0, 60);
    const path = join(this.dir, `${randomBytes(3).toString('hex')}-${stem || 'file'}${extension}`);
    await writeFile(path, bytes, { mode: 0o600 });
    return path;
  }

  private pruneOld(): void {
    const cutoff = Date.now() - KEEP_FOR_MS;
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name);
      if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true });
    }
  }
}
