import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { mail, MailError } from '../mail';

export type Resource<T> =
  | { status: 'loading'; data: null; error: null; reload: () => void }
  | { status: 'ready'; data: T; error: null; reload: () => void }
  | { status: 'error'; data: null; error: MailError; reload: () => void };

type Settled<T> = { key: string; data: T; error: null } | { key: string; data: null; error: MailError };

export const useMailVersion = () => useSyncExternalStore(mail.subscribe, mail.getVersion);
export const useMailEpoch = () => useSyncExternalStore(mail.subscribe, mail.getEpoch);
export const useOnline = () => useSyncExternalStore(mail.subscribe, mail.isOnline);

export const toMailError = (error: unknown): MailError =>
  error instanceof MailError ? error : new MailError('server', 'Something went wrong. Try again.');

/**
 * Loads data for `key` and loads it again after any mail change, keeping the old data on
 * screen meanwhile. `refresh` triggers the same quiet reload without a new loading state.
 */
export function useResource<T>(key: string, load: () => Promise<T>, refresh: unknown = null): Resource<T> {
  const version = useMailVersion();
  const epoch = useMailEpoch();
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const fullKey = `${epoch}|${attempt}|${key}`;
  const run = useEffectEvent(load);

  useEffect(() => {
    let current = true;
    run().then(
      (data) => current && setSettled({ key: fullKey, data, error: null }),
      (error: unknown) => {
        if (!current) return;
        // A failed quiet reload must not take away what is already shown.
        setSettled((previous) =>
          previous?.key === fullKey && previous.error === null ? previous : { key: fullKey, data: null, error: toMailError(error) },
        );
      },
    );
    return () => {
      current = false;
    };
  }, [fullKey, version, refresh]);

  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  if (settled?.key !== fullKey) return { status: 'loading', data: null, error: null, reload };
  if (settled.error) return { status: 'error', data: null, error: settled.error, reload };
  return { status: 'ready', data: settled.data, error: null, reload };
}
