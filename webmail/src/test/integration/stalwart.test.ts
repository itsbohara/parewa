/**
 * The JMAP client against a real Stalwart, started and seeded by `test-server/`.
 * Needs STALWART and STALWART_CLI. The tests run in order and share one server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { arrive, stateOf } from '../../../test-server/seed.mjs';
import { startStalwart } from '../../../test-server/stalwart.mjs';
import { createJmapMail } from '../../mail/jmap/client';
import { createOAuth } from '../../mail/jmap/oauth';

const BULK = 620;
const REDIRECT = 'http://127.0.0.1:5173/';

let server: Awaited<ReturnType<typeof startStalwart>>;
let before: Awaited<ReturnType<typeof stateOf>>;

/** The app reaches the server through its own origin; here that is the server itself. */
const request: typeof fetch = (input, init) => fetch(new URL(String(input), server.url), init);

const post = async (body: unknown) =>
  (await (await request('/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()) as { type: string; token?: string; url?: string; redirect?: string; location?: string };

/** What the person does on Stalwart's sign-in page: password, then Allow or Deny. */
async function onSignInPage(url: string, email: string, password: string, allow = true): Promise<string | null> {
  const query = new URL(url).search.slice(1);
  let answer = await post({ type: 'authCode', accountName: email, accountSecret: password, query });
  if (answer.type === 'consentRequired') answer = await post({ type: 'authConsent', token: answer.token, query, consent: allow });
  const back = Object.values(answer).find((value) => typeof value === 'string' && value.startsWith(REDIRECT));
  return back ? new URL(back).search : null;
}

function client() {
  let sentTo = '';
  const saved: { data: Blob; name: string }[] = [];
  const auth = createOAuth({ clientId: 'parewa-webmail', redirectUri: () => REDIRECT, go: (url) => (sentTo = url), fetch: request });
  const jmap = createJmapMail({ auth, fetch: request, save: (data, name) => saved.push({ data, name }) });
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

let asha: ReturnType<typeof client>;
let id: string;

beforeAll(async () => {
  server = await startStalwart({ port: 18080, publicUrl: 'http://127.0.0.1:18080', redirectUris: [REDIRECT], bulk: BULK, webUi: false });
  before = await stateOf(server.url, server.accounts.asha);
  asha = client();
  id = await asha.signIn(server.accounts.asha);
});
afterAll(async () => {
  await server?.destroy();
});

const inbox = async () => (await asha.client.queryThreads(id, { inMailbox: 'inbox' }, 100)).threads;
const open = async (subject: string) => {
  const found = (await inbox()).find((thread) => thread.subject.includes(subject));
  return asha.client.getThread(id, found?.id as string);
};

describe('sign-in', () => {
  it('gets no code for a wrong password or a refused consent', async () => {
    const other = client();
    expect(await onSignInPage(await other.url(), server.accounts.asha.email, 'not-the-password')).toBeNull();
    // Bikash has not allowed the webmail before, so is asked.
    const refused = await onSignInPage(await other.url(), server.accounts.bikash.email, server.accounts.bikash.password, false);
    expect(refused).toContain('error=access_denied');
    await expect(other.auth.finish(refused as string)).rejects.toMatchObject({ code: 'auth', message: 'Sign-in was cancelled.' });
  });

  it('keeps only the refresh token, and never the password', () => {
    const stored = JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage });
    expect(stored).not.toContain(server.accounts.asha.password);
    expect(Object.keys(JSON.parse(sessionStorage.getItem('parewa.oauth') ?? '{}'))).toEqual(['refreshToken']);
  });
});

describe('reading', () => {
  it('lists mailboxes with counts, roles by name and folders two levels deep', async () => {
    const boxes = await asha.client.getMailboxes(id);
    expect(boxes.find((box) => box.id === 'inbox')).toMatchObject({ role: 'inbox', totalThreads: 6, unreadThreads: 4 });
    for (const role of ['drafts', 'sent', 'archive', 'junk', 'trash']) expect(boxes.map((box) => box.id)).toContain(role);
    const projects = boxes.find((box) => box.name === 'Projects');
    expect(boxes.find((box) => box.name === 'Quotes')?.parentId).toBe(projects?.id);
    expect(boxes.map((box) => box.name)).toContain('परिवार');
  });

  it('groups a conversation across folders and pages a large mailbox', async () => {
    const threads = await inbox();
    expect(threads.find((thread) => thread.subject === 'Re: Roof quote')).toMatchObject({ messageCount: 3, unread: true, hasAttachment: true });
    const bulk = (await asha.client.getMailboxes(id)).find((box) => box.name === 'Bulk')?.id as string;
    const first = await asha.client.queryThreads(id, { inMailbox: bulk }, 100);
    expect([first.total, first.threads.length, first.threads[0]?.subject]).toEqual([BULK, 100, 'Report number 1']);
    // More than one `maxObjectsInGet` (500) at once.
    const all = await asha.client.queryThreads(id, { inMailbox: bulk }, 1000);
    expect(new Set(all.threads.map((thread) => thread.id)).size).toBe(BULK);
    expect(all.threads.at(-1)?.subject).toBe(`Report number ${BULK}`);
  });

  it('reads Nepali text and HTML-only mail as plain text', async () => {
    const nepali = await open('दसैं');
    expect(nepali.emails[0]?.textBody).toContain('क्षमा गर्नुहोला');
    expect(nepali.emails[0]?.attachments[0]?.name).toBe('निम्तो.txt');

    const html = (await open('HTML only')).emails[0];
    expect(html).toMatchObject({ htmlOnly: true, htmlBody: null });
    expect(html?.textBody).toContain('Warm socks at our shop.');
    expect(html?.textBody).not.toMatch(/<|color:red|document\.title|hidden title|tracker/);
    expect((await open('Both kinds')).emails[0]).toMatchObject({ textBody: 'The plain text version.', htmlOnly: false });
    expect((await open('long letter')).emails[0]?.truncated).toBe(true);
  });

  it('cleans hostile names and saves every download as opaque bytes', async () => {
    const thread = await open('Invoice');
    expect(thread.subject).toBe('Invoice gpj.exe');
    const attachments = thread.emails[0]?.attachments ?? [];
    expect(attachments.map((file) => file.name)).toEqual(['photognp.exe', '_.._etc_page.html']);
    await asha.client.downloadBlob(id, attachments[1] as (typeof attachments)[number]);
    const [file] = asha.saved;
    expect(file).toMatchObject({ name: '_.._etc_page.html' });
    expect(file?.data.type).toBe('application/octet-stream');
    expect(file?.data.size).toBe('<script>alert(1)</script>'.length);
  });

  it('lists an image that sits inside the text', async () => {
    const folder = (await asha.client.getMailboxes(id)).find((box) => box.name === 'Projects')?.id as string;
    const [thread] = (await asha.client.queryThreads(id, { inMailbox: folder }, 10)).threads;
    const email = (await asha.client.getThread(id, thread?.id as string)).emails[0];
    expect(email?.textBody).toMatch(/Before the sketch\.[^]*After the sketch\./);
    expect(email?.attachments.map((file) => file.name)).toEqual(['sketch.png']);
    await asha.client.downloadBlob(id, email?.attachments[0] as NonNullable<typeof email>['attachments'][number]);
    expect(asha.saved.at(-1)?.data.size).toBe('not really a picture'.length);
    asha.saved.length = 0;
  });

  it('searches, in Nepali too, leaving Trash and Junk out', async () => {
    const find = async (filter: Parameters<typeof asha.client.queryThreads>[1]) => (await asha.client.queryThreads(id, filter, 50)).threads.map((thread) => thread.subject);
    await expect.poll(() => find({ text: 'दसैंमा' }), { timeout: 30_000 }).toEqual(['दसैंको भेटघाट']);
    await expect.poll(() => find({ text: 'slates' }), { timeout: 30_000 }).toEqual(['Slates']);
    expect(await find({ text: 'pelican' })).toEqual([]);
    expect(await find({ inMailbox: 'trash', text: 'pelican' })).toEqual(['Thrown away pelican']);
    expect(await find({ from: 'sita@example.org', hasAttachment: true, flagged: true })).toEqual(['दसैंको भेटघाट']);
    expect(await find({ inMailbox: 'no such folder' })).toEqual([]);
  });

  it('reports the storage quota', async () => {
    const quota = await asha.client.getQuota(id);
    expect(quota?.hardLimit).toBe(1024 ** 3);
    expect(quota?.used).toBeGreaterThan(0);
  });
});

describe('boundaries', () => {
  it('changes nothing on the server, and refuses to try', async () => {
    await expect(asha.call([['Email/set', { accountId: id, destroy: ['a'] }, 's']])).rejects.toMatchObject({ code: 'unsupported' });
    expect(await stateOf(server.url, server.accounts.asha)).toEqual(before);
  });

  it('cannot read another person’s mail', async () => {
    const bikash = client();
    const saved = sessionStorage.getItem('parewa.oauth') as string;
    const theirs = await bikash.signIn(server.accounts.bikash);
    sessionStorage.setItem('parewa.oauth', saved);
    await expect(asha.client.getMailboxes(theirs)).rejects.toMatchObject({ name: 'MailError' });
    await expect(asha.client.queryThreads(theirs, {}, 10)).rejects.toMatchObject({ name: 'MailError' });
  });
});

describe('while signed in', () => {
  it('sees new mail at the next poll', async () => {
    await asha.poll();
    const version = asha.client.getVersion();
    await arrive(server.url, server.accounts.asha, 'Fresh from the oven');
    await asha.poll();
    expect(asha.client.getVersion()).toBeGreaterThan(version);
    expect((await inbox())[0]?.subject).toBe('Fresh from the oven');
  });

  it('keeps what was read while the server is down, and recovers', async () => {
    const known = await inbox();
    await server.stop();
    expect(await inbox()).toEqual(known);
    expect(asha.client.isOnline()).toBe(false);
    await expect(asha.client.queryThreads(id, { inMailbox: 'archive' }, 10)).rejects.toMatchObject({ code: 'offline' });
    await server.start();
    await asha.poll();
    expect(asha.client.isOnline()).toBe(true);
    expect((await asha.client.queryThreads(id, { inMailbox: 'archive' }, 10)).total).toBe(0);
  });

  it('accepts the last refresh token again for a moment, so a reload mid-refresh stays signed in', async () => {
    const before = sessionStorage.getItem('parewa.oauth') as string;
    await asha.auth.renew(await asha.auth.accessToken());
    // The reloaded page never got the new token, and asks again with the old one.
    sessionStorage.setItem('parewa.oauth', before);
    await asha.auth.renew(await asha.auth.accessToken());
    expect(asha.auth.signedIn()).toBe(true);
    expect((await inbox()).length).toBeGreaterThan(0);
  });

  it('refreshes a refused access token, then ends a revoked session', async () => {
    const token = await asha.auth.accessToken();
    expect(await asha.auth.renew(token)).not.toBe(token);

    let ended = false;
    asha.onEnded(() => (ended = true));
    const { refreshToken } = JSON.parse(sessionStorage.getItem('parewa.oauth') ?? '{}') as { refreshToken: string };
    const other = client();
    await other.auth.signOut(); // Revokes the grant held in this tab's storage, as another device could.
    expect(sessionStorage.getItem('parewa.oauth')).toBeNull();
    sessionStorage.setItem('parewa.oauth', JSON.stringify({ refreshToken }));
    await expect(asha.client.queryThreads(id, { inMailbox: 'sent' }, 10)).rejects.toMatchObject({ code: 'auth' });
    expect(ended).toBe(true);
    expect(asha.auth.signedIn()).toBe(false);
  });
});
