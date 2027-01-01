import { useMemo, useSyncExternalStore } from 'react';

/** Hash routes, so the build works from any static path and Back works on phones. */
export type SettingsSection = 'accounts' | 'appearance' | 'writing' | 'privacy' | 'encryption' | 'shortcuts';

export type Route =
  | { name: 'mailbox'; mailboxId: string; threadId: string | null }
  | { name: 'search'; query: string; threadId: string | null }
  | { name: 'senders'; tab: 'active' | 'blocked' }
  | { name: 'aliases' }
  | { name: 'settings'; section: SettingsSection | null };

const sections: readonly string[] = ['accounts', 'appearance', 'writing', 'privacy', 'encryption', 'shortcuts'];

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

export function parseRoute(hash: string): Route {
  const [name, first, second] = hash.replace(/^#?\/?/, '').split('/').map(decode);
  switch (name) {
    case 'mail':
      return { name: 'mailbox', mailboxId: first || 'inbox', threadId: second || null };
    case 'search':
      return { name: 'search', query: first ?? '', threadId: second || null };
    case 'senders':
      return { name: 'senders', tab: first === 'blocked' ? 'blocked' : 'active' };
    case 'aliases':
      return { name: 'aliases' };
    case 'settings':
      return { name: 'settings', section: sections.includes(first ?? '') ? (first as SettingsSection) : null };
    default:
      return { name: 'mailbox', mailboxId: 'inbox', threadId: null };
  }
}

export function href(route: Route): string {
  const join = (...parts: (string | null)[]) => `#/${parts.filter((part) => part !== null).map((part) => encodeURIComponent(part)).join('/')}`;
  switch (route.name) {
    case 'mailbox':
      return join('mail', route.mailboxId, route.threadId);
    case 'search':
      return join('search', route.query, route.threadId);
    case 'senders':
      return join('senders', route.tab === 'blocked' ? 'blocked' : null);
    case 'aliases':
      return join('aliases');
    case 'settings':
      return join('settings', route.section);
  }
}

export function navigate(route: Route, options?: { replace?: boolean }): void {
  const target = href(route);
  if (options?.replace) window.location.replace(target);
  else window.location.hash = target;
}

const subscribe = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
};

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  return useMemo(() => parseRoute(hash), [hash]);
}
