/** Signing in to the test server the way a person does, for the integration tests. */
import { expect } from 'vitest';
import { createJmapMail } from '../../mail/jmap/client';
import { createOAuth } from '../../mail/jmap/oauth';

const REDIRECT = 'http://127.0.0.1:5173/';

export function session(url: () => string) {
  /** The app reaches the server through its own origin; here that is the server itself. */
  const request: typeof fetch = (input, init) => fetch(new URL(String(input), url()), init);

  const post = async (body: unknown) =>
    (await (await request('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()) as { type: string; token?: string; url?: string; redirect?: string; location?: string };

  /** What the person does on Stalwart's sign-in page: password, then Allow or Deny. */
  async function onSignInPage(page: string, email: string, password: string, allow = true): Promise<string | null> {
    const query = new URL(page).search.slice(1);
    let answer = await post({ type: 'authCode', accountName: email, accountSecret: password, query });
    if (answer.type === 'consentRequired') answer = await post({ type: 'authConsent', token: answer.token, query, consent: allow });
    const back = Object.values(answer).find((value) => typeof value === 'string' && value.startsWith(REDIRECT));
    return back ? new URL(back).search : null;
  }

  /** One webmail tab. `network` lets a test break the connection around a request. */
  function client(network: typeof fetch = request) {
    let sentTo = '';
    const saved: { data: Blob; name: string }[] = [];
    const auth = createOAuth({ clientId: 'parewa-webmail', redirectUri: () => REDIRECT, go: (to) => (sentTo = to), fetch: network });
    const jmap = createJmapMail({ auth, fetch: network, save: (data, name) => saved.push({ data, name }) });
    return {
      auth, ...jmap, saved,
      async signIn(who: { email: string; password: string }) {
        await auth.start();
        const query = await onSignInPage(sentTo, who.email, who.password);
        expect(query).toContain('code=');
        await auth.finish(query as string);
        return (await jmap.client.getAccounts())[0]?.id as string;
      },
      url: async () => {
        await auth.start();
        return sentTo;
      },
    };
  }

  return { request, onSignInPage, client, redirect: REDIRECT };
}
