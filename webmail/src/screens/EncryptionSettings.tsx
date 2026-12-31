import { Copy, Download, KeyRound, Lock, LockOpen, ShieldQuestion, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MockCryptoNote, UnlockDialog } from '../components/Unlock';
import { Button, ConfirmDialog, Dialog, ErrorState, Loading, Notice } from '../components/ui';
import { mail, type Account } from '../mail';
import { toMailError, useResource } from '../state/resource';
import { attempt } from '../state/threadActions';
import { showToast } from '../state/toasts';

const Limits = () => (
  <div className="limits">
    <section>
      <h3>What it protects</h3>
      <ul>
        <li>The text and attachments of new mail, once it is stored on the server.</li>
        <li>A stolen copy of the server’s disk or backups shows scrambled text for those messages.</li>
      </ul>
    </section>
    <section>
      <h3>What it does not protect</h3>
      <ul>
        <li>Sender, recipients, subject and date stay readable.</li>
        <li>Mail passes through your server before it is encrypted, so whoever controls the server could read it on arrival.</li>
        <li>Your sent mail, your drafts and the mail you already have are not encrypted.</li>
        <li>Other mail apps can’t show encrypted messages without your key, and search covers only their headers while locked.</li>
      </ul>
    </section>
  </div>
);

function SetupDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const [step, setStep] = useState(1);
  const [passphrase, setPassphrase] = useState('');
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(toMailError(reason).message);
    } finally {
      setBusy(false);
    }
  };

  const submitPassphrase = (form: HTMLFormElement) => {
    const values = new FormData(form);
    const first = String(values.get('passphrase'));
    if (first.length < 8) return setError('Use at least 8 characters.');
    if (first !== String(values.get('repeat'))) return setError('The two passphrases are different.');
    setPassphrase(first);
    void run(async () => {
      setRecoveryKey(await mail.prepareEncryption(account.id));
      setStep(3);
    });
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([`Parewa Mail prototype. Sample recovery key, not a real key.\n${recoveryKey}\n`], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'parewa-sample-recovery-key.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  const finish = (typed: string) => {
    if (typed.trim().toUpperCase() !== recoveryKey) return setError('That is not the key shown on the previous step.');
    void run(async () => {
      await mail.enableEncryption(account.id, passphrase);
      onClose();
      showToast({ message: 'New mail will be stored encrypted (mock)' });
    });
  };

  const alert = error && <p id="setup-error" role="alert" className="field-error">{error}</p>;
  const steps = ['Know the limits', 'Choose a passphrase', 'Save your recovery key', 'Check the key'];
  return (
    <Dialog
      title={steps[step - 1] ?? ''} onClose={onClose}
      footer={
        <>
          <span className="hint step-count">Step {step} of 4</span>
          {step === 1 ? <Button onClick={onClose}>Cancel</Button> : <Button onClick={() => { setStep(step - 1); setError(null); }}>Back</Button>}
          {step === 1 && <Button variant="primary" onClick={() => setStep(2)}>Continue</Button>}
          {step === 2 && <Button variant="primary" type="submit" form="setup" disabled={busy}>Continue</Button>}
          {step === 3 && <Button variant="primary" disabled={!saved} onClick={() => setStep(4)}>Continue</Button>}
          {step === 4 && <Button variant="primary" type="submit" form="setup" disabled={busy}>Turn on encryption</Button>}
        </>
      }
    >
      {step === 1 && <Limits />}
      {step === 2 && (
        <form id="setup" onSubmit={(event) => { event.preventDefault(); submitPassphrase(event.currentTarget); }}>
          <p>You enter this passphrase to read encrypted mail on each device. It is separate from your sign-in password.</p>
          <div className="field"><label htmlFor="passphrase">Passphrase</label><input id="passphrase" name="passphrase" type="password" autoComplete="off" aria-describedby={error ? 'setup-error' : 'passphrase-hint'} /><p id="passphrase-hint" className="hint">At least 8 characters. Several unrelated words work well.</p></div>
          <div className="field"><label htmlFor="repeat">Repeat the passphrase</label><input id="repeat" name="repeat" type="password" autoComplete="off" /></div>
          {alert}
        </form>
      )}
      {step === 3 && (
        <>
          <p>If you forget the passphrase, this key is the only other way to open your encrypted mail. It is shown once.</p>
          <code className="recovery-key">{recoveryKey}</code>
          <div className="button-row">
            <Button icon={Copy} onClick={() => void navigator.clipboard.writeText(recoveryKey ?? '').then(() => showToast({ message: 'Recovery key copied' }), () => setError('Your browser blocked copying. Write the key down instead.'))}>Copy</Button>
            <Button icon={Download} onClick={download}>Download</Button>
          </div>
          {alert}
          <Notice tone="warning" icon={TriangleAlert} title="Lose both and the mail is gone"><p>Without the passphrase or this key, encrypted messages can’t be opened again. Your admin can’t reset it. Keep the key outside this mailbox.</p></Notice>
          <label className="check"><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />I saved the recovery key somewhere safe</label>
        </>
      )}
      {step === 4 && (
        <form id="setup" onSubmit={(event) => { event.preventDefault(); finish(String(new FormData(event.currentTarget).get('key'))); }}>
          <p>Paste or type the key from where you saved it. This makes sure the copy works.</p>
          <div className="field"><label htmlFor="confirm-key">Recovery key</label><input id="confirm-key" name="key" type="text" autoComplete="off" spellCheck={false} aria-describedby={error ? 'setup-error' : undefined} />{alert}</div>
        </form>
      )}
      <MockCryptoNote />
    </Dialog>
  );
}

export function EncryptionSettings({ account }: { account: Account }) {
  const encryption = useResource(`encryption/${account.id}`, () => mail.getEncryption(account.id));
  const [dialog, setDialog] = useState<'setup' | 'unlock' | 'lost' | 'stop' | null>(null);
  // Another account has its own keys, so an open dialog must not carry over.
  useEffect(() => () => setDialog(null), [account.id]);
  if (encryption.status === 'loading') return <Loading label="Loading encryption settings" />;
  if (encryption.status === 'error') return <ErrorState what="encryption settings" error={encryption.error} onRetry={encryption.reload} />;
  const { status, encryptNewMail } = encryption.data;
  return (
    <>
      <p>With encryption on, new mail for {account.email} is stored encrypted and you unlock it with a passphrase. It is optional, and has limits.</p>
      <div className="status-card">
        {status === 'unlocked' ? <LockOpen size={22} aria-hidden="true" /> : status === 'locked' ? <Lock size={22} aria-hidden="true" /> : <ShieldQuestion size={22} aria-hidden="true" />}
        <div>
          <h3>{status === 'off' ? 'Encryption is off' : status === 'locked' ? 'On, and locked in this tab' : 'On, and unlocked in this tab'}</h3>
          <p className="hint">{status === 'off' ? 'Standard privacy: the person who runs your server can read stored mail.' : encryptNewMail ? 'New mail is stored encrypted.' : 'New mail is no longer encrypted. Older encrypted mail still needs your key.'}</p>
        </div>
        {status === 'off' && <Button variant="primary" onClick={() => setDialog('setup')}>Set up encryption</Button>}
        {status === 'locked' && <Button variant="primary" icon={KeyRound} onClick={() => setDialog('unlock')}>Unlock</Button>}
        {status === 'unlocked' && <Button icon={Lock} onClick={() => void attempt('lock the mailbox', () => mail.lock(account.id))}>Lock now</Button>}
      </div>
      {status !== 'off' && (
        <div className="button-row">
          {encryptNewMail && <Button onClick={() => setDialog('stop')}>Stop encrypting new mail</Button>}
          <Button variant="quiet" onClick={() => setDialog('lost')}>I lost my key</Button>
        </div>
      )}
      <Limits />
      <MockCryptoNote />
      {dialog === 'setup' && <SetupDialog account={account} onClose={() => setDialog(null)} />}
      {(dialog === 'unlock' || dialog === 'lost') && <UnlockDialog accountId={account.id} start={dialog === 'lost' ? 'lost' : 'passphrase'} onClose={() => setDialog(null)} />}
      {dialog === 'stop' && (
        <ConfirmDialog title="Stop encrypting new mail?" action="Stop encrypting" onClose={() => setDialog(null)} onConfirm={() => void attempt('change encryption', () => mail.stopEncrypting(account.id))}>
          <p>Mail that is already encrypted stays encrypted. Keep your passphrase and recovery key, or you won’t be able to open it.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
