import { describe, expect, it } from 'vitest';
import { allow } from '../mail/jmap/guard';
import { PartialError } from '../mail/types';
import { fakeJmap } from './fakeJmap';

const setup = () => {
  const server = fakeJmap();
  return { server, client: server.client() };
};

describe('permanent delete', () => {
  it('deletes exactly what was counted, not what arrived afterwards', async () => {
    const { server, client } = setup();
    const old = server.add({ mailboxIds: { trash: true }, threadId: 'x' });
    const counted = await client.trashContents('a', null);
    const reply = server.add({ mailboxIds: { trash: true }, threadId: 'x' });
    const later = server.add({ mailboxIds: { trash: true } });
    await client.destroyEmails('a', counted.emailIds);
    expect(counted).toEqual({ emailIds: [old.id], threadIds: ['x'] });
    expect([...server.emails.keys()]).toEqual([reply.id, later.id]);
  });

  it('counts only the Trash messages of the chosen conversations', async () => {
    const { server, client } = setup();
    const gone = server.add({ mailboxIds: { trash: true }, threadId: 'x' });
    server.add({ mailboxIds: { sent: true }, threadId: 'x' });
    server.add({ mailboxIds: { trash: true } });
    await expect(client.trashContents('a', ['x'])).resolves.toEqual({ emailIds: [gone.id], threadIds: ['x'] });
  });

  it('keeps a message taken out of Trash since, and says so', async () => {
    const { server, client } = setup();
    const gone = server.add({ mailboxIds: { trash: true } });
    const rescued = server.add({ mailboxIds: { trash: true } });
    const counted = await client.trashContents('a', null);
    server.touch(rescued.id, { mailboxIds: { inbox: true } });
    await expect(client.destroyEmails('a', counted.emailIds)).rejects.toThrow(/1 of 2 messages couldn’t be deleted.*kept/);
    expect(server.emails.has(gone.id)).toBe(false);
    expect(server.emails.get(rescued.id)?.mailboxIds).toEqual({ inbox: true });
  });

  it('takes only the Trash label from a message that is filed elsewhere too', async () => {
    const { server, client } = setup();
    const both = server.add({ mailboxIds: { trash: true, archive: true } });
    await client.destroyEmails('a', [both.id]);
    expect(server.emails.get(both.id)?.mailboxIds).toEqual({ archive: true });
  });
});

describe('undo', () => {
  it('does not overwrite a later change', async () => {
    const { server, client } = setup();
    const one = server.add();
    const two = server.add();
    const undo = await client.moveThreads('a', [one.threadId, two.threadId], 'inbox', 'trash');
    server.touch(one.id, { mailboxIds: { archive: true } });
    await expect(client.restore('a', undo)).rejects.toBeInstanceOf(PartialError);
    expect(server.emails.get(one.id)?.mailboxIds).toEqual({ archive: true });
    expect(server.emails.get(two.id)?.mailboxIds).toEqual({ inbox: true });
  });
});

describe('undo of a move out of search results', () => {
  it('does not overwrite a later change either', async () => {
    const { server, client } = setup();
    const one = server.add();
    const two = server.add();
    const undo = await client.moveThreads('a', [one.threadId, two.threadId], null, 'archive');
    server.touch(one.id, { mailboxIds: { junk: true } });
    await expect(client.restore('a', undo)).rejects.toBeInstanceOf(PartialError);
    expect(server.emails.get(one.id)?.mailboxIds).toEqual({ junk: true });
    expect(server.emails.get(two.id)?.mailboxIds).toEqual({ inbox: true });
  });
});

describe('marks and stars', () => {
  it('leave a conversation’s messages in Trash and Junk alone, unless looking there', async () => {
    const { server, client } = setup();
    const [seen, binned, junk] = [{ inbox: true }, { trash: true }, { junk: true }].map((mailboxIds) => server.add({ mailboxIds: mailboxIds as unknown as Record<string, true>, threadId: 'x' }));
    const flagged = () => [seen, binned, junk].map((email) => Boolean(server.emails.get(email?.id ?? '')?.keywords.$flagged));
    await client.setKeyword('a', ['x'], '$flagged', true, 'inbox');
    expect(flagged()).toEqual([true, false, false]);
    await client.setKeyword('a', ['x'], '$flagged', false, null);
    await client.setKeyword('a', ['x'], '$flagged', true, 'trash');
    expect(flagged()).toEqual([false, true, false]);
  });
});

describe('what the guard lets an update do', () => {
  const update = (patch: object) => () => allow('Email/set', { accountId: 'a', update: { e: patch } });

  it('allows single keywords and mailboxes, and replacing all mailboxes', () => {
    for (const patch of [{ 'keywords/$seen': true }, { 'keywords/$flagged': null }, { 'mailboxIds/m': true }, { 'mailboxIds/m': null }, { mailboxIds: { m: true } }]) {
      expect(update(patch), JSON.stringify(patch)).not.toThrow();
    }
  });

  it.each([
    { mailboxIds: {} },
    { mailboxIds: { m: false } },
    { mailboxIds: { 'not an id': true } },
    { keywords: { $seen: true } },
    { 'keywords/$junk': true },
    { 'keywords/$seen': false },
    { 'keywords/$seen/x': true },
    { 'mailboxIds/m': 'yes' },
    { 'mailboxIds/not an id': true },
    { subject: 'x' },
    { 'from/0': true },
  ])('refuses %j', (patch) => {
    expect(update(patch)).toThrow();
  });
});
