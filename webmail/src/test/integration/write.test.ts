/**
 * Changing and sending mail against a real Stalwart, between two accounts on it. Everything
 * is delivered locally: `example.test` only. The tests run in order and share one server.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startRelay } from '../../../test-server/relay.mjs';
import { startStalwart } from '../../../test-server/stalwart.mjs';
import { MailError, PartialError, type Draft, type Id } from '../../mail/types';
import { session } from './session';

let server: Awaited<ReturnType<typeof startStalwart>>;
const signing = session(() => server.url);

/** Breaks the connection around the next request whose body matches. */
let cut: { match: RegExp; after: boolean } | null = null;
const network: typeof fetch = async (input, init) => {
  const hit = cut && typeof init?.body === 'string' && cut.match.test(init.body) ? cut : null;
  if (hit) cut = null;
  if (hit && !hit.after) throw new TypeError('network');
  const response = await signing.request(input, init);
  if (hit) {
    // The server did it; the answer never arrives.
    await response.arrayBuffer();
    throw new TypeError('network');
  }
  return response;
};

let asha: ReturnType<typeof signing.client>;
let other: ReturnType<typeof signing.client>;
let bikash: ReturnType<typeof signing.client>;
let a: Id;
let b: Id;
let me: string;
let them: string;

beforeAll(async () => {
  server = await startStalwart({ port: 18080, publicUrl: 'http://127.0.0.1:18080', redirectUris: [signing.redirect], bulk: 0, webUi: false });
  me = server.accounts.asha.email;
  them = server.accounts.bikash.email;
  bikash = signing.client();
  b = await bikash.signIn(server.accounts.bikash);
  // A second session of the same person, as another device would be.
  other = signing.client();
  await other.signIn(server.accounts.asha);
  asha = signing.client(network);
  a = await asha.signIn(server.accounts.asha);
});
afterAll(async () => {
  await server?.destroy();
});

type Tab = ReturnType<typeof signing.client>;

const to = (...emails: string[]) => emails.map((email) => ({ name: null, email }));

async function draft(patch: Partial<Draft> = {}): Promise<Draft> {
  const identity = (await asha.client.getAccounts())[0]?.identities[0];
  return {
    id: null, key: crypto.randomUUID(), accountId: a, identityId: identity?.id ?? '', to: to(them), cc: [], bcc: [], subject: 'A subject',
    text: 'Some text.', attachments: [], inReplyTo: null, threadId: null, sendError: null, ...patch,
  };
}

const list = async (tab: Tab, account: Id, mailbox: string) => (await tab.client.queryThreads(account, { inMailbox: mailbox }, 100)).threads;
const subjects = async (tab: Tab, account: Id, mailbox: string) => (await list(tab, account, mailbox)).map((thread) => thread.subject);
const count = async (mailbox: string, subject: string, tab = asha, account = a) => (await subjects(tab, account, mailbox)).filter((each) => each === subject).length;
const find = async (mailbox: string, subject: string, tab = asha, account = a) => {
  const found = (await list(tab, account, mailbox)).find((thread) => thread.subject === subject);
  expect(found, `${subject} in ${mailbox}`).toBeDefined();
  return found as NonNullable<typeof found>;
};

/** Delivery is quick but not instant. */
const arrives = (subject: string) => expect.poll(() => subjects(bikash, b, 'inbox'), { timeout: 20_000, interval: 200 }).toContain(subject);

/** The message as it is on the server, headers and all. */
async function raw(tab: Tab, account: Id, emailId: Id): Promise<string> {
  const [answer] = await tab.call([['Email/get', { accountId: account, ids: [emailId], properties: ['blobId'] }, 'e']]);
  const blobId = (answer?.list as { blobId: string }[])[0]?.blobId as string;
  const response = await signing.request(`/jmap/download/${account}/${blobId}/m?accept=message/rfc822`, { headers: { Authorization: `Bearer ${await tab.auth.accessToken()}` } });
  return response.text();
}
const headersOf = (message: string) => message.split('\r\n\r\n')[0] as string;

const send = async (value: Draft, hold = 0) => {
  const id = await asha.client.saveDraft(value);
  const submission = await asha.client.submitDraft(a, id, hold);
  return { id, submission };
};

describe('sending', () => {
  const subject = 'नेपाली विषय, 日本語';

  it('delivers Nepali text and a file to the other account, and files the copy in Sent', async () => {
    const file = new File(['निम्तो: शुक्रबार साँझ'], 'निम्तो पत्र.txt', { type: 'text/plain' });
    const attachment = await asha.client.uploadBlob(a, file, () => {});
    const { submission } = await send(await draft({ subject, text: 'नमस्ते विकास,\n\nभेटौँला।', to: [{ name: 'विकास', email: them }], attachments: [attachment] }));
    await expect(asha.client.waitForSubmission(submission.id)).resolves.toBe('sent');
    await arrives(subject);

    const thread = await bikash.client.getThread(b, (await find('inbox', subject, bikash, b)).id);
    expect(thread.emails[0]?.textBody?.trimEnd()).toBe('नमस्ते विकास,\n\nभेटौँला।');
    expect(thread.emails[0]?.attachments.map((each) => each.name)).toEqual(['निम्तो पत्र.txt']);
    await bikash.client.downloadBlob(b, thread.emails[0]?.attachments[0] as NonNullable<typeof attachment>);
    expect(bikash.saved.at(-1)?.data.size).toBe(file.size);
    expect([await count('sent', subject), await count('drafts', subject)]).toEqual([1, 0]);
  });

  it('never shows Bcc recipients to anyone else, nor in any delivered header', async () => {
    const { submission } = await send(await draft({ subject: 'Blind copy', to: to(me), bcc: [{ name: 'Hidden Bikash', email: them }] }));
    await asha.client.waitForSubmission(submission.id);
    await arrives('Blind copy');
    await expect.poll(() => subjects(asha, a, 'inbox'), { timeout: 20_000 }).toContain('Blind copy');

    // The To recipient's copy.
    const mine = (await asha.client.getThread(a, (await find('inbox', 'Blind copy')).id)).emails.find((email) => !email.bcc.length && email.mailboxIds.inbox);
    const theirs = (await bikash.client.getThread(b, (await find('inbox', 'Blind copy', bikash, b)).id)).emails[0];
    for (const message of [await raw(asha, a, mine?.id as string), await raw(bikash, b, theirs?.id as string)]) {
      expect(headersOf(message)).not.toMatch(/^bcc:|Hidden Bikash/im);
    }
    expect(headersOf(await raw(asha, a, mine?.id as string))).not.toContain(them);
    expect(theirs?.bcc).toEqual([]);
    // The sender's own copy keeps it.
    const sent = await asha.client.getThread(a, (await find('sent', 'Blind copy')).id);
    expect(sent.emails.flatMap((email) => email.bcc).map((each) => each.email)).toContain(them);
  });

  it('keeps names, subjects and file names from adding headers', async () => {
    const attachment = await asha.client.uploadBlob(a, new File(['x'], 'a\r\nX-Evil-File: 1.txt', { type: 'text/plain' }), () => {});
    const { submission, id } = await send(await draft({
      subject: 'Injected\r\nBcc: evil@example.test\u2028X-Evil-Subject: 1',
      to: [{ name: 'B\r\nX-Evil-Name: 1', email: them }], attachments: [{ ...attachment, name: 'n"\r\nX-Evil-File: 2.txt' }],
    }));
    await asha.client.waitForSubmission(submission.id);
    await arrives('Injected Bcc: evil@example.test X-Evil-Subject: 1');
    const theirs = (await bikash.client.getThread(b, (await find('inbox', 'Injected Bcc: evil@example.test X-Evil-Subject: 1', bikash, b)).id)).emails[0];
    for (const message of [await raw(asha, a, id), await raw(bikash, b, theirs?.id as string)]) {
      expect(message).not.toMatch(/^(X-Evil|Bcc:|Cc:)/im);
    }
    await expect(asha.client.saveDraft(await draft({ to: to('a@example.test\r\nRCPT TO:<x@example.test>') }))).rejects.toMatchObject({ code: 'server' });
    // Half an address is kept while it is being typed, and never sent to.
    const half = await asha.client.saveDraft(await draft({ subject: 'Half typed', to: to('bika') }));
    expect((await asha.client.getDraft(a, half)).to.map((each) => each.email)).toEqual(['bika']);
    await expect(asha.client.submitDraft(a, half, 0)).rejects.toMatchObject({ outcome: 'notSent' });
  });

  it('threads a reply, marks the original answered, and forwards with its file', async () => {
    await send(await draft({ subject: 'Lunch?' }));
    await arrives('Lunch?');
    const asked = await bikash.client.getThread(b, (await find('inbox', 'Lunch?', bikash, b)).id);
    const original = asked.emails[0] as (typeof asked.emails)[number];
    const identity = (await bikash.client.getAccounts())[0]?.identities[0];
    const reply = await draft({ accountId: b, identityId: identity?.id ?? '', to: to(me), subject: 'Re: Lunch?', text: 'Yes.\n\n> Some text.', inReplyTo: original.id, threadId: original.threadId });
    // Saved twice: the threading headers survive the second version.
    const first = await bikash.client.saveDraft(reply);
    const draftId = await bikash.client.saveDraft({ ...reply, id: first, inReplyTo: null, text: 'Yes!' });
    const submission = await bikash.client.submitDraft(b, draftId, 0);
    await expect(bikash.client.waitForSubmission(submission.id)).resolves.toBe('sent');

    await expect.poll(() => subjects(asha, a, 'inbox'), { timeout: 20_000 }).toContain('Re: Lunch?');
    const thread = await asha.client.getThread(a, (await find('inbox', 'Re: Lunch?')).id);
    expect(thread.emails.map((email) => email.subject)).toEqual(['Lunch?', 'Re: Lunch?']);
    const sentId = headersOf(await raw(bikash, b, original.id)).match(/^Message-ID: (.*)$/im)?.[1] as string;
    const answer = headersOf(await raw(asha, a, thread.emails[1]?.id as string));
    expect(answer).toContain(`In-Reply-To: ${sentId}`);
    expect(answer).toContain(`References: ${sentId}`);
    expect((await bikash.client.getThread(b, asked.id)).emails[0]?.keywords.$answered).toBe(true);
  });

  it('stops a held message when Undo comes in time, and puts it back in Drafts', async () => {
    const { submission } = await send(await draft({ subject: 'Changed my mind' }), 30);
    const waiting = asha.client.waitForSubmission(submission.id);
    await asha.client.cancelSubmission(submission.id);
    await expect(waiting).resolves.toBe('cancelled');
    expect([await count('drafts', 'Changed my mind'), await count('sent', 'Changed my mind')]).toEqual([1, 0]);
    expect((await asha.client.getDraft(a, submission.draftId)).subject).toBe('Changed my mind');
    expect(await count('inbox', 'Changed my mind', bikash, b)).toBe(0);
  });

  it('says so when Undo comes too late', async () => {
    const { submission } = await send(await draft({ subject: 'Too late' }), 1);
    await arrives('Too late');
    await expect(asha.client.cancelSubmission(submission.id)).rejects.toMatchObject({ message: 'Too late to undo: the message has already left.' });
    await expect(asha.client.waitForSubmission(submission.id)).resolves.toBe('sent');
    expect([await count('sent', 'Too late'), await count('drafts', 'Too late')]).toEqual([1, 0]);
  });

  it('does not call a refused message sent', async () => {
    const { submission } = await send(await draft({ subject: 'To nobody', to: to('nobody@example.test') }));
    await expect(asha.client.waitForSubmission(submission.id)).rejects.toMatchObject({ outcome: 'notSent', message: expect.stringContaining('550') });
    expect([await count('drafts', 'To nobody'), await count('sent', 'To nobody')]).toEqual([1, 0]);
    expect((await find('drafts', 'To nobody')).sendError).toContain('nobody@example.test');
    expect((await asha.client.getDraft(a, submission.draftId)).sendError).toContain('nobody@example.test');

    const mixed = await send(await draft({ subject: 'Half refused', to: to(them, 'nobody@example.test') }));
    await expect(asha.client.waitForSubmission(mixed.submission.id)).rejects.toMatchObject({ outcome: 'partly', message: expect.stringContaining('nobody@example.test') });
    expect(await count('sent', 'Half refused')).toBe(1);
    await arrives('Half refused');
  });

  it('reports a refusal that happened while nobody was watching, once', async () => {
    await send(await draft({ subject: 'Unwatched', to: to('nobody@example.test') }));
    const later = signing.client();
    await later.signIn(server.accounts.asha);
    const found = await expect.poll(async () => (await later.client.recoverSubmissions(a)).length, { timeout: 20_000 }).toBeGreaterThan(0).then(() => later.client.recoverSubmissions(a));
    const outcomes = await Promise.all(found.map((each) => later.client.waitForSubmission(each.id).then(() => 'sent', (error: MailError) => error.message)));
    expect(outcomes.join()).toContain('nobody@example.test');
    expect(await count('drafts', 'Unwatched')).toBe(1);
    expect(await later.client.recoverSubmissions(a)).toEqual([]);
  });

  it('sends once when the answer to the send is lost', async () => {
    const value = await draft({ subject: 'Only once' });
    const id = await asha.client.saveDraft(value);
    cut = { match: /"EmailSubmission\/set"/, after: true };
    // The client asks the server, finds the submission and carries on with it.
    const submission = await asha.client.submitDraft(a, id, 0);
    await asha.client.waitForSubmission(submission.id);
    // Pressing Send again, here or on another device, finds the same one.
    expect((await asha.client.submitDraft(a, id, 0)).id).toBe(submission.id);
    // Another device that still lists the old version is told, and sends nothing.
    await expect(other.client.submitDraft(a, id, 0)).rejects.toMatchObject({ outcome: 'notSent' });
    expect((await other.client.submitDraft(a, submission.draftId, 0)).id).toBe(submission.id);
    await arrives('Only once');
    await new Promise((done) => setTimeout(done, 1000));
    expect((await bikash.client.getThread(b, (await find('inbox', 'Only once', bikash, b)).id)).emails).toHaveLength(1);
    // A late autosave from the open composer must not turn it back into a draft.
    await expect(asha.client.saveDraft({ ...value, id })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('keeps the draft when the send never reaches the server', async () => {
    const id = await asha.client.saveDraft(await draft({ subject: 'Never left' }));
    cut = { match: /"EmailSubmission\/set"/, after: false };
    await expect(asha.client.submitDraft(a, id, 0)).rejects.toMatchObject({ outcome: 'unknown', message: expect.stringContaining('no record') });
    expect([await count('drafts', 'Never left'), await count('sent', 'Never left')]).toEqual([1, 0]);
  });
});

describe('drafts', () => {
  it('lets exactly one of two sessions send a draft, however they arrive together', async () => {
    const tally: number[] = [];
    for (let n = 0; n < 12; n += 1) {
      const subject = `At once ${n}`;
      const id = await asha.client.saveDraft(await draft({ subject }));
      const results = await Promise.allSettled([asha.client.submitDraft(a, id, 60), other.client.submitDraft(a, id, 60)]);
      const winners = results.filter((result) => result.status === 'fulfilled');
      // One submission on the server, whichever session it was.
      const [answer] = await asha.call([['EmailSubmission/query', { accountId: a, filter: { undoStatus: 'pending' } }, 'q']]);
      tally.push((answer?.ids as string[]).length);
      expect(await count('sent', subject)).toBe(1);
      expect(await count('drafts', subject)).toBe(0);
      expect(winners.length).toBeGreaterThan(0);
      const held = (winners[0] as PromiseFulfilledResult<{ id: Id }>).value.id;
      // Both sessions that "won" hold the same submission.
      expect(new Set(winners.map((each) => (each as PromiseFulfilledResult<{ id: Id }>).value.id))).toEqual(new Set([held]));
      const tab = results[0].status === 'fulfilled' ? asha : other;
      await tab.client.cancelSubmission(held);
      await tab.client.discardDraft(a, (winners[0] as PromiseFulfilledResult<{ draftId: Id }>).value.draftId);
    }
    expect(tally).toEqual(Array(12).fill(1));
  });

  it('keeps the old version of a draft when the server refuses the new one', async () => {
    const value = await draft({ subject: 'Survives a refusal', text: 'Still here.' });
    const id = await asha.client.saveDraft(value);
    const broken = { blobId: 'nosuchblob', name: 'gone.txt', type: 'text/plain', size: 1 };
    await expect(asha.client.saveDraft({ ...value, id, text: 'Lost?', attachments: [broken] })).rejects.toMatchObject({ code: 'blob' });
    expect((await asha.client.getDraft(a, id)).text.trimEnd()).toBe('Still here.');
  });

  it('keeps one copy through autosaves, a lost answer and a reload', async () => {
    const attachment = await asha.client.uploadBlob(a, new File(['kept bytes'], 'kept.txt', { type: 'text/plain' }), () => {});
    const value = await draft({ subject: 'Work in progress', attachments: [attachment] });
    let id = await asha.client.saveDraft(value);
    id = await asha.client.saveDraft({ ...value, id, text: 'Two.' });
    cut = { match: /"Email\/set"/, after: true };
    await expect(asha.client.saveDraft({ ...value, id, text: 'Three.' })).rejects.toMatchObject({ code: 'offline' });
    // The composer still holds the old id and the old blob id.
    id = await asha.client.saveDraft({ ...value, id, text: 'Four.' });
    expect(await count('drafts', 'Work in progress')).toBe(1);
    expect(asha.client.draftNotice?.(value.key as string)).toBeNull();

    const reloaded = signing.client();
    await reloaded.signIn(server.accounts.asha);
    const opened = await reloaded.client.getDraft(a, id);
    expect([opened.text.trimEnd(), opened.attachments.map((each) => each.name), opened.to.map((each) => each.email)]).toEqual(['Four.', ['kept.txt'], [them]]);
    await reloaded.client.saveDraft({ ...opened, text: 'Five.' });
    expect(await count('drafts', 'Work in progress')).toBe(1);
  });

  it('does not overwrite a version saved by another session', async () => {
    const value = await draft({ subject: 'Two devices', text: 'Start.' });
    const id = await asha.client.saveDraft(value);
    const opened = await other.client.getDraft(a, id);
    await other.client.saveDraft({ ...opened, text: 'From the other device.' });
    const mine = await asha.client.saveDraft({ ...value, id, text: 'From this one.' });
    expect(asha.client.draftNotice?.(value.key as string)).toContain('separate draft');
    await asha.client.saveDraft({ ...value, id: mine, text: 'From this one, again.' });
    const both = (await list(asha, a, 'drafts')).filter((thread) => thread.subject === 'Two devices');
    const texts = await Promise.all(both.map(async (thread) => (await asha.client.getThread(a, thread.id)).emails.map((email) => email.textBody?.trimEnd())));
    expect(texts.flat().sort()).toEqual(['From the other device.', 'From this one, again.']);
  });

  it('discards every version, and only drafts', async () => {
    const id = await asha.client.saveDraft(await draft({ subject: 'Throw away' }));
    await asha.client.discardDraft(a, id);
    expect(await count('drafts', 'Throw away')).toBe(0);
    const { id: sent, submission } = await send(await draft({ subject: 'Already gone' }));
    await asha.client.waitForSubmission(submission.id);
    await asha.client.discardDraft(a, sent);
    expect(await count('sent', 'Already gone')).toBe(1);
  });

  it('saves a signature and suggests people from earlier mail', async () => {
    const identity = (await asha.client.getAccounts())[0]?.identities[0];
    await asha.client.updateSignature(a, identity?.id as string, 'आशा\nKathmandu');
    expect((await asha.client.getAccounts())[0]?.identities[0]?.signature).toBe('आशा\nKathmandu');
    expect((await asha.client.suggestAddresses(a, 'nabi')).map((each) => each.email)).toContain('nabin@example.org');
    // Someone first written to a moment ago is offered too.
    expect(await asha.client.suggestAddresses(a, 'newcomer')).toEqual([]);
    await asha.client.saveDraft(await draft({ to: to('newcomer@example.test') }));
    expect((await asha.client.suggestAddresses(a, 'newcomer')).map((each) => each.email)).toEqual(['newcomer@example.test']);
    // Only in Junk: not offered.
    expect(await asha.client.suggestAddresses(a, 'prize@')).toEqual([]);
  });
});

describe('actions', () => {
  it('marks, stars, moves through folders, and undoes', async () => {
    const { id: thread } = await find('inbox', 'Re: Roof quote');
    const row = async (mailbox = 'inbox') => (await list(asha, a, mailbox)).find((each) => each.id === thread);
    await asha.client.setKeyword(a, [thread], '$seen', true);
    expect((await row())?.unread).toBe(false);
    await asha.client.setKeyword(a, [thread], '$seen', false);
    expect((await row())?.unread).toBe(true);
    const starred = await asha.client.setKeyword(a, [thread], '$flagged', true);
    expect((await row())?.flagged).toBe(true);
    await asha.client.restore(a, starred);
    expect((await row())?.flagged).toBe(false);

    const archived = await asha.client.moveThreads(a, [thread], 'inbox', 'archive');
    expect(await row()).toBeUndefined();
    // The reply in Sent stays there.
    expect(await row('sent')).toBeDefined();
    await asha.client.restore(a, archived);
    expect((await row())?.messageCount).toBe(3);

    await asha.client.moveThreads(a, [thread], 'inbox', 'junk');
    await asha.client.moveThreads(a, [thread], 'junk', 'trash');
    expect(await row('trash')).toBeDefined();
    await asha.client.moveThreads(a, [thread], 'trash', 'inbox');
    expect(await row()).toBeDefined();
  });

  it('creates a folder, moves several into it, and refuses a duplicate name', async () => {
    const folder = await asha.client.createMailbox(a, 'यात्रा');
    await expect(asha.client.createMailbox(a, 'यात्रा')).rejects.toMatchObject({ message: 'A folder with this name already exists.' });
    const both = [await find('inbox', 'दसैंको भेटघाट'), await find('inbox', 'Both kinds')].map((each) => each.id);
    await asha.client.moveThreads(a, both, 'inbox', folder);
    expect((await list(asha, a, folder)).length).toBe(2);
    expect(await asha.client.queryThreadIds(a, { inMailbox: folder })).toHaveLength(2);
  });

  it('reports which messages could not be changed when another session got there first', async () => {
    const one = (await find('inbox', 'HTML only offer')).id;
    const two = (await find('inbox', 'A long letter')).id;
    await other.client.moveThreads(a, [one], 'inbox', 'archive');
    const partly = await asha.client.moveThreads(a, [one, two], 'inbox', 'trash').then(() => null, (error: unknown) => error);
    expect(partly).toBeInstanceOf(PartialError);
    expect((partly as PartialError).message).toMatch(/1 of 2 messages couldn’t be moved.*somewhere else/);
    await expect(asha.client.moveThreads(a, [one], 'inbox', 'trash')).rejects.toMatchObject({ code: 'conflict' });
    // It stayed where the other session put it.
    expect(await count('archive', 'HTML only offer')).toBe(1);
    // Undo moves back only what is still as it was left.
    await other.client.moveThreads(a, [two], 'trash', 'archive');
    await expect(asha.client.restore(a, (partly as PartialError).undo)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('changed somewhere else') });
    expect(await count('archive', 'A long letter')).toBe(1);
  });

  it('does not destroy what another session took out of Trash', async () => {
    const thread = (await find('archive', 'A long letter')).id;
    await asha.client.moveThreads(a, [thread], 'archive', 'trash');
    await other.client.moveThreads(a, [thread], 'trash', 'inbox');
    expect((await asha.client.trashContents(a, [thread])).emailIds).toEqual([]);
    expect(await count('inbox', 'A long letter')).toBe(1);

    await asha.client.moveThreads(a, [thread], 'inbox', 'trash');
    const counted = await asha.client.trashContents(a, [thread]);
    // Taken out after it was counted: kept. Then thrown away again.
    await other.client.moveThreads(a, [thread], 'trash', 'inbox');
    await expect(asha.client.destroyEmails(a, counted.emailIds)).rejects.toMatchObject({ code: 'conflict' });
    expect(await count('inbox', 'A long letter')).toBe(1);
    await asha.client.moveThreads(a, [thread], 'inbox', 'trash');
    await asha.client.destroyEmails(a, (await asha.client.trashContents(a, [thread])).emailIds);
    expect(await count('trash', 'A long letter')).toBe(0);
    const all = await asha.client.trashContents(a, null);
    // Reaches Trash after the count: stays.
    const late = (await find('inbox', 'Invoice gpj.exe')).id;
    await other.client.moveThreads(a, [late], 'inbox', 'trash');
    await asha.client.destroyEmails(a, all.emailIds);
    expect((await list(asha, a, 'trash')).map((each) => each.id)).toEqual([late]);
    await other.client.moveThreads(a, [late], 'trash', 'inbox');
  });

  it('retries when the mailbox changes between reading and writing', async () => {
    const thread = (await find('inbox', 'Invoice gpj.exe')).id;
    let raced = false;
    const racing = signing.client(async (input, init) => {
      if (!raced && String(init?.body ?? '').includes('"Email/set"')) {
        raced = true;
        await other.client.setKeyword(a, [thread], '$answered', true);
      }
      return signing.request(input, init);
    });
    await racing.signIn(server.accounts.asha);
    await racing.client.setKeyword(a, [thread], '$flagged', true);
    const email = (await racing.client.getThread(a, thread)).emails[0];
    // Both changes are there.
    expect(email?.keywords).toMatchObject({ $flagged: true, $answered: true });
  });
});

describe('while the server is down', () => {
  it('claims nothing, loses nothing, and carries on afterwards', async () => {
    const value = await draft({ subject: 'Written offline' });
    const id = await asha.client.saveDraft(value);
    const thread = (await find('inbox', 'Invoice gpj.exe')).id;
    const held = await asha.client.submitDraft(a, await asha.client.saveDraft(await draft({ subject: 'Held over an outage' })), 2);
    const outcome = asha.client.waitForSubmission(held.id);
    let settled = false;
    void outcome.finally(() => (settled = true)).catch(() => {});
    await server.stop();

    await expect(asha.client.moveThreads(a, [thread], 'inbox', 'trash')).rejects.toMatchObject({ code: 'offline' });
    await expect(asha.client.saveDraft({ ...value, id, text: 'More.' })).rejects.toMatchObject({ code: 'offline' });
    await expect(asha.client.submitDraft(a, id, 0)).rejects.toMatchObject({ code: 'offline' });
    await expect(asha.client.cancelSubmission(held.id)).rejects.toMatchObject({ message: 'The undo wasn’t confirmed. The message may still be sent.' });
    await new Promise((done) => setTimeout(done, 3000));
    expect(settled).toBe(false);

    await server.start();
    await expect(outcome).resolves.toBe('sent');
    await asha.client.saveDraft({ ...value, id, text: 'More.' });
    expect(await count('drafts', 'Written offline')).toBe(1);
    await arrives('Held over an outage');
  });
});

describe('delivery through another server', () => {
  // A stand-in on this machine: nothing leaves it.
  let relayed: Awaited<ReturnType<typeof startRelay>>;
  beforeAll(async () => {
    await server.destroy();
    relayed = await startRelay(12525);
    server = await startStalwart({ port: 18080, publicUrl: 'http://127.0.0.1:18080', redirectUris: [signing.redirect], bulk: 0, webUi: false, relayPort: 12525 });
    asha = signing.client();
    a = await asha.signIn(server.accounts.asha);
    bikash = signing.client();
    b = await bikash.signIn(server.accounts.bikash);
    me = server.accounts.asha.email;
    them = server.accounts.bikash.email;
  });
  afterAll(async () => {
    await relayed.close();
  });

  const outcome = async (...recipients: string[]) => {
    const { submission } = await send(await draft({ subject: `To ${recipients.join()}`, to: to(...recipients) }));
    return asha.client.waitForSubmission(submission.id);
  };

  it('says sent once the next server has taken it', async () => {
    await expect(outcome('a@elsewhere.test')).resolves.toBe('sent');
    expect(relayed.taken.map((each) => each.to.join())).toContain('a@elsewhere.test');
  });

  it('does not say sent while the next server puts it off', async () => {
    const { submission } = await send(await draft({ subject: 'Put off', to: to('later@elsewhere.test') }));
    const waiting = asha.client.waitForSubmission(submission.id);
    const first = await Promise.race([waiting.then(() => 'settled', () => 'settled'), new Promise((done) => setTimeout(() => done('waiting'), 4000))]);
    expect(first).toBe('waiting');
    // It goes on asking until the test server goes.
    waiting.catch(() => {});
  });

  it('reports the next server’s refusal', async () => {
    await expect(outcome('never@elsewhere.test')).rejects.toMatchObject({ outcome: 'notSent', message: expect.stringContaining('no such mailbox') });
  });

  it('answers a Bcc copy from the address it was delivered to', async () => {
    const { submission } = await send(await draft({ subject: 'Quietly to Bikash', to: to(me), bcc: to(them) }));
    await asha.client.waitForSubmission(submission.id);
    await arrives('Quietly to Bikash');
    const thread = await bikash.client.getThread(b, (await find('inbox', 'Quietly to Bikash', bikash, b)).id);
    expect(thread.emails[0]?.deliveredTo?.map((each) => each.email)).toEqual([them]);
  });
});
