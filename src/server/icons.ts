/**
 * Agent type logos: built-in shapes drawn in any color, and files people upload. Both are served
 * under /agent-icons/ and end up as an <image> on the agent's laptop.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { BUILTIN_ICONS, type BuiltinIcon } from '../shared/protocol.ts';

export const MAX_ICON_BYTES = 512 * 1024;
const COLOR = /^#[0-9a-f]{6}$/i;

const TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
};

/** Simple filled shapes on a 48-unit grid: they're shown about 18px wide on a pale laptop lid. */
const SHAPES: Record<BuiltinIcon, (c: string) => string> = {
  robot: (c) =>
    `<rect x="9" y="14" width="30" height="24" rx="7" fill="${c}"/><rect x="22.5" y="6" width="3" height="8" fill="${c}"/><circle cx="24" cy="6" r="3.5" fill="${c}"/><circle cx="18" cy="25" r="3.5" fill="#fff"/><circle cx="30" cy="25" r="3.5" fill="#fff"/><rect x="18" y="31" width="12" height="2.6" rx="1.3" fill="#fff"/>`,
  spark: (c) => `<path d="M24 4 L28.5 19.5 L44 24 L28.5 28.5 L24 44 L19.5 28.5 L4 24 L19.5 19.5 Z" fill="${c}"/>`,
  bolt: (c) => `<path d="M27 4 L10 27 H22 L19 44 L38 19 H26 Z" fill="${c}"/>`,
  terminal: (c) =>
    `<rect x="5" y="9" width="38" height="30" rx="6" fill="${c}"/><path d="M13 19 L20 24 L13 29" stroke="#fff" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><rect x="23" y="27.5" width="12" height="3.4" rx="1.7" fill="#fff"/>`,
  eye: (c) =>
    `<path d="M3 24 C11 11 37 11 45 24 C37 37 11 37 3 24 Z" fill="${c}"/><circle cx="24" cy="24" r="8" fill="#fff"/><circle cx="24" cy="24" r="4" fill="${c}"/>`,
  globe: (c) =>
    `<circle cx="24" cy="24" r="19" fill="${c}"/><g stroke="#fff" stroke-width="2.6" fill="none"><ellipse cx="24" cy="24" rx="8" ry="19"/><path d="M5 24 H43 M9 14 H39 M9 34 H39"/></g>`,
  cloud: (c) => `<path d="M14 38 A9 9 0 0 1 13 20 A12 12 0 0 1 36 17 A10.5 10.5 0 0 1 36 38 Z" fill="${c}"/>`,
  rocket: (c) =>
    `<path d="M24 3 C33 10 35 22 31 34 H17 C13 22 15 10 24 3 Z" fill="${c}"/><path d="M17 26 L9 36 L17 34 Z M31 26 L39 36 L31 34 Z" fill="${c}"/><circle cx="24" cy="18" r="4" fill="#fff"/><path d="M20 37 L24 46 L28 37 Z" fill="#ff9e6d"/>`,
  wrench: (c) =>
    `<path d="M33 4 A11 11 0 0 0 24 19 L6 37 A4.2 4.2 0 0 0 12 43 L30 25 A11 11 0 0 0 45 16 L38 20 L32 17 L29 11 L35 6 Z" fill="${c}"/>`,
  bug: (c) =>
    `<g stroke="${c}" stroke-width="3" stroke-linecap="round"><path d="M10 18 L16 22 M38 18 L32 22 M8 30 H15 M40 30 H33 M11 42 L17 36 M37 42 L31 36 M19 9 L22 14 M29 9 L26 14"/></g><ellipse cx="24" cy="28" rx="10" ry="14" fill="${c}"/><path d="M24 16 V42" stroke="#fff" stroke-width="2.4"/>`,
  flask: (c) =>
    `<path d="M18 5 H30 V9 H28 V19 L41 39 A4 4 0 0 1 37.5 45 H10.5 A4 4 0 0 1 7 39 L20 19 V9 H18 Z" fill="${c}"/><path d="M13 35 H35" stroke="#fff" stroke-width="2.6"/>`,
  ghost: (c) =>
    `<path d="M8 44 V22 A16 16 0 0 1 40 22 V44 L34.5 39.5 L29 44 L24 39.5 L19 44 L13.5 39.5 Z" fill="${c}"/><circle cx="18" cy="23" r="3.6" fill="#fff"/><circle cx="30" cy="23" r="3.6" fill="#fff"/>`,
};

export function builtinIconSvg(name: string, color: string): string | null {
  if (!(BUILTIN_ICONS as readonly string[]).includes(name) || !COLOR.test(color)) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${SHAPES[name as BuiltinIcon](color)}</svg>`;
}

/** Uploaded logos, kept in roomd's state folder rather than the repo. */
export class IconStore {
  constructor(private readonly dir: string) {}

  save(originalName: string, bytes: Buffer): string {
    const ext = extname(originalName).toLowerCase();
    if (!TYPES[ext]) throw new Error('Use an SVG, PNG, WebP, JPEG or GIF');
    if (bytes.length > MAX_ICON_BYTES) throw new Error('Keep logos under 512 KB');
    const stem = originalName
      .slice(0, -ext.length)
      .replace(/[^a-z0-9-]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    const file = `${randomBytes(4).toString('hex')}-${stem || 'logo'}${ext}`;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, file), bytes, { mode: 0o644 });
    return file;
  }

  /** Only plain file names this store wrote; nothing that could walk out of the folder. */
  read(file: string): { bytes: Buffer; type: string } | null {
    if (!/^[0-9a-f]{8}-[a-z0-9-]+\.[a-z]+$/i.test(file)) return null;
    const type = TYPES[extname(file).toLowerCase()];
    const path = join(this.dir, file);
    if (!type || !existsSync(path)) return null;
    return { bytes: readFileSync(path), type };
  }
}
