import { createStore } from './store';

export interface Prefs {
  theme: 'system' | 'light' | 'dark';
  density: 'comfortable' | 'compact';
  undoSeconds: number;
  /** Load remote images without asking, except in suspicious mail. */
  remoteImages: 'ask' | 'always';
  trustedSenders: string[];
  singleKeyShortcuts: boolean;
  /** Pane widths in pixels. Null is the default width. */
  sidebarWidth: number | null;
  listWidth: number | null;
}

const defaults: Prefs = {
  theme: 'system',
  density: 'comfortable',
  undoSeconds: 10,
  remoteImages: 'ask',
  trustedSenders: [],
  singleKeyShortcuts: true,
  sidebarWidth: null,
  listWidth: null,
};

const KEY = 'parewa.prefs';

const width = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function loadPrefs(): Prefs {
  try {
    const prefs = { ...defaults, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) };
    return { ...prefs, sidebarWidth: width(prefs.sidebarWidth), listWidth: width(prefs.listWidth) };
  } catch {
    return defaults;
  }
}

function applyTheme(prefs: Prefs): void {
  if (prefs.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = prefs.theme;
}

export const prefsStore = createStore(loadPrefs(), (prefs) => {
  applyTheme(prefs);
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be blocked. The choice then lasts until the tab closes.
  }
});
applyTheme(prefsStore.get());

export const setPrefs = (patch: Partial<Prefs>) => prefsStore.set((current) => ({ ...current, ...patch }));
