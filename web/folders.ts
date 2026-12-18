import { FOLDER_COMPLETION_PATH } from '../src/shared/protocol.ts';

let input: HTMLInputElement;
let suggestions: HTMLDataListElement;
let recentChips: HTMLElement;
let lastQuery: string | null = null;

export function initFolderPicker(form: HTMLFormElement, invite: () => void): void {
  input = form.elements.namedItem('cwd') as HTMLInputElement;
  suggestions = form.querySelector<HTMLDataListElement>('#folder-suggestions')!;
  recentChips = form.querySelector<HTMLElement>('.recent-folders')!;

  input.addEventListener('input', () => void refreshSuggestions());
  input.addEventListener('focus', () => void refreshSuggestions());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.shiftKey && completeInPlace()) e.preventDefault();
  });

  recentChips.addEventListener('click', (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-folder]');
    if (!chip) return;
    input.value = chip.dataset.folder!;
    if (e.detail >= 2) invite();
  });
}

export function setRecentFolders(folders: string[]): void {
  recentChips.replaceChildren(
    ...folders.map((folder) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.dataset.folder = folder;
      chip.textContent = folder.replace(/\/$/, '').split('/').pop() || folder;
      chip.title = `${folder}\ndouble-click to invite here`;
      return chip;
    }),
  );
  recentChips.hidden = folders.length === 0;
  if (!input.value && folders[0]) input.value = folders[0];
}

async function refreshSuggestions(): Promise<void> {
  const query = input.value;
  if (query === lastQuery) return;
  lastQuery = query;
  const res = await fetch(`${FOLDER_COMPLETION_PATH}?q=${encodeURIComponent(query)}`).catch(() => null);
  if (!res?.ok || input.value !== query) return;
  const dirs: string[] = await res.json();
  suggestions.replaceChildren(...dirs.map((dir) => new Option(dir)));
}

/** Shell-style Tab: extend to the longest shared prefix of the matching folders. */
function completeInPlace(): boolean {
  const typed = input.value;
  const matches = [...suggestions.options].map((o) => o.value).filter((dir) => dir.startsWith(typed));
  if (matches.length === 0) return false;
  const shared = matches.reduce((common, dir) => {
    let i = 0;
    while (i < common.length && common[i] === dir[i]) i++;
    return common.slice(0, i);
  });
  if (shared.length <= typed.length) return false;
  input.value = shared;
  void refreshSuggestions();
  return true;
}
