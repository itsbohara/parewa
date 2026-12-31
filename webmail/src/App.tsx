import { HardDrive, KeyRound, Lock, PenLine, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { Drawer, Sidebar } from './components/Sidebar';
import { ShortcutsDialog } from './components/Shortcuts';
import { StateSwitcher } from './components/StateSwitcher';
import { Toasts } from './components/Toasts';
import { ErrorState, Loading } from './components/ui';
import { UnlockDialog } from './components/Unlock';
import { mail, type Account } from './mail';
import { Aliases } from './screens/Aliases';
import { Composer } from './screens/Composer';
import { MailScreen } from './screens/MailScreen';
import { Senders } from './screens/Senders';
import { Settings } from './screens/Settings';
import { SignIn } from './screens/SignIn';
import { closeComposer, composerStore, newDraft, openComposer } from './state/composer';
import { useHotkeys } from './state/hotkeys';
import { useOnline, useResource } from './state/resource';
import { navigate, useRoute } from './state/router';
import { endSession, sessionStore, startSession } from './state/session';
import { runLatestUndo } from './state/toasts';

export function App() {
  const { signedIn } = sessionStore.use();
  return (
    <div className="app">
      <StateSwitcher />
      {signedIn ? <SignedIn /> : <SignIn onSignedIn={startSession} />}
      <Toasts />
    </div>
  );
}

function SignedIn() {
  const accounts = useResource('accounts', () => mail.getAccounts());
  if (accounts.status === 'loading') return <main className="boot"><Loading label="Opening your mail" rows={3} /></main>;
  if (accounts.status === 'error') return <main className="boot"><ErrorState what="your accounts" error={accounts.error} onRetry={accounts.reload} /></main>;
  return <Shell accounts={accounts.data} />;
}

function Banners({ account }: { account: Account }) {
  const online = useOnline();
  const [unlocking, setUnlocking] = useState(false);
  const quota = useResource(`quota/${account.id}`, () => mail.getQuota(account.id));
  const encryption = useResource(`encryption/${account.id}`, () => mail.getEncryption(account.id));
  return (
    <div className="banners">
      <div role="status">
        {!online && <p className="banner" data-tone="warning"><WifiOff size={16} aria-hidden="true" /><span>You’re offline. You can read mail you’ve already opened.</span></p>}
        {quota.data && quota.data.used / quota.data.hardLimit > 0.9 && (
          <p className="banner" data-tone="warning"><HardDrive size={16} aria-hidden="true" /><span>Storage is nearly full. When it runs out, new mail can’t be delivered. Delete large messages and empty the trash.</span></p>
        )}
      </div>
      {encryption.data?.status === 'locked' && (
        <div className="banner"><Lock size={16} aria-hidden="true" /><span>Your encrypted mail is locked.</span><button type="button" onClick={() => setUnlocking(true)}><KeyRound size={14} aria-hidden="true" />Unlock</button></div>
      )}
      {unlocking && <UnlockDialog accountId={account.id} onClose={() => setUnlocking(false)} />}
    </div>
  );
}

function Shell({ accounts }: { accounts: Account[] }) {
  const route = useRoute();
  const { accountId } = sessionStore.use();
  const composer = composerStore.use();
  const account = (accounts.find((candidate) => candidate.id === accountId) ?? accounts[0]) as Account;
  const mailboxes = useResource(`mailboxes/${account.id}`, () => mail.getMailboxes(account.id));
  const [menu, setMenu] = useState(false);
  const [help, setHelp] = useState(false);
  const write = () => openComposer(newDraft(account));

  useHotkeys({ c: write, z: runLatestUndo, '?': () => setHelp(true) });

  const signOut = () => {
    closeComposer();
    void mail.signOut();
    endSession();
    navigate({ name: 'mailbox', mailboxId: 'inbox', threadId: null });
  };
  const sidebar = { account, accounts, mailboxes: mailboxes.data ?? [], route, onSignOut: signOut };
  const openMenu = () => setMenu(true);
  const reading = (route.name === 'mailbox' || route.name === 'search') && route.threadId !== null;

  return (
    <div className="shell" data-reading={reading || undefined}>
      <Sidebar {...sidebar} />
      <main className="main">
        <Banners key={account.id} account={account} />
        {(route.name === 'mailbox' || route.name === 'search') && <MailScreen account={account} mailboxes={mailboxes.data ?? []} route={route} onOpenMenu={openMenu} />}
        {route.name === 'senders' && <Senders account={account} tab={route.tab} onOpenMenu={openMenu} />}
        {route.name === 'aliases' && <Aliases key={account.id} account={account} onOpenMenu={openMenu} />}
        {route.name === 'settings' && <Settings accounts={accounts} account={account} section={route.section} onOpenMenu={openMenu} />}
      </main>
      {!composer && <button type="button" className="fab" aria-label="New message" onClick={write}><PenLine size={22} aria-hidden="true" /></button>}
      {menu && <Drawer {...sidebar} onClose={() => setMenu(false)} />}
      {help && <ShortcutsDialog onClose={() => setHelp(false)} />}
      <Composer accounts={accounts} />
    </div>
  );
}
