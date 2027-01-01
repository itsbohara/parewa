import { mail, SendError, type Account, type Draft, type Email, type EmailAddress, type Id, type Submission } from '../mail';
import { displayName, longDate } from './format';
import { toMailError } from './resource';
import { navigate } from './router';
import { createStore } from './store';
import { dismissToast, showToast } from './toasts';
import { prefsStore } from './prefs';

export interface ComposerState {
  /** New for each opened message, so the form starts fresh. */
  key: number;
  draft: Draft;
  size: 'open' | 'minimized' | 'large';
  /** Opened with words the server doesn't have, so closing must save them first. */
  unsaved: boolean;
}

export const composerStore = createStore<ComposerState | null>(null);
let lastKey = 0;

/** True when the open window has nothing to lose, or has saved it; false when it has to stay. */
type Leave = () => boolean | Promise<boolean>;
let leaving: Leave | null = null;
export function guardComposer(leave: Leave): () => void {
  leaving = leave;
  return () => {
    if (leaving === leave) leaving = null;
  };
}

/** Replaces the open window only once its words are safe. */
export function openComposer(draft: Draft, unsaved = false): void {
  const open = () => composerStore.set({ key: ++lastKey, draft, size: 'open', unsaved });
  const may = composerStore.get() && leaving ? leaving() : true;
  if (may === true) open();
  else if (may) void may.then((left) => left && open());
}
/** With a key, closes that window only: a send that finishes late leaves a newer one alone. */
export const closeComposer = (key?: number) => composerStore.set((state) => (key === undefined || state?.key === key ? null : state));
export const resizeComposer = (size: ComposerState['size']) => composerStore.set((state) => state && { ...state, size });

export function newDraft(account: Account, patch: Partial<Draft> = {}): Draft {
  const identity = account.identities.find((candidate) => candidate.id === patch.identityId) ?? account.identities[0];
  return {
    id: null, accountId: account.id, to: [], cc: [], bcc: [], subject: '', attachments: [],
    inReplyTo: null, threadId: null, sendError: null, key: crypto.randomUUID(), ...patch, identityId: identity?.id ?? '',
    text: `\n\n${identity?.signature ?? ''}${patch.text ?? ''}`,
  };
}

const prefixed = (prefix: string, subject: string) => (new RegExp(`^${prefix}:`, 'i').test(subject) ? subject : `${prefix}: ${subject}`);

function plainText(email: Email): string {
  if (email.textBody !== null) return email.textBody;
  const page = new DOMParser().parseFromString(email.htmlBody ?? '', 'text/html');
  // Line by line: a pattern like `\s*\n\s*` takes quadratic time on a long run of spaces.
  return (page.body.textContent ?? '').replace(/[ \t]+/g, ' ').split('\n').map((line) => line.trim()).filter(Boolean).join('\n');
}

export function replyDraft(account: Account, email: Email, kind: 'reply' | 'replyAll' | 'forward'): Draft {
  // Addresses are compared without case, as mail servers do in practice.
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const mine = (address: EmailAddress) => account.identities.find((identity) => same(identity.email, address.email));
  const addressed = [...email.to, ...email.cc];
  const sender = email.from[0];
  const isOwn = Boolean(sender && mine(sender));
  // Your own message is answered as whoever wrote it; others as whoever it reached, by Bcc too.
  const identityId = (isOwn ? email.from : [...addressed, ...email.bcc, ...(email.deliveredTo ?? [])]).map(mine).find(Boolean)?.id;
  const quote = plainText(email).split('\n').map((line) => `> ${line}`).join('\n');
  if (kind === 'forward') {
    return newDraft(account, {
      identityId, subject: prefixed('Fwd', email.subject), attachments: email.attachments, inReplyTo: email.id,
      text: `\n\nForwarded message\nFrom: ${displayName(email.from[0])} <${email.from[0]?.email ?? ''}>\nDate: ${longDate(email.receivedAt)}\nSubject: ${email.subject}\n\n${plainText(email)}`,
    });
  }
  // A Reply-To that is not the sender is shown as its address: a name could pass for the sender's.
  const asked = (email.replyTo ?? []).map((address) => (sender && same(address.email, sender.email) ? address : { name: null, email: address.email }));
  const to = isOwn ? email.to : asked.length > 0 ? asked : email.from;
  const others = addressed.filter((address, at) => !mine(address) && !to.some((main) => same(main.email, address.email)) && addressed.findIndex((each) => same(each.email, address.email)) === at);
  return newDraft(account, {
    identityId, to, cc: kind === 'replyAll' ? others : [], subject: prefixed('Re', email.subject), inReplyTo: email.id, threadId: email.threadId,
    text: `\n\nOn ${longDate(email.receivedAt)}, ${displayName(email.from[0])} wrote:\n${quote}`,
  });
}

export async function openDraft(accountId: Id, draftId: Id): Promise<void> {
  try {
    openComposer(await mail.getDraft(accountId, draftId));
  } catch (error) {
    showToast({ message: toMailError(error).message, tone: 'error' });
  }
}

/** Hands a saved draft to the server and offers Undo while the server holds it. */
export async function sendDraft(accountId: Id, draftId: Id): Promise<void> {
  followSubmission(await mail.submitDraft(accountId, draftId, prefsStore.get().undoSeconds));
}

const followed = new Set<Id>();

/** Says "Sending" until the server says what became of the message, and nothing it hasn't said. */
export function followSubmission(submission: Submission): void {
  const { id, accountId, draftId, sendAt } = submission;
  if (followed.has(id)) return;
  followed.add(id);
  let toast = 0;
  let over = false;
  const openAction = { label: 'Open draft', run: () => void openDraft(accountId, draftId) };
  const sending = () => {
    toast = showToast({
      message: 'Sending',
      until: sendAt,
      sticky: true,
      action: {
        label: 'Undo',
        run: () => {
          mail.cancelSubmission(id).then(
            () => openDraft(accountId, draftId),
            (error: unknown) => {
              showToast({ message: toMailError(error).message, tone: 'error' });
              // Not confirmed and still in time: Undo can be tried again.
              if (!over && toMailError(error).code === 'offline' && Date.now() < sendAt) sending();
            },
          );
        },
      },
    });
  };
  const done = () => {
    over = true;
    followed.delete(id);
    dismissToast(toast);
  };
  sending();
  mail.waitForSubmission(id).then(
    (sent) => {
      done();
      if (sent === 'sent') showToast({ message: 'Message sent' });
      // The server has it, which is not the same as it having arrived.
      else if (sent === 'accepted') showToast({ message: 'Your server accepted the message, but delivery isn’t confirmed. A copy is in Sent.', action: { label: 'Open Sent', run: () => navigate({ name: 'mailbox', mailboxId: 'sent', threadId: null }) } });
    },
    (error: unknown) => {
      done();
      const { message } = toMailError(error);
      const outcome = error instanceof SendError ? error.outcome : null;
      if (outcome === 'notSent') showToast({ message: `Not sent. ${message} The message is in Drafts.`, tone: 'error', action: openAction });
      else if (outcome) showToast({ message, tone: 'error' });
      else showToast({ message: `It isn’t confirmed that the message was sent. ${message} Check Sent and Drafts.`, tone: 'error' });
    },
  );
}
