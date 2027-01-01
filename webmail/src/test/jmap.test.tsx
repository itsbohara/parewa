import { describe, expect, it, vi } from 'vitest';
import { createJmapMail } from '../mail/jmap/client';
import { createOAuth } from '../mail/jmap/oauth';
import { fileName, htmlToText, line, mailboxes } from '../mail/jmap/parse';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A server that answers with whatever `answer` returns, and notes what it was asked. */
function fake(answer: (path: string, body: string) => Response | undefined) {
  const asked: { path: string; auth: string | null; body: string }[] = [];
  const request: typeof fetch = async (input, init) => {
    const path = String(input);
    const body = String(init?.body ?? '');
    asked.push({ path, body, auth: new Headers(init?.headers).get('authorization') });
    const found = answer(path, body);
    if (!found) throw new TypeError('network');
    return found;
  };
  return { asked, request };
}

const token = (n: number) => json({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600 });

function signedIn(answer: Parameters<typeof fake>[0]) {
  sessionStorage.setItem('parewa.oauth', JSON.stringify({ refreshToken: 'refresh-0' }));
  const server = fake(answer);
  const auth = createOAuth({ clientId: 'parewa-webmail', redirectUri: () => 'https://mail.test/', fetch: server.request });
  return { ...server, auth };
}

describe('sign-in', () => {
  it('sends a hashed verifier, and accepts only the answer to its own request', async () => {
    let sentTo = '';
    const server = fake((path) =>
      path.startsWith('/.well-known') ? json({ issuer: 'https://mail.test', authorization_endpoint: 'https://mail.test/login' }) : token(1),
    );
    const auth = createOAuth({ clientId: 'parewa-webmail', redirectUri: () => 'https://app.test/', go: (url) => (sentTo = url), fetch: server.request });
    await auth.start();
    const sent = new URL(sentTo).searchParams;
    const pending = JSON.parse(sessionStorage.getItem('parewa.pkce') ?? '{}') as { verifier: string };
    expect(sent.get('code_challenge_method')).toBe('S256');
    expect(sentTo).not.toContain(pending.verifier);

    await expect(auth.finish(`?code=c&state=forged`)).rejects.toMatchObject({ code: 'auth' });
    expect(server.asked.some((request) => request.path === '/auth/token')).toBe(false);

    await auth.start();
    await auth.finish(`?code=c&state=${new URL(sentTo).searchParams.get('state') ?? ''}`);
    expect(auth.signedIn()).toBe(true);
    expect(sessionStorage.getItem('parewa.pkce')).toBeNull();
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('access-1');
  });

  it('refuses a sign-in page without TLS', async () => {
    const server = fake(() => json({ issuer: 'http://mail.example.net', authorization_endpoint: 'http://mail.example.net/login' }));
    const go = vi.fn();
    await expect(createOAuth({ clientId: 'x', redirectUri: () => '', go, fetch: server.request }).start()).rejects.toMatchObject({ code: 'server' });
    expect(go).not.toHaveBeenCalled();
  });

  it('refreshes once for many requests, and ends the session when refused', async () => {
    let refused = false;
    const { auth, asked } = signedIn(() => (refused ? json({ error: 'invalid_grant' }, 400) : token(1)));
    expect(await Promise.all([auth.accessToken(), auth.accessToken()])).toEqual(['access-1', 'access-1']);
    expect(asked).toHaveLength(1);

    const ended = vi.fn();
    auth.onEnd(ended);
    refused = true;
    await expect(auth.renew('access-1')).rejects.toMatchObject({ code: 'auth' });
    expect(ended).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem('parewa.oauth')).toBeNull();
  });

  it('stays signed in when the server is merely down', async () => {
    const { auth } = signedIn(() => undefined);
    await expect(auth.accessToken()).rejects.toMatchObject({ code: 'offline' });
    expect(auth.signedIn()).toBe(true);
  });
});

describe('the JMAP client', () => {
  const session = {
    capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 500 } },
    accounts: { a: { name: 'asha@example.test', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
    primaryAccounts: { 'urn:ietf:params:jmap:mail': 'a' },
    // A server, or someone posing as one, naming another host.
    downloadUrl: 'https://elsewhere.example.net/jmap/download/{accountId}/{blobId}/{name}?accept={type}',
  };

  it('keeps the token on its own origin, whatever address the server names', async () => {
    const { auth, asked, request } = signedIn((path) => (path === '/auth/token' ? token(1) : path === '/jmap/session' ? json(session) : new Response('bytes')));
    const { client } = createJmapMail({ auth, fetch: request, save: () => {} });
    await client.downloadBlob('a', { blobId: '../../x', name: 'a b.txt', type: 'text/html', size: 5 });
    expect(asked.at(-1)).toMatchObject({ path: '/jmap/download/a/..%2F..%2Fx/a%20b.txt?accept=application%2Foctet-stream', auth: 'Bearer access-1' });
    expect(asked.every((each) => each.path.startsWith('/'))).toBe(true);
  });

  it('sends only the listed methods and argument shapes', async () => {
    const { auth, asked, request } = signedIn(() => token(1));
    const { call } = createJmapMail({ auth, fetch: request });
    const draft = {
      mailboxIds: { d: true }, keywords: { $draft: true }, from: [{ name: null, email: 'a@b.test' }], to: [], cc: [], bcc: [], subject: '',
      textBody: [{ partId: 'body', type: 'text/plain' }], bodyValues: { body: { value: '' } },
    };
    const submit = { identityId: 'i', emailId: 'e', envelope: { mailFrom: { email: 'a@b.test', parameters: null }, rcptTo: [{ email: 'c@d.test' }] } };
    const refused: [string, object][] = [
      // Methods that are not needed at all.
      ['Email/import', {}], ['SieveScript/set', {}], ['VacationResponse/set', {}], ['Blob/get', {}], ['constructor', {}],
      // Needed methods with anything more than they need.
      ['Mailbox/set', { accountId: 'a', destroy: ['x'] }],
      ['Mailbox/set', { accountId: 'a', update: { x: { name: 'y' } } }],
      ['Identity/set', { accountId: 'a', update: { i: { email: 'evil@b.test' } } }],
      ['Identity/set', { accountId: 'a', update: { i: { bcc: [] } } }],
      ['Identity/set', { accountId: 'a', create: { n: {} } }],
      ['Email/set', { accountId: 'a', update: { e: { subject: 'rewritten' } } }],
      ['Email/set', { accountId: 'a', update: { e: { 'keywords/$other': true } } }],
      ['Email/set', { accountId: 'a', update: { e: { mailboxIds: {} } } }],
      ['Email/set', { accountId: 'a', create: { n: { ...draft, keywords: {} } } }],
      ['Email/set', { accountId: 'a', create: { n: { ...draft, 'header:X-Evil': 'x' } } }],
      ['Email/set', { accountId: 'a', create: { n: { ...draft, htmlBody: [] } } }],
      ['Email/set', { accountId: 'a', create: { n: { ...draft, subject: 'x\r\nBcc: evil@b.test' } } }],
      ['Email/set', { accountId: 'a', create: { n: { ...draft, to: [{ name: 'a\nb', email: 'c@d.test' }] } } }],
      ['Email/set', { accountId: 'a', create: { n: { ...draft, attachments: [{ blobId: 'b', type: 'text/plain', name: 'a\r\nX: 1', disposition: 'attachment' }] } } }],
      ['EmailSubmission/set', { accountId: 'a', destroy: ['s'] }],
      ['EmailSubmission/set', { accountId: 'a', onSuccessDestroyEmail: ['#send'] }],
      ['EmailSubmission/set', { accountId: 'a', update: { s: { undoStatus: 'final' } } }],
      ['EmailSubmission/set', { accountId: 'a', create: { send: { ...submit, envelope: { ...submit.envelope, rcptTo: [{ email: 'c@d.test\r\nDATA' }] } } } }],
    ];
    for (const [method, args] of refused) {
      await expect(call([[method, args as Record<string, unknown>, 'x']]), JSON.stringify([method, args])).rejects.toMatchObject({ code: 'unsupported' });
    }
    expect(asked).toHaveLength(0);
    // The shapes the app does use pass, and reach the server.
    for (const [method, args] of [['Email/set', { accountId: 'a', create: { n: draft } }], ['EmailSubmission/set', { accountId: 'a', create: { send: submit } }]] as const) {
      await expect(call([[method, args, 'x']])).rejects.not.toMatchObject({ code: 'unsupported' });
    }
    expect(asked.length).toBeGreaterThan(0);
  });

  it('reports a proxy with no server behind it as offline', async () => {
    const { auth, request } = signedIn((path) => (path === '/auth/token' ? token(1) : new Response('', { status: 502 })));
    const { client } = createJmapMail({ auth, fetch: request });
    await expect(client.getAccounts()).rejects.toMatchObject({ code: 'offline' });
    expect(client.isOnline()).toBe(false);
  });
});

describe('untrusted server data', () => {
  it('strips what could disguise a name, and keeps Nepali joiners', () => {
    expect(fileName('invoice\u202efdp.exe. ')).toBe('invoicefdp.exe');
    expect(fileName('..\\..\\x/y')).toBe('_.._x_y');
    expect(fileName(`${'a'.repeat(300)}.pdf`)).toMatch(/^a{146}\.pdf$/);
    expect(fileName(null)).toBe('attachment');
    expect(line('क्\u200dष\r\nx\u0000')).toBe('क्\u200dष x');
  });

  it('takes text out of HTML without running or keeping any of it', () => {
    const text = htmlToText('<style>p{}</style><p>One<br>Two</p><script>window.ran = 1</script><img src=x onerror="window.ran = 2"><div hidden>secret</div>');
    expect(text).toBe('One\nTwo');
    expect('ran' in window).toBe(false);
  });

  it('never lets a folder pass for a standard mailbox, or loops on bad parents', () => {
    const { list, ids } = mailboxes([
      { id: 'x', name: 'inbox', parentId: 'y' },
      { id: 'y', name: 'Loop', parentId: 'x' },
      { id: 'z', name: 'Mail', role: 'inbox' },
    ]);
    expect(ids.toServer('inbox')).toBe('z');
    expect(list.map((box) => box.id).sort()).toEqual(['inbox', 'm-x', 'm-y']);
  });
});
