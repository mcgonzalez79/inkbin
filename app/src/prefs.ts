// Choices kept on this device. The complete backup carries them (fullbackup.ts).

/** Just what I have series showing their whole run. Hidden by default. */
const WHOLE_KEY = 'inkbin-whole-run';

function read(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(WHOLE_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

export const wholeRuns = new Set<string>(read());

export function setWholeRuns(keys: string[], on: boolean) {
  for (const key of keys) {
    if (on) wholeRuns.add(key);
    else wholeRuns.delete(key);
  }
  try {
    localStorage.setItem(WHOLE_KEY, JSON.stringify([...wholeRuns]));
  } catch {
    // Private browsing: it lasts until the page reloads.
  }
}
