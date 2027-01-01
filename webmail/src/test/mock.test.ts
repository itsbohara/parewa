import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Draft } from '../mail';
import { createMockMail } from '../mail/mock/client';
import { defaultScenario, formatScenario, parseScenario, type Scenario } from '../mail/mock/scenario';
import { buildFrame } from '../components/MessageBody';
import { parseRoute, href, type Route } from '../state/router';
import { parseSearch } from '../state/search';

const start = (patch: Partial<Scenario> = {}) => {
  const mock = createMockMail({ latency: 0 });
  mock.controls.reset({ ...defaultScenario, ...patch });
  return mock;
};
const draft: Draft = {
  id: null, accountId: 'family', identityId: 'i-main', to: [{ name: 'Sam', email: 'sam@okafor.example' }], cc: [], bcc: [],
  subject: 'Hello', text: 'Hi Sam', attachments: [], inReplyTo: null, threadId: null, sendError: null,
};
const idsIn = async (client: ReturnType<typeof start>['client'], inMailbox: string) =>
  (await client.queryThreads('family', { inMailbox }, 100)).threads.map((thread) => thread.id);

afterEach(() => void vi.useRealTimers());

describe('mock mail', () => {
  it('sends only after the undo time, and undo puts the draft back', async () => {
    vi.useFakeTimers();
    const { client } = start();
    const id = await client.saveDraft(draft);
    const first = await client.submitDraft('family', id, 10);
    await vi.advanceTimersByTimeAsync(9_900);
    expect(await idsIn(client, 'sent')).not.toContain(`t-${id}`);
    await client.cancelSubmission(first.id);
    expect(await client.waitForSubmission(first.id)).toBe('cancelled');
    expect(await idsIn(client, 'drafts')).toContain(`t-${id}`);

    const second = await client.submitDraft('family', id, 10);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await idsIn(client, 'sent')).toContain(`t-${id}`);
    await expect(client.cancelSubmission(second.id)).rejects.toMatchObject({ code: 'notFound' });
  });

  it('returns a refused message to Drafts with the reason', async () => {
    vi.useFakeTimers();
    const { client } = start({ sendFails: true });
    const id = await client.saveDraft(draft);
    const outcome = expect(client.waitForSubmission((await client.submitDraft('family', id, 5)).id)).rejects.toMatchObject({ code: 'send' });
    await vi.advanceTimersByTimeAsync(5_000);
    await outcome;
    expect((await client.getDraft('family', id)).sendError).toMatch(/refused/);
    expect(await idsIn(client, 'sent')).not.toContain(`t-${id}`);
  });

  it('while locked, gives headers but no text, preview, attachments or body search', async () => {
    const { client } = start({ encryption: 'locked' });
    const row = (await client.queryThreads('family', { inMailbox: 'inbox' }, 100)).threads.find((thread) => thread.id === 't-jonas');
    expect(row).toMatchObject({ subject: 'Second round of the label sketches', preview: null, hasAttachment: false });
    const thread = await client.getThread('family', 't-jonas');
    expect(thread.locked).toBe(true);
    expect(thread.emails[0]).toMatchObject({ textBody: null, htmlBody: null, attachments: [], preview: '' });
    expect((await client.queryThreads('family', { text: 'mountain' }, 100)).total).toBe(0);
    await client.unlock('family', 'anything');
    expect((await client.queryThreads('family', { text: 'mountain' }, 100)).total).toBe(1);
  });

  it('keeps mail from a lost key unreadable after the key is replaced', async () => {
    const { client } = start({ encryption: 'locked' });
    await client.replaceLostKey('family');
    expect((await client.getEncryption('family')).status).toBe('off');
    expect((await client.getThread('family', 't-jonas')).emails[0]).toMatchObject({ keyLost: true, textBody: null });
  });

  it('refuses changes offline and changes nothing', async () => {
    const { client, controls } = start();
    const before = await idsIn(client, 'inbox');
    controls.setScenario({ offline: true });
    await expect(client.moveThreads('family', ['t-jonas'], 'inbox', 'trash')).rejects.toMatchObject({ code: 'offline' });
    expect(await idsIn(client, 'inbox')).toEqual(before);
  });

  it('keeps sent replies in Sent when a conversation is archived, and restores on undo', async () => {
    const { client } = start();
    const undo = await client.moveThreads('family', ['tihar'], 'inbox', 'archive');
    expect(await idsIn(client, 'inbox')).not.toContain('tihar');
    expect(await idsIn(client, 'sent')).toContain('tihar');
    await client.restore('family', undo);
    expect(await idsIn(client, 'inbox')).toContain('tihar');
  });

  it('stops at the alias limit', async () => {
    const { client } = start();
    await client.createAlias('family', 'One');
    await client.createAlias('family', 'Two');
    await expect(client.createAlias('family', 'Three')).rejects.toMatchObject({ code: 'limit' });
  });
});

describe('message frame', () => {
  const html = '<script>x()</script><a href="https://a.example" onclick="x()">a</a><img src="https://t.example/p.gif" onerror="x()">';
  it('has no scripts, handlers or remote addresses, with images blocked or loaded', () => {
    for (const shown of [false, true]) {
      const page = buildFrame(html, shown);
      expect(page).not.toMatch(/<script|onclick|onerror|t\.example/);
      expect(page).toContain("default-src 'none'");
    }
  });
});

describe('addresses in the URL', () => {
  it('survive a round trip', () => {
    const routes: Route[] = [
      { name: 'mailbox', mailboxId: 'inbox', threadId: 't-1' },
      { name: 'search', query: 'from:"Asha T" 50%/half', threadId: null },
      { name: 'settings', section: 'encryption' },
    ];
    routes.forEach((route) => expect(parseRoute(href(route))).toEqual(route));
    expect(formatScenario(parseScenario('locked,offline,nonsense'))).toBe('locked,offline');
  });
  it('reads search operators', () => {
    expect(parseSearch('from:"Asha Tamang" has:attachment roof is:odd')).toEqual({ from: 'Asha Tamang', hasAttachment: true, text: 'roof is:odd' });
  });
});
