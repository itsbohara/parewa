import { mail, SendError, type Account, type Draft, type Email, type Id, type Submission } from '../mail';
import { displayName, longDate } from './format';
import { toMailError } from './resource';
import { createStore } from './store';
import { dismissToast, showToast } from './toasts';
import { prefsStore } from './prefs';

export interface ComposerState {
  /** New for each opened message, so the form starts fresh. */
  key: number;
  draft: Draft;
  size: 'open' | 'minimized' | 'large';
}

export const composerStore = createStore<ComposerState | null>(null);
let lastKey = 0;

export const openComposer = (draft: Draft) => composerStore.set({ key: ++lastKey, draft, size: 'open' });
export const closeComposer = () => composerStore.set(null);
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
  const own = new Set(account.identities.map((identity) => identity.email));
  const addressed = [...email.to, ...email.cc];
  const identityId = account.identities.find((identity) => addressed.some((address) => address.email === identity.email))?.id;
  const isOwn = own.has(email.from[0]?.email ?? '');
  const quote = plainText(email).split('\n').map((line) => `> ${line}`).join('\n');
  if (kind === 'forward') {
    return newDraft(account, {
      identityId, subject: prefixed('Fwd', email.subject), attachments: email.attachments, inReplyTo: email.id,
      text: `\n\nForwarded message\nFrom: ${displayName(email.from[0])} <${email.from[0]?.email ?? ''}>\nDate: ${longDate(email.receivedAt)}\nSubject: ${email.subject}\n\n${plainText(email)}`,
    });
  }
  const to = isOwn ? email.to : email.from;
  const others = addressed.filter((address) => !own.has(address.email) && !to.some((main) => main.email === address.email));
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
      if (sent) showToast({ message: 'Message sent' });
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
