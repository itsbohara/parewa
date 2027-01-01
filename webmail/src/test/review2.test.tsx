import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { mail, MailError, SendError, type Account, type Email, type Submission } from '../mail';
import { openComposer, newDraft, replyDraft } from '../state/composer';

const user = userEvent.setup();
const sendKeys = '{Control>}{Enter}{/Control}';

async function inbox() {
  window.location.hash = '#/mail/inbox';
  render(<App />);
  await screen.findByText('Second round of the label sketches');
}

async function compose() {
  await inbox();
  await user.keyboard('c');
  const window = await screen.findByRole('dialog', { name: 'New message' });
  const field = (name: string) => within(window).getByRole('combobox', { name });
  return { window, field, subject: () => within(window).getByLabelText('Subject') };
}

/** A send that waits until the test says how it ends. */
function heldSend() {
  let settle: { resolve: (value: Submission) => void; reject: (error: Error) => void } | null = null;
  const spy = vi.spyOn(mail, 'submitDraft').mockImplementation(() => new Promise<Submission>((resolve, reject) => (settle = { resolve, reject })));
  return {
    spy,
    async end(error?: Error) {
      await waitFor(() => expect(settle).not.toBeNull());
      await act(async () => {
        if (error) settle?.reject(error);
        else settle?.resolve({ id: 'sub', draftId: 'd', accountId: 'family', sendAt: Date.now() + 10_000 });
      });
    },
  };
}

describe('a recipient that is typed and not yet a chip', () => {
  it.each(['To', 'Cc', 'Bcc'])('is sent with Ctrl+Enter from %s', async (name) => {
    const saved = vi.spyOn(mail, 'saveDraft');
    const sent = vi.spyOn(mail, 'submitDraft');
    const { window, field, subject } = await compose();
    await user.click(within(window).getByRole('button', { name: 'Cc, Bcc' }));
    await user.type(field('To'), 'first@example.test,');
    await user.type(subject(), 'Hi');
    await user.type(field(name), `second@example.test${sendKeys}`);
    await waitFor(() => expect(sent).toHaveBeenCalled());
    const draft = saved.mock.calls.at(-1)?.[0];
    expect(draft?.[name.toLowerCase() as 'to'].map((each) => each.email)).toContain('second@example.test');
  });

  it('stops the send when it is not an address', async () => {
    const sent = vi.spyOn(mail, 'submitDraft');
    const { window, field, subject } = await compose();
    await user.click(within(window).getByRole('button', { name: 'Cc, Bcc' }));
    await user.type(field('To'), 'first@example.test,');
    await user.type(subject(), 'Hi');
    await user.type(field('Bcc'), `bika${sendKeys}`);
    expect(await within(window).findByText('“bika” is not a complete email address.')).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it('is kept when Escape closes the window', async () => {
    const saved = vi.spyOn(mail, 'saveDraft');
    const { field } = await compose();
    await user.type(field('To'), 'sam@example.test');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saved.mock.calls.at(-1)?.[0].to.map((each) => each.email)).toEqual(['sam@example.test']);
  });
});

describe('while a message is on its way', () => {
  const ready = async () => {
    const parts = await compose();
    await user.type(parts.field('To'), 'sam@example.test,');
    await user.type(parts.subject(), 'Plans');
    await user.type(within(parts.window).getByRole('textbox', { name: 'Message' }), 'Words to keep. ');
    return parts;
  };

  it('is submitted once however often Send is pressed', async () => {
    const send = heldSend();
    const { window } = await ready();
    await user.keyboard(sendKeys);
    await user.keyboard(sendKeys);
    await user.dblClick(within(window).getByRole('button', { name: 'Send' }));
    await send.end();
    expect(send.spy).toHaveBeenCalledTimes(1);
  });

  it('cannot be discarded', async () => {
    const send = heldSend();
    const { window } = await ready();
    await user.keyboard(sendKeys);
    expect(within(window).getByRole<HTMLButtonElement>('button', { name: 'Discard draft' }).disabled).toBe(true);
    await send.end();
  });

  it('reports a failure after the window is closed, with the way back to the text', async () => {
    const send = heldSend();
    const { window } = await ready();
    await user.keyboard(sendKeys);
    await user.click(within(window).getByRole('button', { name: 'Save and close' }));
    await send.end(new SendError('notSent', 'The server refused it.'));
    expect(await screen.findByText('Not sent. The server refused it.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open draft' }));
    const again = await screen.findByRole('dialog', { name: 'Plans' });
    expect(within(again).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toContain('Words to keep.');
  });

  it('keeps a window reopened from that note until its text is saved', async () => {
    let fail: (error: Error) => void = () => {};
    const save = vi.spyOn(mail, 'saveDraft').mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const { window } = await ready();
    await user.keyboard(sendKeys);
    await user.click(within(window).getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    save.mockRejectedValue(new MailError('offline', 'You’re offline.'));
    await act(async () => fail(new MailError('offline', 'You’re offline.')));
    await user.click(await screen.findByRole('button', { name: 'Open draft' }));
    const again = await screen.findByRole('dialog', { name: 'Plans' });
    await user.click(within(again).getByRole('button', { name: 'Save and close' }));
    expect(await within(again).findByText(/window stays open/)).toBeTruthy();
  });

  it('does not close a newer message when it finishes', async () => {
    const send = heldSend();
    const { window } = await ready();
    await user.keyboard(sendKeys);
    await user.click(within(window).getByRole('button', { name: 'Save and close' }));
    act(() => openComposer(newDraft({ id: 'family', name: '', email: '', domains: [], identities: [] }, { subject: 'The next one' })));
    await send.end();
    expect(screen.getByRole('dialog', { name: 'The next one' })).toBeTruthy();
  });
});

describe('when saving fails', () => {
  const unsaved = async () => {
    vi.spyOn(mail, 'saveDraft').mockRejectedValue(new MailError('offline', 'You’re offline.'));
    const parts = await compose();
    await user.type(parts.subject(), 'Only here');
    return parts;
  };
  const stays = async () => {
    expect(await screen.findByText(/couldn’t be saved, so the window stays open/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Subject').value).toBe('Only here');
  };

  it('stays open on Close and on Escape, until discarded', async () => {
    const { window } = await unsaved();
    await user.click(within(window).getByRole('button', { name: 'Save and close' }));
    await stays();
    await user.click(screen.getByLabelText('Subject'));
    await user.keyboard('{Escape}');
    await stays();
    await user.click(within(window).getByRole('button', { name: 'Discard draft' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is not replaced by another message', async () => {
    await unsaved();
    act(() => openComposer(newDraft({ id: 'family', name: '', email: '', domains: [], identities: [] }, { subject: 'Another' })));
    await stays();
    expect(screen.queryByRole('dialog', { name: 'Another' })).toBeNull();
  });
});

describe('a draft that was changed somewhere else', () => {
  it('is not sent until Send is pressed again', async () => {
    const notice = vi.spyOn(mail, 'saveDraft');
    mail.draftNotice = vi.fn().mockReturnValueOnce('This draft was changed or deleted somewhere else.').mockReturnValue(null);
    const sent = vi.spyOn(mail, 'submitDraft');
    try {
      const { window, field, subject } = await compose();
      await user.type(field('To'), 'sam@example.test,');
      await user.type(subject(), 'Plans');
      await user.keyboard(sendKeys);
      expect(await within(window).findByText(/Not sent\. This draft was changed somewhere else/)).toBeTruthy();
      expect(sent).not.toHaveBeenCalled();
      expect(notice).toHaveBeenCalled();
      await user.click(within(window).getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    } finally {
      delete mail.draftNotice;
    }
  });

  it('that was already sent goes again only as a new message, on request', async () => {
    const saved = vi.spyOn(mail, 'saveDraft').mockRejectedValueOnce(new MailError('conflict', 'This message was already sent from another window or device.'));
    const sent = vi.spyOn(mail, 'submitDraft');
    const { window, field, subject } = await compose();
    await user.type(field('To'), 'sam@example.test,');
    await user.type(subject(), 'Plans');
    await user.keyboard(sendKeys);
    expect(await within(window).findByText(/Not sent\. This message was already sent/)).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>('Subject').value).toBe('Plans');
    await user.click(within(window).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    const [first, second] = [saved.mock.calls[0]?.[0], saved.mock.calls.at(-1)?.[0]];
    expect(second?.id).toBeNull();
    expect(second?.key).not.toBe(first?.key);
  });
});

describe('delivery that is not confirmed', () => {
  it('is not called sent', async () => {
    vi.spyOn(mail, 'waitForSubmission').mockResolvedValue('accepted');
    const { field, subject } = await compose();
    await user.type(field('To'), 'sam@example.test,');
    await user.type(subject(), 'Plans');
    await user.keyboard(sendKeys);
    expect(await screen.findByText(/delivery isn’t confirmed/)).toBeTruthy();
    expect(screen.queryByText('Message sent')).toBeNull();
  });
});

describe('Trash', () => {
  const emptyIt = async () => {
    window.location.hash = '#/mail/trash';
    render(<App />);
    await screen.findByText('Your parcel was delivered');
    await mail.setKeyword('family', ['t-tr-1'], '$seen', false, 'trash');
    await user.click(screen.getByRole('button', { name: 'Unread' }));
    await waitFor(() => expect(screen.queryByText('Opening hours over the holidays')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Empty trash' }));
    return screen.findByRole('dialog', { name: 'Empty trash?' });
  };

  it('counts all of Trash under the Unread filter, and deletes only what it counted', async () => {
    const dialog = await emptyIt();
    expect(dialog.textContent).toContain('everything now in Trash: 2 conversations (2 messages)');
    expect(dialog.textContent).toContain('read messages are included');
    const inbox = await mail.queryThreads('family', { inMailbox: 'inbox' }, 1);
    const late = inbox.threads[0]?.id as string;
    await act(() => mail.moveThreads('family', [late], 'inbox', 'trash'));
    await user.click(within(dialog).getByRole('button', { name: 'Empty trash' }));
    await screen.findByText('Trash emptied');
    expect(await mail.queryThreadIds('family', { inMailbox: 'trash' })).toEqual([late]);
  });

  it('drops a selection when the filter changes, so nothing hidden is deleted with it', async () => {
    window.location.hash = '#/mail/trash';
    render(<App />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select all shown' }));
    expect(screen.getByText('2 selected')).toBeTruthy();
    await user.keyboard('#');
    const dialog = await screen.findByRole('dialog', { name: 'Delete forever?' });
    expect(dialog.textContent).toContain('This deletes 2 conversations (2 messages)');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Clear selection' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all shown' }));
    // The toolbar replaces the filter while something is selected.
    expect(screen.queryByRole('button', { name: 'Unread' })).toBeNull();
  });
});

describe('answering', () => {
  const account: Account = { id: 'a', name: 'Me', email: 'me@example.test', domains: [], identities: [{ id: 'i1', name: 'Me', email: 'me@example.test', signature: '' }, { id: 'i2', name: 'Work', email: 'Work@example.test', signature: '' }] };
  const email = (patch: Partial<Email>): Email => ({
    id: 'e', threadId: 't', mailboxIds: { inbox: true }, keywords: {}, from: [{ name: 'Maya', email: 'maya@example.org' }], to: [], cc: [], bcc: [], subject: 'Hi',
    receivedAt: new Date(0).toISOString(), preview: '', textBody: 'x', htmlBody: null, attachments: [], checks: null, warning: null, subscriptionId: null, encrypted: false, keyLost: false, sendError: null, ...patch,
  });
  const addresses = (...emails: string[]) => emails.map((each) => ({ name: null, email: each }));

  it('goes to Reply-To, shown as the address when it is not the sender', () => {
    const asked = email({ to: addresses('me@example.test', 'sam@example.org'), replyTo: [{ name: 'Maya', email: 'list@example.net' }] });
    for (const kind of ['reply', 'replyAll'] as const) expect(replyDraft(account, asked, kind).to).toEqual([{ name: null, email: 'list@example.net' }]);
    expect(replyDraft(account, asked, 'replyAll').cc.map((each) => each.email)).toEqual(['sam@example.org']);
    expect(replyDraft(account, email({ replyTo: [{ name: 'Maya', email: 'MAYA@example.org' }] }), 'reply').to[0]?.name).toBe('Maya');
  });

  it('leaves yourself out of reply all, whatever the letter case', () => {
    const draft = replyDraft(account, email({ to: addresses('ME@example.test', 'work@EXAMPLE.test', 'sam@example.org') }), 'replyAll');
    expect(draft.cc.map((each) => each.email)).toEqual(['sam@example.org']);
    expect(draft.identityId).toBe('i1');
  });

  it('writes as the address a Bcc copy was delivered to, or the one you wrote as', () => {
    expect(replyDraft(account, email({ to: addresses('sam@example.org'), deliveredTo: addresses('work@example.test') }), 'reply').identityId).toBe('i2');
    expect(replyDraft(account, email({ to: addresses('sam@example.org'), bcc: addresses('work@example.test') }), 'reply').identityId).toBe('i2');
    expect(replyDraft(account, email({ from: addresses('work@example.test'), to: addresses('me@example.test') }), 'reply').identityId).toBe('i2');
  });

  it('says where a reply goes when reading', async () => {
    const real = mail.getThread.bind(mail);
    vi.spyOn(mail, 'getThread').mockImplementation(async (...args) => {
      const thread = await real(...args);
      return { ...thread, emails: thread.emails.map((each) => ({ ...each, replyTo: addresses('elsewhere@example.net') })) };
    });
    window.location.hash = '#/mail/trash/t-tr-1';
    render(<App />);
    expect(await screen.findByText('Replies go to elsewhere@example.net')).toBeTruthy();
  });
});
