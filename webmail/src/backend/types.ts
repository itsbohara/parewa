import type { ComponentType } from 'react';
import type { UnlockDialog } from '../components/Unlock';
import type { Account } from '../mail';
import type { Aliases } from '../screens/Aliases';
import type { Composer } from '../screens/Composer';
import type { EncryptionSettings } from '../screens/EncryptionSettings';
import type { Senders } from '../screens/Senders';

/** What differs on screen between sample data and a real server. */
export interface Backend {
  SignInScreen: ComponentType<{ onSignedIn: (accounts: Account[]) => void }>;
  /**
   * Screens for what no real server is connected to yet. A real-server build has none of
   * them, and with them none of the prototype's wording or stand-ins.
   */
  parts: {
    Aliases: typeof Aliases;
    Senders: typeof Senders;
    Composer: typeof Composer;
    UnlockDialog: typeof UnlockDialog;
    EncryptionSettings: typeof EncryptionSettings;
    /** Said where something only pretends to happen. */
    notes: { linksClosed: string; downloaded: (name: string) => string };
  } | null;
  /** Development tools shown over the app. */
  Tools: ComponentType;
  /** Runs once before the first render. */
  boot(): Promise<void>;
}
