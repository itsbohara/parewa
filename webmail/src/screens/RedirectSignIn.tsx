import { useEffect, useState } from 'react';
import { Mark } from '../components/Mark';
import { Button } from '../components/ui';
import { mail, type Account } from '../mail';
import { toMailError } from '../state/resource';
import { signInNotice } from '../state/signInNotice';

/** Sign-in against a real server: the password is typed on the server's own page. */
export function RedirectSignIn({ onSignedIn }: { onSignedIn: (accounts: Account[]) => void }) {
  const [busy, setBusy] = useState(false);
  const notice = signInNotice.use();

  // Back from the server's page can restore this one as it was left, button disabled.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  const submit = async () => {
    setBusy(true);
    signInNotice.set(null);
    try {
      onSignedIn(await mail.signIn('', ''));
    } catch (reason) {
      signInNotice.set(toMailError(reason).message);
      setBusy(false);
    }
  };

  return (
    <main className="sign-in">
      <div className="sign-in-main">
        <Mark size={32} />
        <form aria-label="Sign in" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <h1>Sign in to Parewa Mail</h1>
          {notice && <p role="alert" className="field-error">{notice}</p>}
          <p className="hint">You enter your address and password on your mail server’s own sign-in page. This webmail never sees your password.</p>
          <Button variant="primary" type="submit" className="wide" disabled={busy}>{busy ? 'Opening sign-in' : 'Sign in'}</Button>
          <p className="hint">Forgot your password? Ask the person who runs your mail server to set a new one.</p>
        </form>
      </div>
    </main>
  );
}
