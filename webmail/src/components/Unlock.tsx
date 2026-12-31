import { KeyRound, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { mail, type Id } from '../mail';
import { toMailError } from '../state/resource';
import { showToast } from '../state/toasts';
import { Button, Dialog, Notice } from './ui';

export const MockCryptoNote = () => <p className="mock-note">Mock only. This prototype encrypts nothing, and the key is a fixed sample.</p>;

type Mode = 'passphrase' | 'recovery' | 'lost';

export function UnlockDialog({ accountId, onClose, start = 'passphrase' }: { accountId: Id; onClose: () => void; start?: Mode }) {
  const [mode, setMode] = useState<Mode>(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const change = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  const run = async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onClose();
      showToast({ message: done });
    } catch (reason) {
      setBusy(false);
      setError(toMailError(reason).message);
    }
  };

  if (mode === 'lost') {
    return (
      <Dialog
        title="Lost both your passphrase and recovery key?" onClose={onClose}
        footer={
          <>
            <Button onClick={() => change('passphrase')}>Back</Button>
            <Button variant="danger" disabled={!accepted || busy} onClick={() => void run(() => mail.replaceLostKey(accountId), 'The lost key was removed. You can set up encryption again in Settings.')}>Remove the lost key</Button>
          </>
        }
      >
        <Notice tone="danger" icon={TriangleAlert} title="Mail already encrypted will stay unreadable">
          <p>There is no reset. Your admin can’t restore the text or attachments, and neither can a server backup.</p>
        </Notice>
        <ul className="plain-list">
          <li>You keep the sender, subject and date of those messages.</li>
          <li>Mail that was never encrypted, your sent mail and your drafts are not affected.</li>
          <li>New mail arrives unencrypted until you set up encryption again.</li>
        </ul>
        <p>Before you continue, look for the recovery key in your password manager, on paper, and in your downloads.</p>
        <label className="check"><input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />I understand that this mail can’t be opened again</label>
        {error && <p role="alert" className="field-error">{error}</p>}
        <MockCryptoNote />
      </Dialog>
    );
  }

  const recovery = mode === 'recovery';
  return (
    <Dialog title="Unlock mailbox" onClose={onClose} className="dialog-small">
      <form
        key={mode}
        onSubmit={(event) => {
          event.preventDefault();
          const secret = String(new FormData(event.currentTarget).get('secret'));
          if (!secret.trim()) setError(recovery ? 'Enter your recovery key.' : 'Enter your passphrase.');
          else void run(() => mail.unlock(accountId, secret), 'Mailbox unlocked');
        }}
      >
        <div className="field">
          <label htmlFor="secret">{recovery ? 'Recovery key' : 'Encryption passphrase'}</label>
          <input id="secret" name="secret" type={recovery ? 'text' : 'password'} autoComplete="off" spellCheck={false} aria-invalid={error !== null} aria-describedby={error ? 'secret-error' : 'secret-hint'} />
          {error ? <p id="secret-error" role="alert" className="field-error">{error}</p> : <p id="secret-hint" className="hint">In this prototype, any text works.</p>}
        </div>
        <Button variant="primary" type="submit" icon={KeyRound} disabled={busy} className="wide">{busy ? 'Unlocking' : 'Unlock'}</Button>
      </form>
      <div className="dialog-links">
        <button type="button" className="text-button" onClick={() => change(recovery ? 'passphrase' : 'recovery')}>{recovery ? 'Use my passphrase' : 'Use my recovery key'}</button>
        <button type="button" className="text-button" onClick={() => change('lost')}>I lost both</button>
      </div>
      <MockCryptoNote />
    </Dialog>
  );
}
