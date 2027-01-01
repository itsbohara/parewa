import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { hasRemoteImages, MessageBody } from '../components/MessageBody';
import { mail, MailError } from '../mail';
import { createJmapMail } from '../mail/jmap/client';
import { createOAuth } from '../mail/jmap/oauth';
import { email, fileName, htmlToText, mailboxes } from '../mail/jmap/parse';
import { claimTab } from '../mail/jmap/tab';
import { RedirectSignIn } from '../screens/RedirectSignIn';
import { replyDraft } from '../state/composer';
import { riskOf } from '../state/format';
import { sessionStore } from '../state/session';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noIds = mailboxes([]).ids;
const textEmail = (value: string) =>
  email({ id: 'e', textBody: [{ partId: '1', type: 'text/plain' }], bodyValues: { 1: { value } } }, noIds);

/** A signed-in client against a server that answers with `answer`. */
function client(answer: (path: string, body: string) => Response | Promise<Response>) {
  sessionStorage.setItem('parewa.oauth', JSON.stringify({ refreshToken: 'refresh-0' }));
  const asked: { path: string; redirect?: RequestRedirect | undefined }[] = [];
  const request: typeof fetch = async (input, init) => {
    asked.push({ path: String(input), redirect: init?.redirect });
    if (String(input) === '/auth/token') return json({ access_token: 'access', refresh_token: 'refresh-1', expires_in: 3600 });
    return answer(String(input), String(init?.body ?? ''));
  };
  const auth = createOAuth({ clientId: 'parewa-webmail', redirectUri: () => '', fetch: request });
  return { auth, asked, ...createJmapMail({ auth, fetch: request, save: () => {} }) };
}

const SESSION = {
  capabilities: { 'urn:ietf:params:jmap:core': {} },
  accounts: { a: { name: 'asha@example.test', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
};

type Call = [string, { ids?: string[]; position?: number }, string];

/** Answers each JMAP method call with what `reply` returns for it. */
const jmapAnswer = (body: string, reply: (name: string, args: Call[1]) => object) =>
  json({ methodResponses: (JSON.parse(body) as { methodCalls: Call[] }).methodCalls.map(([name, args, tag]) => [name, reply(name, args), tag]) });

describe('hostile message content', () => {
  // Each of these took seconds to minutes when matched with a backtracking pattern.
  const cases: [string, () => unknown][] = [
    ['blank lines in a text body', () => render(<MessageBody email={textEmail(`hi${'\n'.repeat(200_000)}bye`)} showImages={false} />)],
    ['quote markers and blank lines', () => render(<MessageBody email={textEmail(`${'\nOn '.repeat(20_000)}${'\n'.repeat(200_000)}> old`)} showImages={false} />)],
    ['spaces and newlines in HTML', () => htmlToText(`<p>hi${' \n'.repeat(100_000)}bye</p>`)],
    ['tags that never close in HTML', () => htmlToText('<div><b><i>x'.repeat(40_000))],
    ['tags that never end in HTML', () => htmlToText('<a b="'.repeat(100_000))],
    ['spaces in a reply', () => replyDraft({ id: 'a', name: 'a', email: 'a@b.test', domains: [], identities: [{ id: 'i', name: 'a', email: 'a@b.test', signature: '' }] }, { ...textEmail(''), textBody: null, htmlBody: `hi${'\u00a0'.repeat(100_000)}bye` }, 'reply')],
    ['unclosed image tags', () => hasRemoteImages('<img '.repeat(100_000))],
    ['dots in a file name', () => { for (let n = 0; n < 500; n += 1) fileName(`${'. '.repeat(500)}x`); }],
  ];
  it.each(cases)('reads %s quickly', (_, read) => {
    const start = performance.now();
    read();
    expect(performance.now() - start).toBeLessThan(2000);
  }, 60_000);

  it('still folds the quoted text with its attribution line', () => {
    const { container } = render(<MessageBody email={textEmail('Yes.\n\nOn Monday Maya wrote:\n> Friday?\n> Or Monday?')} showImages={false} />);
    expect(container.querySelector('.text-body > p')?.textContent).toBe('Yes.');
    expect(container.querySelector('details p')?.textContent).toBe('On Monday Maya wrote:\nFriday?\nOr Monday?');
  });

  it('builds no tree from HTML, whose parser is not linear in a browser', () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    htmlToText('<div><b><i>x</i></b></div><!-- <p> --><script>"<b>"</script>');
    for (const [source] of parse.mock.calls) expect(String(source).slice('<body>'.length)).not.toContain('<');
  });

  it.each([
    ['<p>One<p>Two', 'One\nTwo'],
    ['a &amp; b &lt;c&gt; &#x928;&nbsp;d < e', 'a & b <c> न d < e'],
    ['<head><meta charset="utf-8"><title>t</title></head><body>Seen</body>', 'Seen'],
    ['<div hidden><div>no</div>no</div>Yes<img hidden> and <a title="x>y">this</a>', 'Yes and this'],
    ['<p hidden>no<p>yes<svg><svg></svg>no</svg><style>p{}</STYLE >!', 'yes!'],
    ['<table><tr><td>Wool</td><td>Rs 400</td></tr></table><!-- no -->', 'Wool Rs 400'],
  ])('reads the text of %j', (html, text) => {
    expect(htmlToText(html)).toBe(text);
  });

  it('shows addresses as text, as the browser would really read them', () => {
    const { container } = render(<MessageBody email={textEmail('See https://example.org/a and \u202ehttps://\u0440aypal.example/x')} showImages={false} />);
    expect(container.querySelector('a, [href]')).toBeNull();
    expect([...container.querySelectorAll('bdi')].map((node) => node.textContent)).toEqual(['https://example.org/a', 'https://xn--aypal-uye.example/x']);
  });

  it('lists an image that sits between two text parts, once', () => {
    const image = { partId: '2', blobId: 'b2', type: 'image/png', name: 'sketch.png', size: 9 };
    const parts = [{ partId: '1', type: 'text/plain' }, image, { partId: '3', type: 'text/plain' }];
    const found = email({ textBody: parts, htmlBody: parts, attachments: [], bodyValues: {} }, noIds);
    expect(found.attachments).toEqual([{ blobId: 'b2', name: 'sketch.png', type: 'image/png', size: 9 }]);
    expect(email({ textBody: parts, attachments: [image] }, noIds).attachments).toHaveLength(1);
  });

  it('warns about files that run script when opened', () => {
    for (const name of ['a.html', 'a.HTM', 'a.svg', 'a.xhtml', 'a.mht', 'a.svgz', 'a.xml']) expect(riskOf({ blobId: '', name, type: '', size: 0 }), name).toBe('webPage');
    expect(riskOf({ blobId: '', name: 'a.exe', type: '', size: 0 })).toBe('program');
    expect(riskOf({ blobId: '', name: 'a.pdf', type: '', size: 0 })).toBeNull();
  });
});

describe('server-supplied addresses', () => {
  const evil = ['/\\evil.example/', '/\t/evil.example/', '//evil.example/', 'https://evil.example//evil.example/', '\\\\evil.example\\'];
  it.each(evil)('keeps the token on this origin for %j', async (prefix) => {
    const { client: jmap, asked } = client((path) =>
      path === '/jmap/session' ? json({ ...SESSION, downloadUrl: `${prefix}{accountId}/{blobId}/{name}?accept={type}` }) : new Response('x'),
    );
    await jmap.downloadBlob('a', { blobId: 'b', name: 'n', type: '', size: 1 });
    const sent = asked.at(-1) as (typeof asked)[number];
    expect(new URL(sent.path, window.location.origin).origin).toBe(window.location.origin);
    // A redirect could lead anywhere, so neither token nor API requests follow one.
    expect(asked.map((each) => each.redirect)).toEqual(asked.map(() => 'error'));
  });
});

describe('races', () => {
  it('says nothing about a session when a request outlives sign-out', async () => {
    let answer: (response: Response) => void = () => {};
    const { auth, client: jmap, onEnded } = client((path) =>
      path === '/jmap/session' ? new Promise<Response>((resolve) => (answer = resolve)) : json({}),
    );
    const ended = vi.fn();
    onEnded(ended);
    const running = jmap.getAccounts();
    await vi.waitFor(() => expect(auth.signedIn()).toBe(true));
    await new Promise((done) => setTimeout(done, 0));
    await jmap.signOut();
    answer(new Response('', { status: 401 }));
    await expect(running).rejects.toMatchObject({ code: 'auth' });
    expect(ended).not.toHaveBeenCalled();
  });

  it('drops rows that were loading when a poll saw a change', async () => {
    let state = '1';
    let subject = 'Old';
    let hold: Promise<void> | null = null;
    const { client: jmap, poll } = client(async (path, body) => {
      if (path === '/jmap/session') return json(SESSION);
      const answer = jmapAnswer(body, (name, args) => {
        if (name === 'Mailbox/get') return { state, list: [] };
        if (name === 'Email/query') return { ids: ['e1'], total: 1 };
        if (name === 'Thread/get') return { list: [{ id: 't1', emailIds: ['e1'] }] };
        return { state, list: args.ids?.length ? [{ id: 'e1', threadId: 't1', subject }] : [] };
      });
      // The row's data is read before the change and arrives after it.
      if (hold && body.includes('"subject"')) await hold;
      return answer;
    });
    await poll();
    let release = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    const loading = jmap.queryThreads('a', {}, 10);
    await new Promise((done) => setTimeout(done, 20));
    [state, subject] = ['2', 'New'];
    await poll();
    release();
    await loading;
    hold = null;
    expect((await jmap.queryThreads('a', {}, 10)).threads.map((thread) => thread.subject)).toEqual(['New']);
  });

  it('lists a conversation once when mail arrives between two pages', async () => {
    const { client: jmap } = client((path, body) => {
      if (path === '/jmap/session') return json(SESSION);
      return jmapAnswer(body, (name, args) => {
        if (name === 'Mailbox/get') return { list: [] };
        // One new message arrives after the first page, so `e2` is at position 2 again.
        if (name === 'Email/query') return args.position === 0 ? { ids: ['e1', 'e2'], total: 3 } : { ids: ['e2', 'e3'], total: 4 };
        if (name === 'Thread/get') return { list: (args.ids ?? []).map((id) => ({ id, emailIds: [id.replace('t', 'e')] })) };
        return { list: (args.ids ?? []).map((id) => ({ id, threadId: id.replace('e', 't') })) };
      });
    });
    expect((await jmap.queryThreads('a', {}, 4)).threads.map((thread) => thread.id)).toEqual(['t1', 't2', 't3']);
  });
});

describe('the sign-in screen and the tab', () => {
  it('has a working button again when Back restores the page', async () => {
    vi.spyOn(mail, 'signIn').mockReturnValue(new Promise(() => {}));
    render(<RedirectSignIn onSignedIn={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true);
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in' }).disabled).toBe(false);
  });

  it('offers sign-out when the accounts can’t be loaded', async () => {
    vi.spyOn(mail, 'getAccounts').mockRejectedValue(new MailError('server', 'This sign-in has no mailbox.'));
    const signOut = vi.spyOn(mail, 'signOut');
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
    expect(sessionStore.get().signedIn).toBe(false);
  });

  it('gives a duplicated tab no share of the token, and leaves a reload alone', async () => {
    const held = new Set<string>();
    const locks = {
      async request(...[name, , run]: [string, unknown, (lock: object | null) => unknown]) {
        if (held.has(name)) return run(null);
        held.add(name);
        try {
          return await run({});
        } finally {
          held.delete(name);
        }
      },
    } as unknown as LockManager;
    const copied = vi.fn();
    await claimTab(copied, locks);
    const first = sessionStorage.getItem('parewa.tab');

    // A reload leaves the page first, which lets the lock go.
    window.dispatchEvent(new Event('pagehide'));
    await new Promise((done) => setTimeout(done, 0));
    await claimTab(copied, locks);
    expect(copied).not.toHaveBeenCalled();

    // A duplicate starts while the first page still holds it, with the same storage.
    await claimTab(copied, locks);
    expect(copied).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem('parewa.tab')).not.toBe(first);
  });
});
