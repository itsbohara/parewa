import { useCallback, useSyncExternalStore } from 'react';
import { prefsStore } from './prefs';

export const PHONE = '(max-width: 699px)';
/** Below this width the list and the open conversation take turns. */
export const SPLIT = '(min-width: 1100px)';

export function useMedia(query: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** True when the page is dark, whether chosen here or by the device. */
export function useDark(): boolean {
  const { theme } = prefsStore.use();
  const device = useMedia('(prefers-color-scheme: dark)');
  return theme === 'dark' || (theme === 'system' && device);
}
