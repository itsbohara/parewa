import { createStore } from './store';

export interface Prefs {
  theme: 'system' | 'light' | 'dark';
  density: 'comfortable' | 'compact';
  undoSeconds: number;
  /** Load remote images without asking, except in suspicious mail. */
  remoteImages: 'ask' | 'always';
  trustedSenders: string[];
  singleKeyShortcuts: boolean;
}

const defaults: Prefs = {
  theme: 'system',
  density: 'comfortable',
  undoSeconds: 10,
  remoteImages: 'ask',
  trustedSenders: [],
  singleKeyShortcuts: true,
};

const KEY = 'parewa.prefs';

function load(): Prefs {
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) };
  } catch {
    return defaults;
  }
}

function applyTheme(prefs: Prefs): void {
  if (prefs.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = prefs.theme;
}

export const prefsStore = createStore(load(), (prefs) => {
  applyTheme(prefs);
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be blocked. The choice then lasts until the tab closes.
  }
});
applyTheme(prefsStore.get());

export const setPrefs = (patch: Partial<Prefs>) => prefsStore.set((current) => ({ ...current, ...patch }));
