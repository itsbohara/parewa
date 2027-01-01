import type {
  Account,
  Alias,
  AliasList,
  Attachment,
  Delivery,
  Draft,
  EmailAddress,
  EmailFilter,
  EncryptionState,
  Id,
  Keyword,
  Mailbox,
  QueryResult,
  Quota,
  Submission,
  Subscription,
  Thread,
  TrashContents,
  UndoState,
} from './types';

/**
 * Everything the screens may ask of a mail server. `mock/` implements it with sample data
 * and `jmap/` reads a real server. See the README for the JMAP method behind each call.
 * Every method rejects with a `MailError`.
 */
export interface MailClient {
  /** Sample data: nothing is real, and the screens say so where it matters. */
  readonly isSample: boolean;

  /** Called after any change, local or pushed (JMAP: EventSource / WebSocket push). */
  subscribe(listener: () => void): () => void;
  /** Goes up with each change. Screens refetch and keep showing what they have. */
  getVersion(): number;
  /** Goes up when cached data must be dropped and loaded from scratch. */
  getEpoch(): number;
  /** Connection to the server, as far as the client knows. */
  isOnline(): boolean;

  signIn(email: string, password: string): Promise<Account[]>;
  signOut(): Promise<void>;
  getAccounts(): Promise<Account[]>;
  updateSignature(accountId: Id, identityId: Id, signature: string): Promise<void>;
  /** Null when the server sets no storage limit. */
  getQuota(accountId: Id): Promise<Quota | null>;

  getMailboxes(accountId: Id): Promise<Mailbox[]>;
  createMailbox(accountId: Id, name: string): Promise<Id>;

  queryThreads(accountId: Id, filter: EmailFilter, limit: number): Promise<QueryResult>;
  /** Every matching thread id, for "select all". */
  queryThreadIds(accountId: Id, filter: EmailFilter): Promise<Id[]>;
  getThread(accountId: Id, threadId: Id): Promise<Thread>;
  /** `from` limits the move to messages in that mailbox, so sent replies stay in Sent. */
  moveThreads(accountId: Id, threadIds: Id[], from: Id | null, to: Id): Promise<UndoState>;
  /** `view` is the mailbox on screen, or null for a search: see `shownIn`. */
  setKeyword(accountId: Id, threadIds: Id[], keyword: Keyword, on: boolean, view?: Id | null): Promise<UndoState>;
  restore(accountId: Id, previous: UndoState): Promise<void>;
  /** What is in Trash now: all of it, or the part belonging to these threads. */
  trashContents(accountId: Id, threadIds: Id[] | null): Promise<TrashContents>;
  /** For good: exactly these messages, and of them only those still in Trash. */
  destroyEmails(accountId: Id, emailIds: Id[]): Promise<void>;

  /** Remote images go through this so a server-side proxy can be used. Returns a safe URL. */
  loadRemoteImage(url: string): string;
  downloadBlob(accountId: Id, attachment: Attachment): Promise<void>;
  uploadBlob(accountId: Id, file: File, onProgress: (ratio: number) => void): Promise<Attachment>;

  suggestAddresses(accountId: Id, text: string): Promise<EmailAddress[]>;
  getDraft(accountId: Id, draftId: Id): Promise<Draft>;
  saveDraft(draft: Draft): Promise<Id>;
  /** Something the last save had to do that the writer should know, said once. */
  draftNotice?(key: string): string | null;
  discardDraft(accountId: Id, draftId: Id): Promise<void>;
  submitDraft(accountId: Id, draftId: Id, holdSeconds: number): Promise<Submission>;
  cancelSubmission(submissionId: Id): Promise<void>;
  /** Messages the server is still holding, or refused while nobody was watching. */
  recoverSubmissions(accountId: Id): Promise<Submission[]>;
  /** Settles once the message has left or was cancelled. A refusal rejects (`send`). */
  waitForSubmission(submissionId: Id): Promise<Delivery>;

  getSubscriptions(accountId: Id): Promise<Subscription[]>;
  /** Blocks the sender now. The unsubscribe request leaves after `holdSeconds`. */
  unsubscribeAndBlock(accountId: Id, subscriptionId: Id, holdSeconds: number): Promise<void>;
  unblock(accountId: Id, subscriptionId: Id): Promise<void>;

  getAliases(accountId: Id): Promise<AliasList>;
  createAlias(accountId: Id, label: string): Promise<Alias>;
  setAliasEnabled(accountId: Id, aliasId: Id, enabled: boolean): Promise<void>;
  deleteAlias(accountId: Id, aliasId: Id): Promise<void>;

  getEncryption(accountId: Id): Promise<EncryptionState>;
  /** Returns the recovery key, which is shown once. */
  prepareEncryption(accountId: Id): Promise<string>;
  enableEncryption(accountId: Id, passphrase: string): Promise<void>;
  unlock(accountId: Id, secret: string): Promise<void>;
  lock(accountId: Id): Promise<void>;
  stopEncrypting(accountId: Id): Promise<void>;
  /** New key after both secrets are lost. Mail encrypted before stays unreadable. */
  replaceLostKey(accountId: Id): Promise<void>;
}
