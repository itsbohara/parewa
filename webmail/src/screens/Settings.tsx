import { backend } from '#backend';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Page } from '../components/Page';
import { ShortcutTable } from '../components/Shortcuts';
import { Button, Choice, Switch } from '../components/ui';
import { mail, type Account, type Identity } from '../mail';
import { prefsStore, setPrefs } from '../state/prefs';
import { href, type SettingsSection } from '../state/router';
import { switchAccount } from '../state/session';
import { attempt } from '../state/threadActions';
import { showToast } from '../state/toasts';

const sections: { id: SettingsSection; label: string }[] = [
  { id: 'accounts', label: 'Accounts and domains' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'writing', label: 'Writing and sending' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'encryption', label: 'Encryption' },
  { id: 'shortcuts', label: 'Keyboard shortcuts' },
];

function Accounts({ accounts, current }: { accounts: Account[]; current: Account }) {
  return (
    <>
      <p className="hint">Your admin adds accounts and domains on the server.</p>
      {mail.readOnly && <p className="hint">This version only reads mail. Sending and changing mail are not connected yet.</p>}
      {accounts.map((account) => (
        <section key={account.id} className="account">
          <header>
            <div><h3>{account.name}</h3><p className="hint break">{account.email}</p></div>
            {account.id === current.id ? <span className="hint">Open now</span> : <Button aria-label={`Switch to ${account.name}`} onClick={() => switchAccount(account.id)}>Switch</Button>}
          </header>
          {account.domains.length > 0 && <h4>Domains</h4>}
          <ul>
            {account.domains.map((domain) => (
              <li key={domain.name} className="domain" data-status={domain.status}>
                <span className="break">{domain.name}</span><span className="hint">{domain.status === 'working' ? 'Working' : 'Needs attention'}</span>
                {domain.note && <p className="hint">{domain.note}</p>}
              </li>
            ))}
          </ul>
          {account.identities.length > 0 && <h4>Send as</h4>}
          <ul>{account.identities.map((identity) => <li key={identity.id} className="break">{identity.name} ({identity.email})</li>)}</ul>
        </section>
      ))}
    </>
  );
}

function SignatureForm({ account, identity }: { account: Account; identity: Identity }) {
  const id = `signature-${identity.id}`;
  return (
    <form
      className="field"
      onSubmit={(event) => {
        event.preventDefault();
        const signature = String(new FormData(event.currentTarget).get('signature'));
        void attempt('save the signature', () => mail.updateSignature(account.id, identity.id, signature)).then((done) => done && showToast({ message: `Signature saved for ${identity.email}` }));
      }}
    >
      <label htmlFor={id}>Signature for {identity.email}</label>
      <textarea id={id} name="signature" rows={3} defaultValue={identity.signature} />
      <div><Button type="submit">Save signature</Button></div>
    </form>
  );
}

function Section({ section, accounts, current }: { section: SettingsSection; accounts: Account[]; current: Account }): ReactNode {
  const prefs = prefsStore.use();
  switch (section) {
    case 'accounts':
      return <Accounts accounts={accounts} current={current} />;
    case 'appearance':
      return (
        <>
          <Choice legend="Theme" value={prefs.theme} onChange={(theme) => setPrefs({ theme })} options={[{ value: 'system', label: 'Match device' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          <Choice legend="Message list" value={prefs.density} onChange={(density) => setPrefs({ density })} options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
        </>
      );
    case 'writing':
      return (
        <>
          <Choice legend="Undo send" hint="The server holds the message for this long before it leaves." value={prefs.undoSeconds} onChange={(undoSeconds) => setPrefs({ undoSeconds })} options={[5, 10, 20, 30].map((value) => ({ value, label: `${value} s` }))} />
          {current.identities.map((identity) => <SignatureForm key={identity.id} account={current} identity={identity} />)}
        </>
      );
    case 'privacy':
      return (
        <>
          {mail.readOnly ? <p>Remote images and other remote content are never loaded. HTML formatting is not shown yet.</p> : <>
          <Switch label="Always load remote images" hint="Senders can use images to see when you open a message. Suspicious mail never loads them." checked={prefs.remoteImages === 'always'} onChange={(on) => setPrefs({ remoteImages: on ? 'always' : 'ask' })} />
          <h3>Senders whose images always load</h3>
          {prefs.trustedSenders.length === 0 ? <p className="hint">None yet. Choose “Always for this sender” in a message to add one.</p> : (
            <ul className="plain-rows">
              {prefs.trustedSenders.map((email) => <li key={email}><span className="break">{email}</span><Button aria-label={`Remove ${email}`} onClick={() => setPrefs({ trustedSenders: prefs.trustedSenders.filter((other) => other !== email) })}>Remove</Button></li>)}
            </ul>
          )}
          </>}
          <h3>Who can read your mail</h3>
          <p>The person who runs your server can read stored mail, and the outgoing relay handles every message you send.{!mail.readOnly && <> <a href={href({ name: 'settings', section: 'encryption' })}>Encryption</a> narrows this for new mail, within limits.</>}</p>
        </>
      );
    case 'encryption':
      return backend.parts && <backend.parts.EncryptionSettings account={current} />;
    case 'shortcuts':
      return (
        <>
          <Switch label="Single-key shortcuts" hint="Turn off if you use speech input or press keys by accident." checked={prefs.singleKeyShortcuts} onChange={(singleKeyShortcuts) => setPrefs({ singleKeyShortcuts })} />
          <ShortcutTable />
        </>
      );
  }
}

export function Settings({ accounts, account, section, onOpenMenu }: { accounts: Account[]; account: Account; section: SettingsSection | null; onOpenMenu: () => void }) {
  const available = sections.filter(({ id }) => !mail.readOnly || (id !== 'writing' && id !== 'encryption'));
  const shown = available.find(({ id }) => id === section)?.id ?? 'accounts';
  return (
    <Page title="Settings" onOpenMenu={onOpenMenu}>
      {/* On a phone the list and the section are separate screens. */}
      <div className="settings" data-section={section ?? undefined}>
        <nav aria-label="Settings">
          {available.map(({ id, label }) => (
            <a key={id} href={href({ name: 'settings', section: id })} aria-current={id === shown ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
        <section className="settings-section" aria-labelledby="settings-title">
          <a className="settings-back" href={href({ name: 'settings', section: null })}><ArrowLeft size={14} aria-hidden="true" />All settings</a>
          <h2 id="settings-title">{sections.find((item) => item.id === shown)?.label}</h2>
          <Section section={shown} accounts={accounts} current={account} />
        </section>
      </div>
    </Page>
  );
}
