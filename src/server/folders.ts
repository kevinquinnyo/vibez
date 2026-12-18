import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expandHome } from './config.ts';

const MAX_RECENT = 12;
const MAX_SUGGESTIONS = 40;

export function abbreviateHome(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Most recently used first; folders that have since disappeared are dropped on load. */
export class RecentFolders {
  private folders: string[];

  constructor(private readonly savePath: string) {
    const saved: string[] = existsSync(savePath) ? JSON.parse(readFileSync(savePath, 'utf8')) : [];
    this.folders = saved.filter((dir) => existsSync(dir));
  }

  list(): string[] {
    return this.folders;
  }

  use(dir: string): void {
    this.save([dir, ...this.folders.filter((d) => d !== dir)].slice(0, MAX_RECENT));
  }

  /** For folders discovered rather than chosen, e.g. agents already running at startup. */
  remember(dir: string): void {
    if (!this.folders.includes(dir) && this.folders.length < MAX_RECENT) this.save([...this.folders, dir]);
  }

  private save(folders: string[]): void {
    this.folders = folders;
    mkdirSync(dirname(this.savePath), { recursive: true });
    writeFileSync(this.savePath, JSON.stringify(folders, null, 2));
  }
}

/** Directories completing a partially typed path, shell-style: "~/co" → "~/code/", ... */
export async function completeFolder(partial: string): Promise<string[]> {
  const typed = partial.trim() || '~/';
  const expanded = expandHome(typed);
  const parent = typed.endsWith('/') ? expanded : dirname(expanded);
  const prefix = typed.endsWith('/') ? '' : basename(expanded).toLowerCase();
  // echo the typed style so the browser's datalist, which filters by prefix, keeps them
  const display = (path: string) => (typed.startsWith('~') ? abbreviateHome(path) : path);

  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() || e.isSymbolicLink())
    .filter((e) => e.name.toLowerCase().startsWith(prefix))
    .filter((e) => prefix.startsWith('.') || !e.name.startsWith('.'))
    .map((e) => `${display(join(parent, e.name))}/`)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_SUGGESTIONS);
}
