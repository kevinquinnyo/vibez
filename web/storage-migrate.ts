/**
 * Settings saved under the project's older names (turntable.*, vibewith.*) move to vibez.*, once.
 * Imported first in main.ts, before anything reads them.
 */
for (const key of Object.keys(localStorage)) {
  const old = /^(?:turntable|vibewith)\./.exec(key);
  if (!old) continue;
  const renamed = `vibez.${key.slice(old[0].length)}`;
  if (localStorage.getItem(renamed) === null) localStorage.setItem(renamed, localStorage.getItem(key)!);
  localStorage.removeItem(key);
}
export {};
