import type { Account, Id } from '../mail';
import { createStore } from './store';

export interface Session {
  signedIn: boolean;
  accountId: Id;
}

const KEY = 'parewa.session';

function load(): Session {
  const start: Session = { signedIn: false, accountId: 'family' };
  try {
    return { ...start, ...(JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Partial<Session>) };
  } catch {
    return start;
  }
}

/** Remembers only that the tab is signed in and which account is open. Never a password. */
export const sessionStore = createStore(load(), (session) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // Storage can be blocked. A reload then asks to sign in again.
  }
});

export function startSession(accounts: Account[]): void {
  const first = accounts[0];
  if (first) sessionStore.set({ signedIn: true, accountId: first.id });
}

export const switchAccount = (accountId: Id) => sessionStore.set((session) => ({ ...session, accountId }));
export const endSession = () => sessionStore.set((session) => ({ ...session, signedIn: false }));
