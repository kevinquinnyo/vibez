type Rng = () => number;

function seededRng(seed: string): Rng {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  // mulberry32
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;

function weightedPick<T extends { weight: number }>(rng: Rng, items: readonly T[]): T {
  let roll = rng() * items.reduce((sum, item) => sum + item.weight, 0);
  for (const item of items) if ((roll -= item.weight) < 0) return item;
  return items[items.length - 1]!;
}

const INK = '#1d1916';
const SHIRTS = ['#e85d3a', '#2f3a6b', '#f2a93b', '#5f9fc4', '#8a3fd1', '#2b9d8f', '#ec4f72', '#13c49a', '#d6d2c4'];
const ACCENTS = ['#ffcf5c', '#ff6b8b', '#7ef9ff', '#a98bff', '#5ef2a0', '#ff9f43'];

// ---- species -------------------------------------------------------------------
// Every head is centered on x=60. Anchors tell accessories where the eyes and crown are.

export interface Anchors {
  eyeY: number;
  eyeDx: number;
  top: number;
  halfWidth: number;
}

interface Look {
  color: string;
  shade: string;
  shirt: string;
  accent: string;
  rng: Rng;
  /** Being carried by the scruff: species draw a frown instead of their usual mouth. */
  grumpy?: boolean;
}

interface Drawn {
  head: string;
  /** Behind the body, e.g. long hair. */
  back?: string;
  /** In front of the desk, e.g. tentacles. */
  overDesk?: string;
}

type Accessory = 'none' | 'glasses' | 'headphones' | 'partyHat' | 'crown' | 'beanie';

interface Species {
  name: string;
  weight: number;
  palette: readonly string[];
  anchors: Anchors;
  /** Antennae, spikes and ears get in the way of hats. */
  hats: boolean;
  body: 'shirt' | 'robot' | 'none';
  draw(look: Look): Drawn;
}

/** Mixes a hex color toward black (amount < 0) or white (amount > 0). */
function tint(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const target = amount < 0 ? 0 : 255;
  const mix = (c: number) => Math.round(c + (target - c) * Math.abs(amount));
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(mix);
  return `#${((1 << 24) | (r! << 16) | (g! << 8) | b!).toString(16).slice(1)}`;
}

const blush = (y: number, dx = 13) =>
  `<circle cx="${60 - dx}" cy="${y}" r="3.2" fill="#ff7b8a" opacity=".3"/><circle cx="${60 + dx}" cy="${y}" r="3.2" fill="#ff7b8a" opacity=".3"/>`;

const dotEyes = (y: number, dx: number, r = 2.4) =>
  `<circle class="eye" cx="${60 - dx}" cy="${y}" r="${r}" fill="${INK}"/><circle class="eye" cx="${60 + dx}" cy="${y}" r="${r}" fill="${INK}"/>`;

const googlyEyes = (y: number, dx: number, white: number, pupil: number) =>
  [60 - dx, 60 + dx]
    .map((x) => `<circle cx="${x}" cy="${y}" r="${white}" fill="#fff"/><circle class="eye" cx="${x + 0.6}" cy="${y + 0.6}" r="${pupil}" fill="${INK}"/>`)
    .join('');

const smile = (y: number, w = 5) =>
  `<path d="M${60 - w} ${y} Q60 ${y + 4} ${60 + w} ${y}" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round"/>`;

/** The same mouth upside down, for being carried around by the scruff. */
const frown = (y: number, w = 5) =>
  `<path d="M${60 - w} ${y + 2.5} Q60 ${y - 1.5} ${60 + w} ${y + 2.5}" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linecap="round"/>`;

/** A species' own mouth, or its frown while carried. */
const mouth = (look: Look, happy: string, grumpy: string) => (look.grumpy ? grumpy : happy);

const human: Species = {
  name: 'human',
  weight: 2,
  palette: ['#fbd9bd', '#efbf98', '#d9a077', '#b07650', '#83543a', '#5a3824'],
  anchors: { eyeY: 49, eyeDx: 8, top: 26, halfWidth: 22 },
  hats: true,
  body: 'shirt',
  draw(look) {
    const { color, rng } = look;
    const hair = pick(rng, ['#1d1916', '#4b2f1c', '#8b5a2b', '#dcb460', '#b8452c', '#e9e4da', '#6a55e0', '#2aa58b', '#e5609e']);
    const style = pick(rng, ['short', 'long', 'bun', 'curly', 'mohawk', 'bald'] as const);
    const cap = `<path d="M38 47 Q37 24 60 23 Q83 24 82 47 Q77 35 60 34 Q43 35 38 47Z" fill="${hair}"/>`;
    const front = {
      short: cap,
      long: cap,
      bun: `<circle cx="60" cy="20" r="8" fill="${hair}"/>${cap}`,
      curly: [[42, 36], [50, 28], [60, 25], [70, 28], [78, 36], [46, 31], [74, 31]]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="8" fill="${hair}"/>`)
        .join(''),
      mohawk: `<path d="M54 30 Q60 10 66 30Z" fill="${hair}"/>`,
      bald: '',
    }[style];
    return {
      back: style === 'long' ? `<path d="M36 46 Q34 80 44 84 L76 84 Q86 80 84 46Z" fill="${hair}"/>` : '',
      head: `<circle cx="60" cy="48" r="22" fill="${color}"/>${front}${dotEyes(49, 8)}${blush(56)}${mouth(look, smile(58), frown(58))}`,
    };
  },
};

const robot: Species = {
  name: 'robot',
  weight: 2,
  palette: ['#b9c2cf', '#9aa6b5', '#d8c9a8', '#8fb8c9', '#c7a3a3', '#a7c4a0'],
  anchors: { eyeY: 46, eyeDx: 8, top: 28, halfWidth: 23 },
  hats: false,
  body: 'robot',
  draw(look) {
    const { color, shade, accent, rng } = look;
    const eye = pick(rng, ['#7ef9ff', '#5ef2a0', '#ffcf5c', '#ff6b8b']);
    const square = rng() < 0.5;
    const eyes = [52, 68]
      .map((x) =>
        square
          ? `<rect class="eye" x="${x - 3}" y="43" width="6" height="6" rx="1" fill="${eye}"/>`
          : `<circle class="eye" cx="${x}" cy="46" r="3.2" fill="${eye}"/>`,
      )
      .join('');
    return {
      head: `
        <line x1="60" y1="29" x2="60" y2="16" stroke="${shade}" stroke-width="2.5"/>
        <circle class="antenna-light" cx="60" cy="14" r="4" fill="${accent}"/>
        <circle cx="36" cy="48" r="4" fill="${shade}"/><circle cx="84" cy="48" r="4" fill="${shade}"/>
        <rect x="38" y="28" width="44" height="40" rx="9" fill="${color}"/>
        <rect x="42" y="37" width="36" height="18" rx="6" fill="#16151c"/>
        ${eyes}
        ${mouth(
          look,
          `<g fill="${shade}"><rect x="50" y="59" width="3" height="5" rx="1"/><rect x="55" y="59" width="3" height="5" rx="1"/>
          <rect x="60" y="59" width="3" height="5" rx="1"/><rect x="65" y="59" width="3" height="5" rx="1"/></g>`,
          `<path d="M50 64 Q59 57.5 68 64" fill="none" stroke="${shade}" stroke-width="3" stroke-linecap="round"/>`,
        )}`,
    };
  },
};

const cat: Species = {
  name: 'cat',
  weight: 2,
  palette: ['#f2a65a', '#3b3540', '#e8e2d6', '#9b8f86', '#d9b48f', '#6d6875'],
  anchors: { eyeY: 47, eyeDx: 8, top: 26, halfWidth: 22 },
  hats: true,
  body: 'shirt',
  draw(look) {
    const { color, shade, rng } = look;
    const iris = pick(rng, ['#8ed16f', '#f2c84b', '#6fb7e0', '#d98f3d']);
    const stripes = rng() < 0.5;
    const ear = (tip: number, base: number) => `<path d="M${base} 38 L${tip} 17 L${60 + (base < 60 ? -4 : 4)} 29Z" fill="${color}"/>`;
    const eyes = [52, 68]
      .map((x) => `<circle cx="${x}" cy="47" r="3.6" fill="${iris}"/><ellipse class="eye" cx="${x}" cy="47" rx="1.1" ry="3.2" fill="${INK}"/>`)
      .join('');
    const whiskers = `<g stroke="${INK}" stroke-width=".9" opacity=".55">
      <path d="M49 55 L35 52"/><path d="M49 57 L36 59"/><path d="M71 55 L85 52"/><path d="M71 57 L84 59"/></g>`;
    return {
      head: `
        ${ear(43, 39)}${ear(77, 81)}
        <path d="M43 34 L44 24 L51 31Z" fill="#ff9fb2"/><path d="M77 34 L76 24 L69 31Z" fill="#ff9fb2"/>
        <circle cx="60" cy="48" r="22" fill="${color}"/>
        ${stripes ? `<path d="M54 27 L56 34 M60 26 L60 34 M66 27 L64 34" stroke="${shade}" stroke-width="2.4" stroke-linecap="round"/>` : ''}
        ${eyes}
        <path d="M57.5 53 L62.5 53 L60 56Z" fill="#ff8fa3"/>
        ${mouth(
          look,
          `<path d="M60 56 Q57.5 59.5 54.5 57.5 M60 56 Q62.5 59.5 65.5 57.5" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"/>`,
          `<path d="M60 56 V57.5 M54.5 61.5 Q60 56.5 65.5 61.5" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"/>`,
        )}
        ${whiskers}`,
    };
  },
};

const critter: Species = {
  name: 'bear or dog',
  weight: 2,
  palette: ['#8b5e3c', '#c69c6d', '#5b4636', '#e8d5b5', '#a0a0a0', '#d07b4f'],
  anchors: { eyeY: 46, eyeDx: 9, top: 26, halfWidth: 22 },
  hats: true,
  body: 'shirt',
  draw(look) {
    const { color, shade, rng } = look;
    const floppy = rng() < 0.5;
    const ears = floppy
      ? ''
      : `<circle cx="43" cy="30" r="8" fill="${color}"/><circle cx="77" cy="30" r="8" fill="${color}"/>
         <circle cx="43" cy="30" r="4" fill="${shade}"/><circle cx="77" cy="30" r="4" fill="${shade}"/>`;
    const floppyEars = floppy
      ? `<ellipse cx="39" cy="50" rx="7" ry="14" fill="${shade}" transform="rotate(18 39 50)"/>
         <ellipse cx="81" cy="50" rx="7" ry="14" fill="${shade}" transform="rotate(-18 81 50)"/>`
      : '';
    return {
      head: `
        ${ears}
        <circle cx="60" cy="48" r="22" fill="${color}"/>
        ${floppyEars}
        ${dotEyes(46, 9, 2.5)}
        <ellipse cx="60" cy="56" rx="10" ry="7.5" fill="${tint(color, 0.45)}"/>
        <ellipse cx="60" cy="53" rx="3.8" ry="2.6" fill="${INK}"/>
        ${mouth(
          look,
          `<path d="M60 55.5 V58 M60 58 Q57 61 55 59 M60 58 Q63 61 65 59" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"/>`,
          `<path d="M60 55.5 V57.5 M54.5 62 Q60 57.5 65.5 62" fill="none" stroke="${INK}" stroke-width="1.3" stroke-linecap="round"/>`,
        )}
        ${floppy && rng() < 0.6 && !look.grumpy ? `<path d="M58 60 Q60 66 62 60Z" fill="#ff7b8a"/>` : ''}`,
    };
  },
};

const frog: Species = {
  name: 'frog',
  weight: 1.5,
  palette: ['#6cc04a', '#4fa36b', '#9ccf4f', '#3e8e7e', '#c4d94e'],
  anchors: { eyeY: 37, eyeDx: 13, top: 28, halfWidth: 26 },
  hats: true,
  body: 'shirt',
  draw(look) {
    const { color } = look;
    return {
      head: `
        <circle cx="47" cy="37" r="10" fill="${color}"/><circle cx="73" cy="37" r="10" fill="${color}"/>
        <ellipse cx="60" cy="52" rx="27" ry="18" fill="${color}"/>
        ${googlyEyes(37, 13, 6.5, 3.2)}
        ${blush(56, 17)}
        ${mouth(
          look,
          `<path d="M43 55 Q60 67 77 55" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`,
          `<path d="M46 63 Q60 54 74 63" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`,
        )}`,
    };
  },
};

const dino: Species = {
  name: 'dinosaur',
  weight: 2,
  palette: ['#5cb85c', '#8e6cd8', '#f08a4b', '#2fb3a3', '#d9534f', '#e0c341'],
  anchors: { eyeY: 44, eyeDx: 10, top: 30, halfWidth: 25 },
  hats: false,
  body: 'shirt',
  draw(look) {
    const { color, shade, accent, rng } = look;
    const spikes = [[44, 32, 17], [60, 27, 12], [76, 32, 17]]
      .map(([x, y, tip]) => `<path d="M${x! - 7} ${y! + 4} L${x} ${tip} L${x! + 7} ${y! + 4}Z" fill="${accent}"/>`)
      .join('');
    const spots = rng() < 0.6 ? `<circle cx="47" cy="36" r="2.5" fill="${shade}"/><circle cx="72" cy="35" r="3" fill="${shade}"/><circle cx="64" cy="31" r="1.8" fill="${shade}"/>` : '';
    return {
      head: `
        ${spikes}
        <ellipse cx="60" cy="49" rx="25" ry="21" fill="${color}"/>
        ${spots}
        <ellipse cx="60" cy="59" rx="16" ry="8" fill="${tint(color, 0.35)}"/>
        ${googlyEyes(44, 10, 4.6, 2.4)}
        <circle cx="56" cy="54" r="1.2" fill="${INK}"/><circle cx="64" cy="54" r="1.2" fill="${INK}"/>
        ${mouth(
          look,
          `<path d="M48 60 Q60 68 72 60" fill="none" stroke="${INK}" stroke-width="1.7" stroke-linecap="round"/>
          <path d="M52 61.5 L54 65 L56 63Z M64 63 L66 65 L68 61.5Z" fill="#fff"/>`,
          `<path d="M49 65.5 Q60 58 71 65.5" fill="none" stroke="${INK}" stroke-width="1.7" stroke-linecap="round"/>
          <path d="M53 63.2 L54.5 66 L56 61.8Z" fill="#fff"/>`,
        )}`,
    };
  },
};

const alien: Species = {
  name: 'alien',
  weight: 1.5,
  palette: ['#9be564', '#b39ddb', '#64d8cb', '#f48fb1', '#a5d6a7'],
  anchors: { eyeY: 47, eyeDx: 10, top: 22, halfWidth: 24 },
  hats: false,
  body: 'shirt',
  draw(look) {
    const { color, accent } = look;
    const eye = (x: number, angle: number) =>
      `<g transform="rotate(${angle} ${x} 47)"><ellipse class="eye" cx="${x}" cy="47" rx="7.5" ry="4.6" fill="#14121a"/></g>
       <circle cx="${x + (angle > 0 ? -2 : 2)}" cy="45.5" r="1.4" fill="#fff" opacity=".85"/>`;
    return {
      head: `
        <path d="M50 26 L43 11 M70 26 L77 11" stroke="${tint(color, -0.25)}" stroke-width="2.2" stroke-linecap="round"/>
        <circle class="antenna-light" cx="43" cy="10" r="3.6" fill="${accent}"/>
        <circle class="antenna-light" cx="77" cy="10" r="3.6" fill="${accent}"/>
        <path d="M60 22 C85 22 89 44 80 57 C74 66 66 72 60 72 C54 72 46 66 40 57 C31 44 35 22 60 22Z" fill="${color}"/>
        ${eye(50, 25)}${eye(70, -25)}
        ${mouth(
          look,
          `<path d="M57 62 Q60 64 63 62" fill="none" stroke="${INK}" stroke-width="1.4" stroke-linecap="round"/>`,
          `<path d="M56.5 64 Q60 60.5 63.5 64" fill="none" stroke="${INK}" stroke-width="1.4" stroke-linecap="round"/>`,
        )}`,
    };
  },
};

const octopus: Species = {
  name: 'octopus',
  weight: 1.5,
  palette: ['#ff7f7f', '#c77dff', '#ff9e6d', '#4ecdc4', '#f78fb3'],
  anchors: { eyeY: 50, eyeDx: 10, top: 21, halfWidth: 27 },
  hats: true,
  body: 'none',
  draw(look) {
    const { color, shade } = look;
    const tentacle = (x: number, curl: number) =>
      `<path d="M${x} 99 q${curl * 6} 9 ${curl * 2} 17 q${-curl * 3} 5 ${curl * 3} 9" fill="none" stroke="${color}" stroke-width="7" stroke-linecap="round"/>
       <circle cx="${x + curl * 3}" cy="108" r="1.3" fill="${tint(color, 0.5)}"/>`;
    return {
      head: `
        <path d="M32 86 C29 40 43 21 60 21 C77 21 91 40 88 86Z" fill="${color}"/>
        <circle cx="45" cy="33" r="3" fill="${shade}" opacity=".5"/><circle cx="74" cy="30" r="2.2" fill="${shade}" opacity=".5"/>
        <circle cx="79" cy="40" r="1.6" fill="${shade}" opacity=".5"/>
        ${googlyEyes(50, 10, 5.5, 2.8)}
        ${blush(59, 15)}
        ${mouth(look, smile(61, 4), frown(61, 4))}`,
      overDesk: [tentacle(30, -1), tentacle(44, 1), tentacle(76, -1), tentacle(90, 1)].join(''),
    };
  },
};

const SPECIES: readonly Species[] = [human, robot, cat, critter, frog, dino, alien, octopus];

// ---- accessories -------------------------------------------------------------------

function accessory(kind: Accessory, { eyeY, eyeDx, top, halfWidth }: Anchors, accent: string): string {
  const left = 60 - halfWidth;
  const right = 60 + halfWidth;
  switch (kind) {
    case 'glasses':
      return `<g fill="none" stroke="${INK}" stroke-width="1.8">
        <circle cx="${60 - eyeDx}" cy="${eyeY}" r="5.5"/><circle cx="${60 + eyeDx}" cy="${eyeY}" r="5.5"/>
        <path d="M${60 - eyeDx + 5.5} ${eyeY} H${60 + eyeDx - 5.5}"/></g>`;
    case 'headphones':
      return `<path d="M${left - 1} ${eyeY + 2} Q${left - 1} ${top - 6} 60 ${top - 6} Q${right + 1} ${top - 6} ${right + 1} ${eyeY + 2}"
          fill="none" stroke="#24242c" stroke-width="4"/>
        <rect x="${left - 6}" y="${eyeY - 5}" width="9" height="14" rx="4" fill="${accent}"/>
        <rect x="${right - 3}" y="${eyeY - 5}" width="9" height="14" rx="4" fill="${accent}"/>`;
    case 'partyHat':
      return `<path d="M49 ${top + 4} L60 ${top - 20} L71 ${top + 4}Z" fill="${accent}"/>
        <path d="M52 ${top - 2} L68 ${top - 2} M55 ${top - 9} L65 ${top - 9}" stroke="#fff" stroke-width="2" opacity=".7"/>
        <circle cx="60" cy="${top - 21}" r="3.5" fill="#fff"/>`;
    case 'crown':
      return `<path d="M47 ${top + 3} L47 ${top - 9} L53.5 ${top - 3} L60 ${top - 12} L66.5 ${top - 3} L73 ${top - 9} L73 ${top + 3}Z" fill="#ffcf5c" stroke="#d89b1d" stroke-width="1"/>
        <circle cx="60" cy="${top - 2}" r="1.8" fill="${accent}"/>`;
    case 'beanie':
      return `<path d="M37 44 Q37 19 60 19 Q83 19 83 44Z" fill="${accent}"/>
        <rect x="35" y="40" width="50" height="7" rx="3" fill="${accent}" opacity=".8"/>
        <circle cx="60" cy="17" r="4" fill="${accent}"/>`;
    case 'none':
      return '';
  }
}

function accessoryFor(rng: Rng, species: Species): Accessory {
  const options: Accessory[] = ['none', 'none', 'glasses', 'headphones'];
  if (species.hats) options.push('partyHat', 'crown');
  if (species === human) options.push('beanie');
  return pick(rng, options);
}

// ---- assembly ----------------------------------------------------------------------

/** Seasonal dress-up supplied by a theme; applied on top of whatever the seed picked. */
export interface Costume {
  /** Replaces hat accessories on species that can wear one. */
  hat(anchors: Anchors): string;
  /** For species that can't wear a hat but have a neck. */
  neckwear: string;
  /** Drawn along the top edge of a desk or the DJ booth. */
  topping(x: number, y: number, width: number): string;
}

const HAT_ACCESSORIES: ReadonlySet<Accessory> = new Set(['partyHat', 'crown', 'beanie']);

interface Character {
  species: Species;
  look: Look;
  accessory: Accessory;
}

function characterFor(seed: string, forceHeadphones = false): Character {
  const rng = seededRng(seed);
  const species = weightedPick(rng, SPECIES);
  const color = pick(rng, species.palette);
  const look: Look = { color, shade: tint(color, -0.28), shirt: pick(rng, SHIRTS), accent: pick(rng, ACCENTS), rng };
  const chosen = accessoryFor(rng, species);
  return { species, look, accessory: forceHeadphones ? 'headphones' : chosen };
}

export function speciesName(seed: string): string {
  return characterFor(seed).species.name;
}

function body(species: Species, look: Look): string {
  switch (species.body) {
    case 'shirt':
      return `<rect x="55" y="62" width="10" height="16" rx="3" fill="${species === human ? look.color : look.shade}"/>
        <path d="M30 112 Q30 78 60 76 Q90 78 90 112Z" fill="${look.shirt}"/>`;
    case 'robot':
      return `<rect x="56" y="64" width="8" height="14" fill="${look.shade}"/>
        <rect x="32" y="76" width="56" height="36" rx="8" fill="${look.color}"/>
        <rect x="52" y="82" width="16" height="9" rx="2" fill="#16151c"/>
        <circle class="antenna-light" cx="56" cy="86.5" r="1.8" fill="${look.accent}"/>
        <circle cx="63" cy="86.5" r="1.8" fill="#5ef2a0"/>`;
    case 'none':
      return '';
  }
}

/** Hidden until the agent needs you; waves from the right shoulder, clear of the laptop. */
function raisedArm(species: Species, look: Look): string {
  const limb = (color: string, width: number) =>
    `<path d="M86 100 Q98 80 99 46" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`;
  switch (species.body) {
    case 'robot':
      return `${limb(look.shade, 6)}
        <circle cx="99" cy="46" r="4" fill="${look.color}"/>
        <path d="M95 44 L93 36 M103 44 L105 36" stroke="${look.shade}" stroke-width="3" stroke-linecap="round"/>`;
    case 'none':
      return `<path d="M84 102 Q100 84 96 58 Q93 44 103 40" fill="none" stroke="${look.color}" stroke-width="7" stroke-linecap="round"/>
        <circle cx="97" cy="66" r="1.4" fill="${look.shade}"/><circle cx="96" cy="56" r="1.2" fill="${look.shade}"/>`;
    case 'shirt':
      return `${limb(look.shirt, 9)}
        <circle cx="99" cy="42" r="6" fill="${look.color}"/>
        <path d="M95 38 L94 33 M99 36 L99 31 M103 38 L104 33" stroke="${look.color}" stroke-width="2.6" stroke-linecap="round"/>`;
  }
}

function figure({ species, look, accessory: kind }: Character, costume?: Costume, grumpy = false): Drawn {
  const drawn = species.draw({ ...look, grumpy });
  const hatted = Boolean(costume && species.hats);
  const worn = hatted && HAT_ACCESSORIES.has(kind) ? 'none' : kind;
  const hat = hatted ? costume!.hat(species.anchors) : '';
  const neckwear = costume && !species.hats && species.body !== 'none' ? costume.neckwear : '';
  return {
    back: drawn.back,
    head: `${body(species, look)}<g class="head">${drawn.head}${accessory(worn, species.anchors, look.accent)}${hat}</g>${neckwear}`,
    overDesk: drawn.overDesk,
  };
}

export function agentSvg(seed: string, costume?: Costume): string {
  const character = characterFor(seed);
  const { back = '', head, overDesk = '' } = figure(character, costume);
  return `<svg viewBox="0 0 120 130" xmlns="http://www.w3.org/2000/svg">
    ${back}${head}
    <ellipse class="screen-glow" cx="60" cy="56" rx="34" ry="26" fill="#9fd8ff"/>
    <path d="M36 78 L84 78 L80 104 L40 104Z" fill="#c9ccd6"/>
    <circle class="laptop-dot" cx="60" cy="90" r="4" fill="${character.look.accent}" opacity=".9"/>
    <image class="laptop-logo" x="51" y="81.5" width="18" height="18" href=""/>
    <g class="raised-arm">${raisedArm(character.species, character.look)}</g>
    <rect x="0" y="102" width="120" height="28" rx="3" fill="#8a5a3c"/>
    <rect x="0" y="102" width="120" height="5" rx="2" fill="#a8734f"/>
    ${costume?.topping(0, 102, 120) ?? ''}
    ${overDesk}
  </svg>`;
}

/** Legs exist only while carried: at a desk they're always hidden behind it. Each swings from its hip. */
function danglingLegs(species: Species, look: Look): string {
  const leg = (side: 'l' | 'r', hipX: number, hipY: number, inner: string) =>
    `<g class="leg leg-${side}" style="transform-origin:${hipX}px ${hipY}px">${inner}</g>`;
  switch (species.body) {
    case 'shirt': {
      const pants = tint(look.shirt, -0.45);
      const shoe = (x: number) => `<ellipse cx="${x}" cy="141" rx="8" ry="4.5" fill="#2a2433"/>`;
      return (
        leg('l', 50, 106, `<rect x="44" y="104" width="12" height="36" rx="6" fill="${pants}"/>${shoe(48)}`) +
        leg('r', 70, 106, `<rect x="64" y="104" width="12" height="36" rx="6" fill="${pants}"/>${shoe(72)}`)
      );
    }
    case 'robot': {
      const foot = (x: number) => `<rect x="${x - 8}" y="136" width="16" height="7" rx="2" fill="${look.color}"/>`;
      return (
        leg('l', 48, 108, `<rect x="45" y="106" width="6" height="32" fill="${look.shade}"/>${foot(48)}`) +
        leg('r', 72, 108, `<rect x="69" y="106" width="6" height="32" fill="${look.shade}"/>${foot(72)}`)
      );
    }
    case 'none':
      return [36, 50, 70, 84]
        .map((x, i) =>
          leg(
            i % 2 ? 'r' : 'l',
            x,
            84,
            `<path d="M${x} 82 q${i % 2 ? 5 : -5} 16 0 30 q-4 10 ${i % 2 ? -4 : 4} 18" fill="none" stroke="${look.color}" stroke-width="7" stroke-linecap="round"/>`,
          ),
        )
        .join('');
  }
}

/** Nobody likes being picked up by the scruff: slanted brows over the eyes, and an anger mark by the head. */
function grumpy({ eyeY, eyeDx, halfWidth }: Anchors): string {
  const brow = (side: -1 | 1) => {
    const eye = 60 + side * eyeDx;
    return `<path d="M${eye + side * 6} ${eyeY - 10} L${eye - side * 3} ${eyeY - 6}" stroke="#2a1f33" stroke-width="2.8" stroke-linecap="round"/>`;
  };
  const markX = 60 + halfWidth - 2;
  const markY = eyeY - 14;
  return `${brow(-1)}${brow(1)}
    <g class="anger-mark" style="transform-origin:${markX}px ${markY}px" fill="none" stroke="#ff4d5e" stroke-width="2.2" stroke-linecap="round">
      <path d="M${markX - 5} ${markY - 1.5} q4 0 4 -4 M${markX + 1.5} ${markY - 5} q0 4 4 4 M${markX + 5} ${markY + 1.5} q-4 0 -4 4 M${markX - 1.5} ${markY + 5} q0 -4 -4 -4"/>
    </g>`;
}

/** Picked up by the scruff: full figure with legs, for the drag that moves agents into the booth. */
export function carriedSvg(seed: string, costume?: Costume): string {
  const character = characterFor(seed);
  const { back = '', head } = figure(character, costume, true);
  return `<svg viewBox="0 0 120 150" xmlns="http://www.w3.org/2000/svg">
    <g class="scrunch">${back}${danglingLegs(character.species, character.look)}${head}${grumpy(character.species.anchors)}</g>
  </svg>`;
}

/** An agent promoted to the booth: same character as at its desk, behind a small deck of its own. */
/** `crew`: invited as a DJ, so they wear headphones like the main DJ; promoted agents keep their own look. */
export function coDjSvg(seed: string, costume?: Costume, crew = false): string {
  const character = characterFor(seed, crew);
  const { back = '', head } = figure(character, costume);
  const accent = character.look.accent;
  return `<svg viewBox="0 0 120 130" xmlns="http://www.w3.org/2000/svg">
    ${back}${head}
    <rect x="8" y="94" width="104" height="36" rx="6" fill="#23202c"/>
    <rect x="8" y="94" width="104" height="5" rx="2.5" fill="#3a3448"/>
    ${costume?.topping(8, 94, 104) ?? ''}
    <g class="record" style="transform-origin:60px 112px">
      <circle cx="60" cy="112" r="13" fill="#15151b"/>
      <circle cx="60" cy="112" r="8" fill="none" stroke="#2c2c36" stroke-width="1"/>
      <circle cx="60" cy="112" r="4" fill="${accent}"/>
    </g>
  </svg>`;
}

/** An off-duty DJ on the green room couch: head and shoulders, headphones on, no deck. */
export function loungeSvg(seed: string, costume?: Costume): string {
  const { back = '', head } = figure(characterFor(seed, true), costume);
  return `<svg viewBox="0 0 120 100" xmlns="http://www.w3.org/2000/svg">${back}${head}</svg>`;
}

export function djSvg(seed: string, costume?: Costume): string {
  const character = characterFor(seed, true);
  const { back = '', head } = figure(character, costume);
  const accent = character.look.accent;
  const deck = (cx: number) => `
    <g class="record" style="transform-origin:${cx}px 106px">
      <circle cx="${cx}" cy="106" r="17" fill="#15151b"/>
      <circle cx="${cx}" cy="106" r="11" fill="none" stroke="#2c2c36" stroke-width="1"/>
      <circle cx="${cx}" cy="106" r="5" fill="${accent}"/>
      <rect x="${cx - 0.75}" y="90" width="1.5" height="8" fill="#e9e4da" opacity=".7"/>
    </g>`;
  return `<svg viewBox="0 0 240 150" xmlns="http://www.w3.org/2000/svg">
    <g transform="translate(60 0)">${back}${head}</g>
    <rect x="10" y="94" width="220" height="56" rx="8" fill="#23202c"/>
    <rect x="10" y="94" width="220" height="6" rx="3" fill="#3a3448"/>
    ${costume?.topping(10, 94, 220) ?? ''}
    ${deck(52)}${deck(188)}
    <g class="eq">${[100, 110, 120, 130, 140]
      .map((x, i) => `<rect class="eq-bar" style="animation-delay:${i * -0.13}s" x="${x - 3}" y="104" width="6" height="30" rx="2" fill="${accent}"/>`)
      .join('')}</g>
  </svg>`;
}
