import { StateSwitcher } from '../components/StateSwitcher';
import { UnlockDialog } from '../components/Unlock';
import { mockControls } from '../mail/mock/active';
import { parseScenario } from '../mail/mock/scenario';
import { Aliases } from '../screens/Aliases';
import { Composer } from '../screens/Composer';
import { EncryptionSettings } from '../screens/EncryptionSettings';
import { Senders } from '../screens/Senders';
import { SignIn } from '../screens/SignIn';
import { sessionStore } from '../state/session';
import type { Backend } from './types';

export const backend: Backend = {
  SignInScreen: SignIn,
  Tools: StateSwitcher,
  parts: {
    Aliases, Senders, Composer, UnlockDialog, EncryptionSettings,
    notes: { linksClosed: 'in this prototype', downloaded: (name) => `Mock download of ${name} finished. No file was saved.` },
  },
  // `?state=offline` opens signed in with that condition on. See the README.
  async boot() {
    const state = new URLSearchParams(window.location.search).get('state');
    if (!state) return;
    const scenario = parseScenario(state);
    mockControls.reset(scenario);
    if (!scenario.wrongPassword) sessionStore.set((session) => ({ ...session, signedIn: true }));
  },
};
