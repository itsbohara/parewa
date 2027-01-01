import { createStore } from './store';

export interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
  /** Shows a countdown to this time, used while a message is held. */
  until?: number;
  /** Stays until whoever showed it takes it away. */
  sticky?: boolean;
}

export const toastStore = createStore<Toast[]>([]);
let lastId = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function dismissToast(id: number): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  toastStore.set((toasts) => toasts.filter((toast) => toast.id !== id));
}

/** Errors stay until dismissed; everything else leaves by itself. */
export function showToast(toast: Omit<Toast, 'id' | 'tone'> & { tone?: Toast['tone'] }): number {
  const id = ++lastId;
  // A message still being sent is never pushed out by newer notes.
  toastStore.set((toasts) => [...toasts.filter((each, at) => each.sticky || at >= toasts.length - 2), { tone: 'info', ...toast, id }]);
  if (toast.tone !== 'error' && !toast.sticky) {
    const duration = toast.until ? Math.max(0, toast.until - Date.now()) : toast.action ? 8000 : 4000;
    timers.set(id, setTimeout(() => dismissToast(id), duration));
  }
  return id;
}

/** Runs the newest undo, for the Z shortcut. */
export function runLatestUndo(): void {
  const toast = toastStore.get().findLast((candidate) => candidate.action?.label === 'Undo');
  if (!toast) return;
  dismissToast(toast.id);
  toast.action?.run();
}
