import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { backend } from '../backend/jmap';
import { MessageBody } from '../components/MessageBody';
import { Toasts } from '../components/Toasts';
import { mail, MailError, SendError, type Delivery } from '../mail';
import { readHtml } from '../mail/jmap/htmlText';
import { email, mailboxes } from '../mail/jmap/parse';
import { followSubmission } from '../state/composer';
import { sessionStore } from '../state/session';
import { showToast } from '../state/toasts';

const noIds = mailboxes([]).ids;
const htmlEmail = (html: string) => email({ id: 'e', textBody: [{ partId: '1', type: 'text/html' }], bodyValues: { 1: { value: html } } }, noIds);

describe('text taken from broken HTML', () => {
  it.each([
    ['a<!-->visible', 'avisible'],
    ['<!--->visible', 'visible'],
    ['<p hidden>x<div>Real body</div>', 'Real body'],
    ['<head><meta charset="utf-8"><title>t</title><p>Body', 'Body'],
    ['<head><style>p{}</style>\n Just words', 'Just words'],
    ['<svg><style/></svg>Real', 'Real'],
  ])('keeps the text of %j', (html, text) => {
    expect(readHtml(html).text).toBe(text);
  });

  it('says when text may have gone, and is never silently blank', () => {
    for (const html of ['seen<!-- never closed', 'seen<style>p{}', 'seen<a title="', '<div hidden>all of it']) {
      expect(htmlEmail(html).textMayBeMissing, html).toBe(true);
    }
    expect(htmlEmail('<p>Whole.</p>').textMayBeMissing).toBe(false);
  });

  it('stays linear on the new paths', () => {
    const start = performance.now();
    for (const piece of ['<head>', '<p hidden><div>', '<svg><style/>', '<!-->', '<head> x']) readHtml(piece.repeat(40_000));
    expect(performance.now() - start).toBeLessThan(2000);
  }, 60_000);
});

describe('other review follow-ups', () => {
  it('writes a very long non-Latin address as codes instead of converting it', () => {
    const start = performance.now();
    const { container } = render(<MessageBody email={{ ...htmlEmail(''), textBody: `https://${'\u0430'.repeat(100_000)}.example/x` }} showImages={false} />);
    expect(performance.now() - start).toBeLessThan(2000);
    const shown = container.querySelector('bdi')?.textContent ?? '';
    expect(shown.startsWith('https://%D0%B0')).toBe(true);
    expect(shown).not.toContain('\u0430');
  });

  it('shows identical files under both names, and HTML that sits between plain text', () => {
    const file = (partId: string, name: string) => ({ partId, blobId: 'same', type: 'text/csv', name, size: 3 });
    expect(email({ attachments: [file('2', 'a.csv'), file('3', 'b.csv')] }, noIds).attachments.map((each) => each.name)).toEqual(['a.csv', 'b.csv']);

    const parts = [{ partId: '1', type: 'text/plain' }, { partId: '2', blobId: 'h', type: 'text/html', size: 9 }, { partId: '3', type: 'text/plain' }];
    expect(email({ textBody: parts, htmlBody: parts }, noIds).attachments.map((each) => each.name)).toEqual(['part.html']);
    // The other version of the same text is not a file.
    expect(email({ textBody: [parts[0]], htmlBody: [parts[1]] }, noIds).attachments).toEqual([]);
  });

  it('drops the session in a duplicated tab', async () => {
    sessionStorage.setItem('parewa.oauth', JSON.stringify({ refreshToken: 'copied' }));
    sessionStorage.setItem('parewa.tab', 'first-tab');
    // The first tab still holds its lock.
    const locks = { request: async (name: string, _options: unknown, run: (lock: object | null) => unknown) => run(name.endsWith('first-tab') ? null : {}) };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
    try {
      await backend.boot();
      expect(sessionStorage.getItem('parewa.oauth')).toBeNull();
      expect(sessionStore.get().signedIn).toBe(false);
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });
});

describe('what the screen says about a send', () => {
  const submission = (id: string, ms = 60_000) => ({ id, draftId: 'd', accountId: 'family', sendAt: Date.now() + ms });
  const never = () => new Promise<Delivery>(() => {});

  it('keeps saying Sending until the server answers, whatever else is shown', async () => {
    vi.spyOn(mail, 'waitForSubmission').mockImplementation(never);
    render(<Toasts />);
    followSubmission(submission('s1', 0));
    for (let n = 0; n < 5; n += 1) showToast({ message: `Note ${n}` });
    await screen.findByText('Sending');
    expect(screen.queryByText('Message sent')).toBeNull();
  });

  it.each([
    [new SendError('unknown', 'The connection dropped.'), 'The connection dropped.'],
    [new SendError('notSent', 'The server refused it.'), 'Not sent. The server refused it. The message is in Drafts.'],
    [new MailError('server', 'Busy.'), 'It isn’t confirmed that the message was sent. Busy. Check Sent and Drafts.'],
  ])('reports %o as it is', async (error, text) => {
    vi.spyOn(mail, 'waitForSubmission').mockRejectedValue(error);
    render(<Toasts />);
    followSubmission(submission(`s-${text}`));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText('Message sent')).toBeNull();
  });

  it('does not claim an undo the server did not confirm, and offers it again', async () => {
    vi.spyOn(mail, 'waitForSubmission').mockImplementation(never);
    vi.spyOn(mail, 'cancelSubmission').mockRejectedValue(new MailError('offline', 'The undo wasn’t confirmed. The message may still be sent.'));
    render(<Toasts />);
    followSubmission(submission('s9'));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('The undo wasn’t confirmed. The message may still be sent.')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy());
  });
});
