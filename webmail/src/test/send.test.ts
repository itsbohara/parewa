import { describe, expect, it } from 'vitest';
import type { Draft } from '../mail/types';
import { fakeJmap } from './fakeJmap';

const draft = (patch: Partial<Draft> = {}): Draft => ({
  id: null, key: crypto.randomUUID(), accountId: 'a', identityId: 'i1', to: [{ name: null, email: 'you@example.test' }], cc: [], bcc: [],
  subject: 'Hello', text: 'Text.', attachments: [], inReplyTo: null, threadId: null, sendError: null, ...patch,
});

const where = (server: ReturnType<typeof fakeJmap>) => [...server.emails.values()].map((email) => Object.keys(email.mailboxIds).join());
const textOf = (email: object) => ((email as { bodyValues?: unknown }).bodyValues as { body: { value: string } }).body.value;

async function saved(patch: Partial<Draft> = {}) {
  const server = fakeJmap();
  const client = server.client();
  const value = draft(patch);
  const id = await client.saveDraft(value);
  return { server, client, value, id };
}

describe('one draft, one message', () => {
  it('sends once when two sessions send the same draft at the same moment', async () => {
    const { server, client, id } = await saved();
    const other = server.client();
    const results = await Promise.allSettled([client.submitDraft('a', id, 10), other.submitDraft('a', id, 10)]);
    expect(server.submissions).toHaveLength(1);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')?.reason).toMatchObject({ outcome: 'notSent' });
    // The loser's copy is gone: one message, in Sent.
    expect(where(server)).toEqual(['sent']);
  });

  it('does not send a draft that another session replaced after it was read', async () => {
    const { server, client, id } = await saved();
    server.before = (method, args) => {
      if (method === 'Email/set' && args.create) server.remove(id);
    };
    await expect(client.submitDraft('a', id, 0)).rejects.toMatchObject({ outcome: 'notSent' });
    expect(server.submissions).toHaveLength(0);
  });

  it('does not submit again a message the server already has, and files it in Sent', async () => {
    const { server, client, id } = await saved();
    server.submit(id, ['you@example.test'], 60);
    const found = await client.submitDraft('a', id, 0);
    expect(found.id).toBe(server.submissions[0]?.id);
    expect(server.submissions).toHaveLength(1);
    expect(where(server)).toEqual(['sent']);
  });

  it('moves an accepted message to Sent when the server did not', async () => {
    const { server, client, id } = await saved();
    server.files = false;
    await client.submitDraft('a', id, 0);
    expect(where(server)).toEqual(['sent']);
  });

  it('neither opens nor saves over an accepted message still filed as a draft', async () => {
    const { server, client, value, id } = await saved();
    server.submit(id, ['you@example.test'], 60);
    await expect(client.saveDraft({ ...value, id, text: 'Changed.' })).rejects.toMatchObject({ code: 'conflict' });
    expect(where(server)).toEqual(['sent']);

    const again = await saved();
    again.server.submit(again.id, ['you@example.test']);
    await expect(again.client.getDraft('a', again.id)).rejects.toMatchObject({ code: 'conflict' });
    expect(where(again.server)).toEqual(['sent']);
  });

  it('asks again when a submission appears between the check and the send', async () => {
    const { server, client, id } = await saved();
    let raced = false;
    server.before = (method, args) => {
      if (method !== 'EmailSubmission/set' || raced) return;
      raced = true;
      server.submit((args.create as { send: { emailId: string } }).send.emailId, ['you@example.test']);
    };
    await client.submitDraft('a', id, 0);
    expect(server.submissions).toHaveLength(1);
  });
});

describe('what became of a message', () => {
  const send = async (delivered: (to: string) => string, hold = 0, to = ['you@example.test']) => {
    const { server, client, id } = await saved({ to: to.map((email) => ({ name: null, email })) });
    server.delivered = delivered;
    const submission = await client.submitDraft('a', id, hold);
    return { server, client, outcome: client.waitForSubmission(submission.id) };
  };

  it('is sent only when every receiving server took it', async () => {
    await expect((await send(() => 'yes')).outcome).resolves.toBe('sent');
    for (const word of ['unknown', 'queued']) await expect((await send(() => word)).outcome).resolves.toBe('accepted');
  });

  it('goes back to Drafts when nobody could be given it', async () => {
    const { server, outcome } = await send(() => 'no');
    await expect(outcome).rejects.toMatchObject({ outcome: 'notSent', message: expect.stringContaining('550') });
    expect(where(server)).toEqual(['drafts']);
  });

  it('names the recipient who was refused when the others got it', async () => {
    const { server, outcome } = await send((to) => (to.startsWith('no') ? 'no' : 'yes'), 0, ['you@example.test', 'nobody@example.test']);
    await expect(outcome).rejects.toMatchObject({ outcome: 'partly', message: expect.stringContaining('nobody@example.test') });
    expect(where(server)).toEqual(['sent']);
  });
});

describe('drafts', () => {
  it('keeps both texts when another session saved in between', async () => {
    const { server, client, value, id } = await saved({ text: 'Start.' });
    const other = server.client();
    await other.saveDraft({ ...(await other.getDraft('a', id)), text: 'Theirs.' });
    await client.saveDraft({ ...value, id, text: 'Mine.' });
    expect(client.draftNotice?.(value.key as string)).toContain('separate draft');
    expect([...server.emails.values()].map(textOf).sort()).toEqual(['Mine.', 'Theirs.']);
  });

  it('discards the copy a failed send left behind, though the screen holds the old id', async () => {
    const { server, client, id } = await saved();
    server.before = (method) => {
      if (method === 'EmailSubmission/set') server.refuse = true;
    };
    await expect(client.submitDraft('a', id, 0)).rejects.toMatchObject({ outcome: 'notSent' });
    expect(where(server)).toEqual(['drafts']);
    await client.discardDraft('a', id);
    expect(where(server)).toEqual([]);
  });

  it('saves over the copy a failed send left, leaving one draft', async () => {
    const { server, client, value, id } = await saved();
    server.refuse = true;
    await expect(client.submitDraft('a', id, 0)).rejects.toMatchObject({ outcome: 'notSent' });
    await client.saveDraft({ ...value, id, text: 'Again.' });
    expect(client.draftNotice?.(value.key as string)).toBeNull();
    expect([...server.emails.values()].map(textOf)).toEqual(['Again.']);
  });

  it('keeps the old version when the server refuses the new one', async () => {
    const { server, client, value, id } = await saved({ text: 'Kept.' });
    const add = server.add;
    server.before = (method, args) => {
      // Refused, as for a full mailbox: nothing is stored.
      if (method === 'Email/set' && args.create) server.add = () => ({ id: undefined }) as never;
    };
    await expect(client.saveDraft({ ...value, id, text: 'Refused.' })).rejects.toBeTruthy();
    server.add = add;
    expect(server.asked.filter(([method, args]) => method === 'Email/set' && args.destroy)).toEqual([]);
    expect(textOf(server.emails.get(id) as object)).toBe('Kept.');
  });

  it('lets two drafts carry the same uploaded file through any number of saves', async () => {
    const server = fakeJmap();
    const client = server.client();
    const file = { blobId: 'upload', name: 'a.txt', type: 'text/plain', size: 3 };
    const blobsSent = () => server.asked.flatMap(([method, args]) => (method === 'Email/set' && args.create ? [(Object.values(args.create)[0] as { attachments?: { blobId: string }[] }).attachments?.[0]?.blobId] : []));
    const one = draft({ attachments: [file] });
    const two = draft({ attachments: [file] });
    await client.saveDraft(one);
    await client.saveDraft(two);
    // The second draft starts from the upload, not from a part of the first one.
    expect(blobsSent()).toEqual(['upload', 'upload']);
    // Taken out, saved and attached again: the part it became is gone by then.
    let id = await client.saveDraft(one);
    id = await client.saveDraft({ ...one, id, attachments: [] });
    await client.saveDraft({ ...one, id });
    expect(blobsSent().at(-1)).toBe('upload');
  });
});
