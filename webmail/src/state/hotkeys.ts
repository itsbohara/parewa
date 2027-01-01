import { useEffect, useEffectEvent } from 'react';
import { prefsStore } from './prefs';

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select');

/** Single-key shortcuts. Silent while typing, in a dialog or menu, or when turned off in Settings. */
export function useHotkeys(keys: Record<string, () => void>): void {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || typing(event.target)) return;
    if (!prefsStore.get().singleKeyShortcuts && event.key !== 'Escape') return;
    if (document.querySelector('dialog[open], .menu-list')) return;
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    run();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
