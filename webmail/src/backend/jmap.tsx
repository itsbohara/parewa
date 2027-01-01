import { auth, jmap } from '../mail/jmap/active';
import { claimTab } from '../mail/jmap/tab';
import { RedirectSignIn } from '../screens/RedirectSignIn';
import { toMailError } from '../state/resource';
import { endSession, sessionStore } from '../state/session';
import { signInNotice } from '../state/signInNotice';
import type { Backend } from './types';

export const backend: Backend = {
  SignInScreen: RedirectSignIn,
  Tools: () => null,
  parts: null,
  async boot() {
    jmap.onEnded(() => {
      signInNotice.set('Your session has ended. Sign in again.');
      endSession();
    });
    const query = window.location.search;
    // The one-time code leaves the address bar and history before anything else happens.
    if (query) window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
    // A duplicated tab starts with a copy of this one's token. Using both ends the session in both.
    await claimTab(() => {
      if (auth.signedIn()) signInNotice.set('This tab is a copy of another, so it signs in separately.');
      auth.drop();
    });
    try {
      await auth.finish(query);
    } catch (error) {
      signInNotice.set(toMailError(error).message);
    }
    sessionStore.set((session) => ({ ...session, signedIn: auth.signedIn() }));
  },
};
