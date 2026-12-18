import type { Anchors, Costume } from '../avatar.ts';
import type { Theme } from './index.ts';
import './christmas.css';

const SNOWFLAKES = 70;
const SNOW = '#f4f8ff';

function santaHat({ top }: Anchors): string {
  const base = top + 6;
  const left = 44;
  const right = 76;
  return `
    <path d="M${left} ${base} C${left + 2} ${top - 20} ${right + 4} ${top - 22} ${right + 12} ${top + 4} L${right} ${base}Z" fill="#d7263d"/>
    <path d="M${left + 6} ${base - 2} C${left + 9} ${top - 12} ${right - 2} ${top - 15} ${right + 8} ${top}" fill="none" stroke="#a51d30" stroke-width="2" opacity=".5"/>
    <circle cx="${right + 12}" cy="${top + 6}" r="4.5" fill="${SNOW}"/>
    <rect x="${left - 3}" y="${base - 4}" width="${right - left + 6}" height="8" rx="4" fill="${SNOW}"/>`;
}

const SCARF = `
  <path d="M41 69 Q60 79 79 69 L79 76 Q60 86 41 76Z" fill="#d7263d"/>
  <path d="M48 72.5 L48 79.5 M56 75 L56 82 M64 75 L64 82 M72 72.5 L72 79.5" stroke="${SNOW}" stroke-width="2.4"/>
  <path d="M66 77 L73 77 L71 92 L64 91Z" fill="#d7263d"/>
  <path d="M65 85 L72 85.5" stroke="${SNOW}" stroke-width="2.4"/>`;

/** Lumpy snow along a surface, made of overlapping drifts. */
function snowTopping(x: number, y: number, width: number): string {
  const drifts: string[] = [];
  for (let at = x + 4, i = 0; at < x + width - 4; at += 9, i++) {
    drifts.push(`<ellipse cx="${at}" cy="${y + 1}" rx="${7 + (i % 3)}" ry="${2.6 + (i % 2)}"/>`);
  }
  return `<g fill="${SNOW}"><rect x="${x + 1}" y="${y}" width="${width - 2}" height="3" rx="1.5"/>${drifts.join('')}</g>`;
}

const costume: Costume = { hat: santaHat, neckwear: SCARF, topping: snowTopping };

function starPoints(cx: number, cy: number, outer: number, inner: number): string {
  return Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 === 0 ? outer : inner;
    const angle = (Math.PI / 5) * i - Math.PI / 2;
    return `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`;
  }).join(' ');
}

function treeSvg(): string {
  const ornaments: Array<[number, number, string]> = [
    [58, 58, '#ffcf5c'], [84, 66, '#d7263d'], [70, 76, '#5fa8ff'],
    [44, 100, '#d7263d'], [96, 104, '#ffcf5c'], [70, 96, '#e5609e'], [56, 114, '#5fa8ff'],
    [30, 148, '#ffcf5c'], [110, 150, '#d7263d'], [50, 140, '#5fa8ff'], [88, 138, '#e5609e'], [70, 156, '#ffcf5c'],
  ];
  const presents: Array<[number, number, number, string, string]> = [
    [14, 172, 26, '#d7263d', '#ffcf5c'], [44, 178, 20, '#5fa8ff', SNOW], [96, 174, 24, '#2b9d8f', '#d7263d'],
  ];
  return `<svg viewBox="0 0 140 200" xmlns="http://www.w3.org/2000/svg">
    <rect x="62" y="166" width="16" height="22" fill="#6b4226"/>
    <path d="M70 22 L112 76 L94 76 L124 120 L102 120 L134 168 L6 168 L38 120 L16 120 L46 76 L28 76Z" fill="#1f7a4c"/>
    <path d="M70 22 L112 76 L94 76 L124 120 L102 120 L134 168 L70 168Z" fill="#17603b"/>
    <g fill="none" stroke="#ffcf5c" stroke-width="1.6" stroke-dasharray="2 3" opacity=".8">
      <path d="M48 72 Q72 84 96 70"/><path d="M32 116 Q70 132 110 114"/><path d="M20 162 Q70 178 122 160"/>
    </g>
    ${ornaments.map(([x, y, c], i) => `<circle class="ornament" style="animation-delay:${(i * -0.37).toFixed(2)}s" cx="${x}" cy="${y}" r="4.2" fill="${c}"/>`).join('')}
    <polygon class="tree-star" points="${starPoints(70, 18, 12, 5)}" fill="#ffcf5c"/>
    ${presents
      .map(
        ([x, y, w, box, ribbon]) => `<rect x="${x}" y="${y}" width="${w}" height="${200 - y - 2}" rx="2" fill="${box}"/>
        <rect x="${x + w / 2 - 2}" y="${y}" width="4" height="${200 - y - 2}" fill="${ribbon}"/>
        <path d="M${x + w / 2} ${y} q-7 -7 -8 0 q4 2 8 0 q7 -7 8 0 q-4 2 -8 0" fill="${ribbon}"/>`,
      )
      .join('')}
  </svg>`;
}

function snowfall(): HTMLElement {
  const snow = document.createElement('div');
  snow.className = 'snow';
  for (let i = 0; i < SNOWFLAKES; i++) {
    const flake = document.createElement('span');
    const size = 2 + Math.random() * 4;
    const duration = 9 + Math.random() * 12;
    flake.style.cssText = [
      `left:${Math.random() * 100}%`,
      `width:${size}px`,
      `height:${size}px`,
      `opacity:${0.45 + Math.random() * 0.5}`,
      `animation-duration:${duration}s`,
      `animation-delay:${-Math.random() * duration}s`,
      `--drift:${(Math.random() * 60 - 30).toFixed(0)}px`,
    ].join(';');
    snow.append(flake);
  }
  return snow;
}

export const christmas: Theme = {
  id: 'christmas',
  label: 'christmas',
  inSeason: (date) => date.getMonth() === 11 && date.getDate() <= 26,
  costume,
  decorate(layer) {
    const tree = document.createElement('div');
    tree.className = 'xmas-tree';
    tree.innerHTML = treeSvg();
    layer.append(tree);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) layer.append(snowfall());
  },
};
