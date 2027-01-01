import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { Mark } from '../components/Mark';
import { Button, IconButton } from '../components/ui';
import { mail, type Account } from '../mail';
import { toMailError } from '../state/resource';

export function SignIn({ onSignedIn }: { onSignedIn: (accounts: Account[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [help, setHelp] = useState(false);

  const submit = async (form: HTMLFormElement) => {
    const values = new FormData(form);
    const email = String(values.get('email')).trim();
    const password = String(values.get('password'));
    if (!email || !password) {
      setError(!email ? 'Enter your email address.' : 'Enter your password.');
      form.querySelector<HTMLInputElement>(!email ? '#email' : '#password')?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await mail.signIn(email, password));
    } catch (reason) {
      setError(toMailError(reason).message);
      setBusy(false);
      form.querySelector<HTMLInputElement>('#password')?.select();
    }
  };

  return (
    <main className="sign-in">
      <div className="sign-in-main">
        <div className="brand"><Mark size={34} /><span>Parewa Mail</span></div>
        <form noValidate aria-label="Sign in" onSubmit={(event) => { event.preventDefault(); void submit(event.currentTarget); }}>
          <h1>Sign in to your mail</h1>
          <div className="field">
            <label htmlFor="email">Email address</label>
            <input id="email" name="email" type="email" autoComplete="username" defaultValue="maya@tamang.example" aria-invalid={error !== null} aria-describedby={error ? 'sign-in-error' : undefined} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <div className="input-with-button">
              <input id="password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" aria-invalid={error !== null} aria-describedby={error ? 'sign-in-error' : 'sign-in-hint'} />
              <IconButton label={visible ? 'Hide password' : 'Show password'} icon={visible ? EyeOff : Eye} onClick={() => setVisible(!visible)} />
            </div>
          </div>
          {error ? <p id="sign-in-error" role="alert" className="field-error">{error}</p> : <p id="sign-in-hint" className="hint">Prototype: any password works. Don’t use a real one.</p>}
          <Button variant="primary" type="submit" className="wide" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</Button>
          <button type="button" className="text-button" aria-expanded={help} onClick={() => setHelp(!help)}>Forgot your password?</button>
          {help && <p className="hint">Ask the person who runs your mail server to set a new one. There is no automatic reset.</p>}
        </form>
      </div>
      <div className="sign-in-art" aria-hidden="true">
        <Mark className="flock flock-1" /><Mark className="flock flock-2" /><Mark className="flock flock-3" />
        <p>Your domains,<br />your server,<br />your mail.</p>
      </div>
    </main>
  );
}
