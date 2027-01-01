/**
 * Mail types. Names and shapes follow JMAP (RFC 8620, RFC 8621, RFC 9425) where JMAP
 * has the concept, so a JMAP client can fill them without the screens changing.
 */
export type Id = string;

export interface EmailAddress {
  name: string | null;
  email: string;
}

export type MailboxRole = 'inbox' | 'archive' | 'drafts' | 'sent' | 'junk' | 'trash';

export interface Mailbox {
  id: Id;
  name: string;
  parentId: Id | null;
  role: MailboxRole | null;
  sortOrder: number;
  totalThreads: number;
  unreadThreads: number;
}

export type Keyword = '$seen' | '$flagged' | '$draft' | '$answered' | '$forwarded';

export interface Attachment {
  blobId: Id;
  name: string;
  type: string;
  size: number;
}

export type CheckResult = 'pass' | 'fail' | 'none';

/** Read from the `Authentication-Results` header the server adds. */
export interface SenderChecks {
  spf: CheckResult;
  dkim: CheckResult;
  dmarc: CheckResult;
}

export interface Warning {
  kind: 'phishing' | 'spam';
  reasons: string[];
}

export interface Email {
  id: Id;
  threadId: Id;
  mailboxIds: Record<Id, true>;
  keywords: Partial<Record<Keyword, true>>;
  from: EmailAddress[];
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  receivedAt: string;
  preview: string;
  textBody: string | null;
  htmlBody: string | null;
  attachments: Attachment[];
  /** The sender wrote HTML only; `textBody` is the text taken out of it. */
  htmlOnly?: boolean;
  /** The text was too long to fetch whole. */
  truncated?: boolean;
  /** The HTML was broken or unusual, so some of its text may not have been taken out. */
  textMayBeMissing?: boolean;
  checks: SenderChecks | null;
  warning: Warning | null;
  /** Id of the mailing list subscription this came from, if any. */
  subscriptionId: Id | null;
  /** Stored encrypted. Headers stay readable; `textBody` and `htmlBody` are null while locked. */
  encrypted: boolean;
  /** Encrypted with a key that was lost and replaced. It can never be opened again. */
  keyLost: boolean;
  /** Set on a draft whose last send attempt was refused. */
  sendError: string | null;
  /** Where the sender asks for answers, when they say. */
  replyTo?: EmailAddress[];
  /** The address this copy was delivered to: how a Bcc'd reader knows which one was used. */
  deliveredTo?: EmailAddress[];
}

/** One row of a message list: a thread as seen from one mailbox or search. */
export interface ThreadSummary {
  id: Id;
  emailIds: Id[];
  mailboxIds: Record<Id, true>;
  from: EmailAddress[];
  to: EmailAddress[];
  subject: string;
  /** null while the mailbox is locked. */
  preview: string | null;
  receivedAt: string;
  messageCount: number;
  unread: boolean;
  flagged: boolean;
  hasAttachment: boolean;
  encrypted: boolean;
  /** Set when the newest message in this view is a draft. */
  draftId: Id | null;
  sendError: string | null;
  warning: Warning['kind'] | null;
}

export interface Thread {
  id: Id;
  subject: string;
  mailboxIds: Record<Id, true>;
  emails: Email[];
  /** True when at least one body cannot be read until the mailbox is unlocked. */
  locked: boolean;
}

/** Mirrors the JMAP `FilterCondition` fields the UI uses. All conditions must match. */
export interface EmailFilter {
  inMailbox?: Id;
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  hasAttachment?: boolean;
  unread?: boolean;
  flagged?: boolean;
}

export interface QueryResult {
  threads: ThreadSummary[];
  total: number;
}

export interface Domain {
  name: string;
  /** Read-only here: the admin manages DNS. */
  status: 'working' | 'attention';
  note: string | null;
}

export interface Identity {
  id: Id;
  name: string;
  email: string;
  signature: string;
}

export interface Account {
  id: Id;
  name: string;
  email: string;
  domains: Domain[];
  identities: Identity[];
}

export interface Quota {
  used: number;
  hardLimit: number;
}

export interface Draft {
  id: Id | null;
  accountId: Id;
  identityId: Id;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  text: string;
  attachments: Attachment[];
  /** Email being answered or forwarded, so threading headers can be set. */
  inReplyTo: Id | null;
  threadId: Id | null;
  sendError: string | null;
  /** The same for every saved version of one draft, so a retried save replaces it and adds none. */
  key?: string;
}

/**
 * How a message left: `sent` when every receiving server took it, `accepted` when ours has it
 * but delivery is not confirmed, `cancelled` when it was stopped in time.
 */
export type Delivery = 'sent' | 'accepted' | 'cancelled';

/** What a permanent delete would remove, fixed at the moment it was counted. */
export interface TrashContents {
  emailIds: Id[];
  threadIds: Id[];
}

/**
 * Whether a message belongs to what a list shows. Trash and Junk are looked at only from
 * inside them, so marking or starring elsewhere leaves those copies alone.
 */
export const shownIn = (mailboxIds: Record<Id, true>, view: Id | null | undefined): boolean =>
  view === 'trash' || view === 'junk' ? Boolean(mailboxIds[view]) : !mailboxIds.trash && !mailboxIds.junk;

export interface Submission {
  id: Id;
  draftId: Id;
  accountId: Id;
  /** The server holds the message until then; before it, sending can be undone. */
  sendAt: number;
}

export interface Subscription {
  id: Id;
  sender: EmailAddress;
  description: string;
  /** The sender supports one-click unsubscribe (RFC 8058). */
  oneClick: boolean;
  issuesPerMonth: number;
  issueCount: number;
  latestThreadId: Id | null;
  latestSubject: string | null;
  lastReceivedAt: string | null;
  state: 'active' | 'blocked';
}

export interface Alias {
  id: Id;
  email: string;
  label: string;
  enabled: boolean;
  createdAt: string;
  lastMessageAt: string | null;
  received: number;
}

export interface AliasList {
  aliases: Alias[];
  limit: number;
}

export interface EncryptionState {
  status: 'off' | 'locked' | 'unlocked';
  /** New incoming mail is being encrypted. Can be false while older mail stays encrypted. */
  encryptNewMail: boolean;
  since: string | null;
}

/** Previous mailboxes and keywords by email id, enough to undo a change. */
export type UndoState = Record<Id, Pick<Email, 'mailboxIds' | 'keywords'>>;

export type MailErrorCode =
  | 'offline'
  | 'server'
  | 'auth'
  | 'send'
  | 'blob'
  | 'tooLarge'
  | 'passphrase'
  | 'limit'
  | 'notFound'
  | 'unsupported'
  /** Someone else changed it first. */
  | 'conflict';

export class MailError extends Error {
  readonly code: MailErrorCode;
  constructor(code: MailErrorCode, message: string) {
    super(message);
    this.name = 'MailError';
    this.code = code;
  }
}

/** Some messages were changed and some were not. */
export class PartialError extends MailError {
  /** Enough to undo the part that worked. */
  readonly undo: UndoState;
  constructor(message: string, undo: UndoState) {
    super('conflict', message);
    this.name = 'PartialError';
    this.undo = undo;
  }
}

/**
 * What happened to a message that did not simply leave:
 * `notSent` (it is still in Drafts), `partly` (some recipients got it),
 * `unknown` (the server never confirmed either way) or `queued` (the server is still trying).
 */
export class SendError extends MailError {
  readonly outcome: 'notSent' | 'partly' | 'unknown' | 'queued';
  constructor(outcome: SendError['outcome'], message: string) {
    super('send', message);
    this.name = 'SendError';
    this.outcome = outcome;
  }
}
