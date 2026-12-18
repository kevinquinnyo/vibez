import type { Costume } from '../avatar.ts';
import { christmas } from './christmas.ts';

export interface Theme {
  id: string;
  label: string;
  /** Picked automatically while this returns true, unless the listener chose otherwise. */
  inSeason(date: Date): boolean;
  costume: Costume;
  /** Fills the room's decoration layer; the layer is emptied when the theme changes. */
  decorate(layer: HTMLElement): void;
}

export const THEMES: readonly Theme[] = [christmas];

const CHOICE_KEY = 'vibez.theme';
const AUTO = 'auto';
const OFF = 'off';

const decorLayer = document.querySelector<HTMLDivElement>('#decor')!;
const picker = document.querySelector<HTMLSelectElement>('#theme-picker')!;

let active: Theme | null = null;

function resolve(choice: string, now: Date): Theme | null {
  if (choice === OFF) return null;
  if (choice === AUTO) return THEMES.find((t) => t.inSeason(now)) ?? null;
  return THEMES.find((t) => t.id === choice) ?? null;
}

export function activeTheme(): Theme | null {
  return active;
}

function apply(): void {
  active = resolve(localStorage.getItem(CHOICE_KEY) ?? AUTO, new Date());
  for (const theme of THEMES) document.body.classList.toggle(`theme-${theme.id}`, theme === active);
  decorLayer.replaceChildren();
  active?.decorate(decorLayer);
}

/** Calls onChange after a new theme is in place so avatars can be redrawn in costume. */
export function initThemes(onChange: () => void): void {
  const seasonal = resolve(AUTO, new Date());
  picker.replaceChildren(
    new Option(seasonal ? `auto (${seasonal.label})` : 'auto (by date)', AUTO),
    new Option('off', OFF),
    ...THEMES.map((t) => new Option(t.label, t.id)),
  );
  picker.value = localStorage.getItem(CHOICE_KEY) ?? AUTO;
  picker.addEventListener('change', () => {
    localStorage.setItem(CHOICE_KEY, picker.value);
    apply();
    onChange();
  });
  apply();
}
