import type { MailClient } from '../client';
import {
  MailError,
  SendError,
  shownIn,
  type Alias,
  type Delivery,
  type Email,
  type EmailFilter,
  type EncryptionState,
  type Id,
  type Mailbox,
  type Submission,
  type Thread,
  type ThreadSummary,
  type UndoState,
} from '../types';
import { createAccounts, encryptedWelcome, longEmails, manyEmails, toPreview, type AccountData } from './data';
import { mockImage } from './images';
import { defaultScenario, type Scenario } from './scenario';

/** Obviously fake on purpose: the prototype has no cryptography. */
export const SAMPLE_RECOVERY_KEY = 'SAMPLE-ONLY-NOT-A-REAL-KEY-PIGEON';

const DAY = 86_400_000;
const GB = 1024 ** 3;
const MAX_UPLOAD = 25 * 1024 ** 2;
const ALIAS_LIMIT = 5;

export interface MockControls {
  getScenario(): Scenario;
  setScenario(patch: Partial<Scenario>): void;
  /** Back to the first sample data and the given conditions. */
  reset(scenario?: Scenario): void;
}

interface PendingSubmission extends Submission {
  timer: ReturnType<typeof setTimeout>;
  settle: (how: Delivery) => void;
  fail: (error: MailError) => void;
  done: Promise<Delivery>;
}

const encryptionOff: EncryptionState = { status: 'off', encryptNewMail: false, since: null };

export function createMockMail(options: { latency: number }): { client: MailClient; controls: MockControls } {
  let scenario: Scenario = { ...defaultScenario };
  let accounts: AccountData[] = [];
  let encryption: Record<Id, EncryptionState> = {};
  let version = 0;
  let epoch = 0;
  let counter = 0;
  /** Reads answered before. They are instant next time and still work offline. */
  let warm = new Set<string>();
  let submissions = new Map<Id, PendingSubmission>();
  const cancelled = new Set<Id>();
  const listeners = new Set<() => void>();

  const nextId = (prefix: string): Id => `${prefix}-${++counter}`;

  function changed(): void {
    version += 1;
    listeners.forEach((listener) => listener());
  }

  function dropCaches(): void {
    warm = new Set();
    epoch += 1;
  }

  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  function data(accountId: Id): AccountData {
    const found = accounts.find((entry) => entry.account.id === accountId);
    if (!found) throw new MailError('notFound', 'This account does not exist.');
    return found;
  }

  /** A read: slow the first time, then served from the cache. */
  async function read<T>(key: string, answer: () => T, kind: 'list' | 'other' = 'other'): Promise<T> {
    if (kind === 'list' && scenario.list === 'loading') return new Promise<T>(() => {});
    if (!warm.has(key)) {
      if (options.latency > 0) await wait(options.latency);
      if (scenario.offline && kind === 'list') throw new MailError('offline', 'This was not loaded before you went offline.');
    }
    if (kind === 'list' && scenario.list === 'error') throw new MailError('server', 'The mail server did not answer.');
    const result = answer();
    warm.add(key);
    return result;
  }

  /** A write: applied at once, refused while offline. */
  async function write<T>(apply: () => T): Promise<T> {
    if (scenario.offline) throw new MailError('offline', 'You’re offline.');
    const result = apply();
    changed();
    return result;
  }

  const isLocked = (accountId: Id, email: Email) => email.keyLost || (email.encrypted && encryption[accountId]?.status === 'locked');

  function redact(accountId: Id, email: Email): Email {
    if (!isLocked(accountId, email)) return email;
    return { ...email, textBody: null, htmlBody: null, attachments: [], preview: '' };
  }

  function matches(accountId: Id, email: Email, filter: EmailFilter): boolean {
    const contains = (haystack: string, needle: string) => haystack.toLowerCase().includes(needle.toLowerCase());
    const people = (list: Email['to']) => list.map((address) => `${address.name ?? ''} ${address.email}`).join(' ');
    const visible = redact(accountId, email);
    if (filter.inMailbox ? !email.mailboxIds[filter.inMailbox] : email.mailboxIds.trash || email.mailboxIds.junk) return false;
    if (filter.unread && email.keywords.$seen) return false;
    if (filter.flagged && !email.keywords.$flagged) return false;
    if (filter.hasAttachment && visible.attachments.length === 0) return false;
    if (filter.from && !contains(people(email.from), filter.from)) return false;
    if (filter.to && !contains(people([...email.to, ...email.cc]), filter.to)) return false;
    if (filter.subject && !contains(email.subject, filter.subject)) return false;
    if (filter.text) {
      const body = visible.textBody ?? visible.htmlBody?.replace(/<[^>]+>/g, ' ') ?? '';
      const all = [email.subject, people(email.from), people(email.to), people(email.cc), body, ...visible.attachments.map((a) => a.name)].join(' ');
      if (!filter.text.split(/\s+/).every((word) => contains(all, word))) return false;
    }
    return true;
  }

  function matchingThreadIds(accountId: Id, filter: EmailFilter): Id[] {
    const latest = new Map<Id, string>();
    for (const email of data(accountId).emails) {
      if (Object.keys(email.mailboxIds).length === 0 || !matches(accountId, email, filter)) continue;
      const seen = latest.get(email.threadId);
      if (!seen || email.receivedAt > seen) latest.set(email.threadId, email.receivedAt);
    }
    return [...latest].sort((a, b) => b[1].localeCompare(a[1])).map(([id]) => id);
  }

  /** Emails by thread, oldest first. */
  function threadIndex(accountId: Id): Map<Id, Email[]> {
    const index = new Map<Id, Email[]>();
    for (const email of data(accountId).emails) {
      if (Object.keys(email.mailboxIds).length === 0) continue;
      const list = index.get(email.threadId);
      if (list) list.push(email);
      else index.set(email.threadId, [email]);
    }
    index.forEach((list) => list.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)));
    return index;
  }

  function summarize(accountId: Id, threadId: Id, emails: Email[], inMailbox: Id | undefined): ThreadSummary {
    const inView = inMailbox ? emails.filter((email) => email.mailboxIds[inMailbox]) : emails;
    const last = inView.at(-1) as Email;
    return {
      id: threadId,
      emailIds: emails.map((email) => email.id),
      mailboxIds: Object.assign({}, ...emails.map((email) => email.mailboxIds)) as Record<Id, true>,
      from: last.from,
      to: last.to,
      subject: last.subject,
      preview: isLocked(accountId, last) ? null : last.preview,
      receivedAt: last.receivedAt,
      messageCount: emails.length,
      unread: emails.some((email) => shownIn(email.mailboxIds, inMailbox) && !email.keywords.$seen),
      flagged: emails.some((email) => shownIn(email.mailboxIds, inMailbox) && email.keywords.$flagged),
      hasAttachment: emails.some((email) => redact(accountId, email).attachments.length > 0),
      encrypted: emails.some((email) => email.encrypted),
      draftId: last.keywords.$draft ? last.id : null,
      sendError: last.sendError,
      warning: last.warning?.kind ?? null,
    };
  }

  function update(accountId: Id, pick: (email: Email) => boolean, change: (email: Email) => Partial<Email>): UndoState {
    const entry = data(accountId);
    const previous: UndoState = {};
    entry.emails = entry.emails.map((email) => {
      if (!pick(email)) return email;
      previous[email.id] = { mailboxIds: email.mailboxIds, keywords: email.keywords };
      return { ...email, ...change(email) };
    });
    return previous;
  }

  function setEncryptedSince(accountId: Id, since: string | null): void {
    update(accountId, () => true, (email) => ({
      keyLost: false,
      encrypted: since !== null && email.receivedAt >= since && !email.mailboxIds.sent && !email.mailboxIds.drafts,
    }));
  }

  function applyScenario(previous: Scenario): void {
    const family = data('family');
    const now = Date.now();
    if (scenario.longContent !== previous.longContent) {
      family.emails = family.emails.filter((email) => !email.id.startsWith('long-'));
      family.mailboxes = family.mailboxes.filter((mailbox) => mailbox.id !== 'long');
      if (scenario.longContent) {
        family.emails = [...longEmails(now), ...family.emails];
        family.mailboxes = [...family.mailboxes, { id: 'long', name: 'Correspondence with the Regional Committee for Mountain Footpaths', parentId: null, role: null, sortOrder: 30 }];
      }
    }
    if (scenario.list !== previous.list) {
      family.emails = family.emails.filter((email) => !email.id.startsWith('m-'));
      if (scenario.list === 'large') family.emails = [...family.emails, ...manyEmails(now)];
    }
    if (scenario.encryption !== previous.encryption) {
      const since = new Date(now - 2 * DAY).toISOString();
      const on = scenario.encryption !== 'off';
      encryption = { ...encryption, family: on ? { status: scenario.encryption, encryptNewMail: true, since } : encryptionOff };
      setEncryptedSince('family', on ? since : null);
    }
  }

  function reset(next: Scenario = defaultScenario): void {
    submissions.forEach((submission) => clearTimeout(submission.timer));
    submissions = new Map();
    accounts = createAccounts(Date.now());
    encryption = {};
    scenario = { ...next };
    applyScenario(defaultScenario);
    dropCaches();
    // Starting offline: act as if the inbox and one conversation had been opened before.
    if (scenario.offline) warm = new Set(['query/family/{"inMailbox":"inbox"}', 'thread/family/t-jonas']);
    changed();
  }

  function setScenario(patch: Partial<Scenario>): void {
    const previous = scenario;
    scenario = { ...scenario, ...patch };
    applyScenario(previous);
    // Going offline must keep what was loaded, so only the list states drop caches.
    if (scenario.list !== previous.list) dropCaches();
    changed();
  }

  function finishSubmission(submission: PendingSubmission): void {
    submissions.delete(submission.id);
    const isDraft = (email: Email) => email.id === submission.draftId;
    if (scenario.sendFails || scenario.offline) {
      const message = scenario.offline
        ? 'The connection was lost before the message left.'
        : 'The outgoing mail relay refused the message (mock error 554).';
      update(submission.accountId, isDraft, () => ({ mailboxIds: { drafts: true }, sendError: message }));
      changed();
      submission.fail(new SendError('notSent', message));
      return;
    }
    update(submission.accountId, isDraft, () => ({
      mailboxIds: { sent: true }, keywords: { $seen: true }, sendError: null, receivedAt: new Date().toISOString(),
    }));
    changed();
    submission.settle('sent');
  }

  const client: MailClient = {
    isSample: true,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    getEpoch: () => epoch,
    isOnline: () => !scenario.offline,

    async signIn(email, password) {
      await wait(options.latency * 2);
      if (scenario.offline) throw new MailError('offline', 'You’re offline. Check your connection and try again.');
      if (scenario.wrongPassword || !password || !email.includes('@')) {
        throw new MailError('auth', 'That address and password don’t match. Check both and try again.');
      }
      return accounts.map((entry) => entry.account);
    },
    async signOut() {
      dropCaches();
    },
    getAccounts: () => read('accounts', () => accounts.map((entry) => entry.account)),
    updateSignature: (accountId, identityId, signature) =>
      write(() => {
        const entry = data(accountId);
        const identities = entry.account.identities.map((identity) => (identity.id === identityId ? { ...identity, signature } : identity));
        entry.account = { ...entry.account, identities };
      }),
    getQuota: (accountId) =>
      read(`quota/${accountId}`, () => ({ used: scenario.quotaNearlyFull ? 9.6 * GB : accountId === 'tea' ? 0.7 * GB : 3.1 * GB, hardLimit: 10 * GB })),

    getMailboxes: (accountId) =>
      read(`mailboxes/${accountId}`, () => {
        const entry = data(accountId);
        const threads = threadIndex(accountId);
        return entry.mailboxes.map((mailbox): Mailbox => {
          let totalThreads = 0;
          let unreadThreads = 0;
          if (scenario.list !== 'empty') {
            threads.forEach((emails) => {
              const inside = emails.filter((email) => email.mailboxIds[mailbox.id]);
              if (inside.length > 0) totalThreads += 1;
              if (inside.some((email) => !email.keywords.$seen)) unreadThreads += 1;
            });
          }
          return { ...mailbox, totalThreads, unreadThreads };
        }).sort((a, b) => a.sortOrder - b.sortOrder);
      }),
    createMailbox: (accountId, name) =>
      write(() => {
        const entry = data(accountId);
        if (entry.mailboxes.some((mailbox) => mailbox.name.toLowerCase() === name.toLowerCase())) {
          throw new MailError('server', 'A folder with this name already exists.');
        }
        const id = nextId('folder');
        entry.mailboxes = [...entry.mailboxes, { id, name, parentId: null, role: null, sortOrder: 40 + counter }];
        return id;
      }),

    queryThreads: (accountId, filter, limit) =>
      read(`query/${accountId}/${JSON.stringify(filter)}`, () => {
        if (scenario.list === 'empty') return { threads: [], total: 0 };
        const ids = matchingThreadIds(accountId, filter);
        const index = threadIndex(accountId);
        return {
          total: ids.length,
          threads: ids.slice(0, limit).map((id) => summarize(accountId, id, index.get(id) ?? [], filter.inMailbox)),
        };
      }, 'list'),
    queryThreadIds: (accountId, filter) => read(`ids/${accountId}/${JSON.stringify(filter)}`, () => matchingThreadIds(accountId, filter)),
    getThread: (accountId, threadId) =>
      read(`thread/${accountId}/${threadId}`, (): Thread => {
        const emails = (threadIndex(accountId).get(threadId) ?? []).map((email) => redact(accountId, email));
        const last = emails.at(-1);
        if (!last) throw new MailError('notFound', 'This conversation is no longer here.');
        return {
          id: threadId,
          subject: emails[0]?.subject ?? '',
          mailboxIds: Object.assign({}, ...emails.map((email) => email.mailboxIds)) as Record<Id, true>,
          emails,
          locked: emails.some((email) => isLocked(accountId, email)),
        };
      }, 'list'),
    moveThreads: (accountId, threadIds, from, to) =>
      write(() => {
        const ids = new Set(threadIds);
        const movable = (email: Email) => (from ? email.mailboxIds[from] : !email.mailboxIds.sent && !email.mailboxIds.drafts);
        return update(accountId, (email) => ids.has(email.threadId) && Boolean(movable(email)), () => ({ mailboxIds: { [to]: true } }));
      }),
    setKeyword: (accountId, threadIds, keyword, on, view = null) =>
      write(() => {
        const ids = new Set(threadIds);
        const pick = (email: Email) => ids.has(email.threadId) && shownIn(email.mailboxIds, view) && (on || view === 'sent' || !email.mailboxIds.sent);
        return update(accountId, pick, (email) => {
          const { [keyword]: _removed, ...others } = email.keywords;
          return { keywords: on ? { ...others, [keyword]: true } : others };
        });
      }),
    restore: (accountId, previous) =>
      write(() => void update(accountId, (email) => email.id in previous, (email) => previous[email.id] ?? {})),
    trashContents: (accountId, threadIds) =>
      read(`trash/${accountId}/${version}/${JSON.stringify(threadIds)}`, () => {
        const wanted = threadIds && new Set(threadIds);
        const found = data(accountId).emails.filter((email) => email.mailboxIds.trash && (!wanted || wanted.has(email.threadId)));
        return { emailIds: found.map((email) => email.id), threadIds: [...new Set(found.map((email) => email.threadId))] };
      }),
    destroyEmails: (accountId, emailIds) =>
      write(() => {
        const wanted = new Set(emailIds);
        const entry = data(accountId);
        entry.emails = entry.emails.filter((email) => !wanted.has(email.id) || !email.mailboxIds.trash);
      }),

    loadRemoteImage: mockImage,
    async downloadBlob() {
      await wait(options.latency * 3);
      if (scenario.offline) throw new MailError('offline', 'You’re offline.');
      if (scenario.attachmentErrors) throw new MailError('blob', 'The download stopped.');
    },
    async uploadBlob(_accountId, file, onProgress) {
      if (file.size > MAX_UPLOAD) throw new MailError('tooLarge', 'Larger than the 25 MB limit.');
      for (const ratio of [0.2, 0.45, 0.7, 1]) {
        await wait(options.latency / 2);
        if (scenario.offline) throw new MailError('offline', 'You’re offline.');
        if (scenario.attachmentErrors && ratio > 0.5) throw new MailError('blob', 'The upload stopped.');
        onProgress(ratio);
      }
      return { blobId: nextId('blob'), name: file.name, type: file.type || 'application/octet-stream', size: file.size };
    },

    async suggestAddresses(accountId, text) {
      const needle = text.trim().toLowerCase();
      if (!needle) return [];
      const found = new Map<string, Email['from'][number]>();
      for (const email of data(accountId).emails) {
        if (email.mailboxIds.junk || email.subscriptionId || email.warning) continue;
        for (const address of [...email.from, ...email.to]) {
          if (`${address.name ?? ''} ${address.email}`.toLowerCase().includes(needle)) found.set(address.email, address);
        }
        if (found.size >= 5) break;
      }
      return [...found.values()].slice(0, 5);
    },
    getDraft: (accountId, draftId) =>
      read(`draft/${draftId}`, () => {
        const entry = data(accountId);
        const email = entry.emails.find((candidate) => candidate.id === draftId);
        if (!email) throw new MailError('notFound', 'This draft is no longer here.');
        const sender = email.from[0]?.email;
        const identity = entry.account.identities.find((candidate) => candidate.email === sender) ?? entry.account.identities[0];
        return {
          id: email.id, accountId, identityId: identity?.id ?? '', to: email.to, cc: email.cc, bcc: email.bcc, subject: email.subject,
          text: email.textBody ?? '', attachments: email.attachments, inReplyTo: null, threadId: email.threadId, sendError: email.sendError,
        };
      }),
    saveDraft: (draft) =>
      write(() => {
        const entry = data(draft.accountId);
        const identity = entry.account.identities.find((candidate) => candidate.id === draft.identityId);
        const id = draft.id ?? nextId('draft');
        const email: Email = {
          id, threadId: draft.threadId ?? `t-${id}`, mailboxIds: { drafts: true }, keywords: { $draft: true, $seen: true },
          from: identity ? [{ name: identity.name, email: identity.email }] : [], to: draft.to, cc: draft.cc, bcc: draft.bcc,
          subject: draft.subject, receivedAt: new Date().toISOString(), preview: toPreview(draft.text), textBody: draft.text, htmlBody: null,
          attachments: draft.attachments, checks: null, warning: null, subscriptionId: null, encrypted: false, keyLost: false, sendError: draft.sendError,
        };
        // The From address can move a draft to another account.
        accounts.forEach((other) => {
          other.emails = other.emails.filter((candidate) => candidate.id !== id);
        });
        entry.emails = [email, ...entry.emails];
        return id;
      }),
    discardDraft: (accountId, draftId) =>
      write(() => {
        const entry = data(accountId);
        entry.emails = entry.emails.filter((email) => email.id !== draftId);
      }),
    submitDraft: (accountId, draftId, holdSeconds) =>
      write(() => {
        // Held messages are in no mailbox until they leave.
        update(accountId, (email) => email.id === draftId, () => ({ mailboxIds: {}, sendError: null }));
        let settle: PendingSubmission['settle'] = () => {};
        let fail: PendingSubmission['fail'] = () => {};
        const done = new Promise<Delivery>((resolve, reject) => {
          settle = resolve;
          fail = reject;
        });
        done.catch(() => {});
        const submission: PendingSubmission = {
          id: nextId('submission'), draftId, accountId, sendAt: Date.now() + holdSeconds * 1000, settle, fail, done,
          timer: setTimeout(() => finishSubmission(submission), holdSeconds * 1000),
        };
        submissions.set(submission.id, submission);
        return { id: submission.id, draftId, accountId, sendAt: submission.sendAt };
      }),
    async cancelSubmission(submissionId) {
      const submission = submissions.get(submissionId);
      if (!submission) throw new MailError('notFound', 'The message has already left.');
      clearTimeout(submission.timer);
      submissions.delete(submissionId);
      cancelled.add(submissionId);
      update(submission.accountId, (email) => email.id === submission.draftId, () => ({ mailboxIds: { drafts: true } }));
      changed();
      submission.settle('cancelled');
    },
    recoverSubmissions: async () => [],
    waitForSubmission: (submissionId) => submissions.get(submissionId)?.done ?? Promise.resolve(cancelled.has(submissionId) ? 'cancelled' : 'sent'),

    getSubscriptions: (accountId) =>
      read(`subscriptions/${accountId}`, () => {
        if (scenario.list === 'empty') return [];
        const entry = data(accountId);
        return entry.subscriptions.map((subscription) => {
          const issues = entry.emails
            .filter((email) => email.subscriptionId === subscription.id && email.mailboxIds.newsletters)
            .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
          return {
            ...subscription, issueCount: issues.length, latestThreadId: issues[0]?.threadId ?? null,
            latestSubject: issues[0]?.subject ?? null, lastReceivedAt: issues[0]?.receivedAt ?? null,
          };
        });
      }, 'list'),
    unsubscribeAndBlock: (accountId, subscriptionId) => write(() => setSubscription(accountId, subscriptionId, 'blocked')),
    unblock: (accountId, subscriptionId) => write(() => setSubscription(accountId, subscriptionId, 'active')),

    getAliases: (accountId) =>
      read(`aliases/${accountId}`, () => ({ aliases: scenario.list === 'empty' ? [] : data(accountId).aliases, limit: ALIAS_LIMIT }), 'list'),
    createAlias: (accountId, label) =>
      write(() => {
        const entry = data(accountId);
        if (entry.aliases.length >= ALIAS_LIMIT) throw new MailError('limit', `You have used all ${ALIAS_LIMIT} aliases. Delete one first.`);
        const words = ['amber', 'copper', 'silent', 'misty', 'river', 'cedar', 'lantern', 'harbour'];
        const pick = () => words[Math.floor(Math.random() * words.length)] ?? 'river';
        const domain = entry.account.email.split('@')[1] ?? '';
        const alias: Alias = {
          id: nextId('alias'), email: `${pick()}-${pick()}-${10 + (counter % 90)}@${domain}`, label, enabled: true,
          createdAt: new Date().toISOString(), lastMessageAt: null, received: 0,
        };
        entry.aliases = [alias, ...entry.aliases];
        return alias;
      }),
    setAliasEnabled: (accountId, aliasId, enabled) =>
      write(() => {
        const entry = data(accountId);
        entry.aliases = entry.aliases.map((alias) => (alias.id === aliasId ? { ...alias, enabled } : alias));
      }),
    deleteAlias: (accountId, aliasId) =>
      write(() => {
        const entry = data(accountId);
        entry.aliases = entry.aliases.filter((alias) => alias.id !== aliasId);
      }),

    getEncryption: (accountId) => read(`encryption/${accountId}`, () => encryption[accountId] ?? encryptionOff),
    prepareEncryption: async () => {
      await wait(options.latency);
      if (scenario.offline) throw new MailError('offline', 'You’re offline. Setup needs a connection.');
      return SAMPLE_RECOVERY_KEY;
    },
    enableEncryption: (accountId) =>
      write(() => {
        const now = Date.now();
        const entry = data(accountId);
        encryption = { ...encryption, [accountId]: { status: 'unlocked', encryptNewMail: true, since: new Date(now).toISOString() } };
        const owner = entry.account.identities[0];
        entry.emails = [encryptedWelcome(now, { name: owner?.name ?? null, email: entry.account.email }), ...entry.emails];
      }),
    async unlock(accountId, secret) {
      await wait(options.latency * 2);
      if (scenario.wrongPassword || !secret.trim()) {
        throw new MailError('passphrase', 'That didn’t unlock the mailbox. Check it and try again.');
      }
      setEncryptionStatus(accountId, 'unlocked');
    },
    async lock(accountId) {
      setEncryptionStatus(accountId, 'locked');
    },
    stopEncrypting: (accountId) =>
      write(() => {
        encryption = { ...encryption, [accountId]: { ...(encryption[accountId] ?? encryptionOff), encryptNewMail: false } };
      }),
    replaceLostKey: (accountId) =>
      write(() => {
        update(accountId, (email) => email.encrypted, () => ({ keyLost: true }));
        encryption = { ...encryption, [accountId]: encryptionOff };
      }),
  };

  function setSubscription(accountId: Id, subscriptionId: Id, state: 'active' | 'blocked'): void {
    const entry = data(accountId);
    entry.subscriptions = entry.subscriptions.map((item) => (item.id === subscriptionId ? { ...item, state } : item));
  }

  function setEncryptionStatus(accountId: Id, status: 'locked' | 'unlocked'): void {
    encryption = { ...encryption, [accountId]: { ...(encryption[accountId] ?? encryptionOff), status } };
    changed();
  }

  reset();
  return { client, controls: { getScenario: () => scenario, setScenario, reset } };
}
