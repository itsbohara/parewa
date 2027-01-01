/**
 * `MailClient` over JMAP (RFC 8620, RFC 8621, RFC 9425).
 *
 * `call` refuses every method and argument shape outside the list in `guard.ts`.
 * All requests go to this page's own origin, which a reverse proxy passes to Stalwart.
 * Reading is here; `actions.ts` changes mail, and `compose.ts` writes and sends it.
 */
import type { MailClient } from '../client';
import { MailError, shownIn, type Account, type EmailFilter, type Id, type Thread, type ThreadSummary } from '../types';
import { actions } from './actions';
import { compose } from './compose';
import { chunks, JmapError, type Call, type Context, type Limits, type Sender } from './context';
import { ADDRESS, allow, capabilityOf } from './guard';
import { unreachable, type OAuth } from './oauth';
import * as parse from './parse';
import { FULL, ids, line, list, record, records, SUMMARY, text, type Json } from './parse';

const CORE = 'urn:ietf:params:jmap:core';
const MAIL = 'urn:ietf:params:jmap:mail';
const QUOTA = 'urn:ietf:params:jmap:quota';
const SUBMISSION = 'urn:ietf:params:jmap:submission';

/** Longest body part fetched. Longer text is cut and the reader says so. */
const MAX_BODY = 512 * 1024;

export interface JmapOptions {
  auth: OAuth;
  pollMs?: number;
  fetch?: typeof fetch;
  /** Hands a downloaded file to the browser. */
  save?: (data: Blob, name: string) => void;
}

interface Server extends Limits {
  accounts: Account[];
  download: string;
  quota: boolean;
}

function saveFile(data: Blob, name: string): void {
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const DOWNLOAD = '/jmap/download/{accountId}/{blobId}/{name}?accept={type}';
const UPLOAD = '/jmap/upload/{accountId}/';

/**
 * The path of a server-supplied URL, for a request to this page's own origin. The URL parser
 * decides what it means, as `fetch` would: "/\\host" and "/<tab>/host" name another host.
 * Null when the path alone would still leave this origin.
 */
function ownPath(url: string): string | null {
  const here = window.location.origin;
  try {
    const { pathname, search } = new URL(url, here);
    return new URL(pathname + search, here).origin === here ? pathname + search : null;
  } catch {
    return null;
  }
}

/** Aliases, newsletter senders, blocking and encryption are not offered on a real server yet. */
const notConnected = () => Promise.reject(new MailError('unsupported', 'This isn’t available yet.'));

export function createJmapMail(options: JmapOptions) {
  const { auth } = options;
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  const save = options.save ?? saveFile;
  const listeners = new Set<() => void>();
  let version = 0;
  let epoch = 0;
  let online = true;
  let server: Promise<Server> | null = null;
  /** Mail state per account, compared on each poll. */
  let states = new Map<Id, string>();
  let mailboxIds = new Map<Id, Promise<ReturnType<typeof parse.mailboxes>>>();
  /** List rows by account, view and thread. Dropped when the server reports a change. */
  let rows = new Map<string, ThreadSummary>();
  /** What was read last, for reading while the server is unreachable. */
  const seen = new Map<string, unknown>();
  let active = 0;
  /** Stalwart's own default, until the session says otherwise. */
  let maxRequests = 4;
  const waiting: (() => void)[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;

  const emit = () => listeners.forEach((listener) => listener());
  const setOnline = (value: boolean) => {
    if (online === value) return;
    online = value;
    emit();
  };

  function clear(): void {
    server = null;
    states = new Map();
    mailboxIds = new Map();
    rows = new Map();
    seen.clear();
    writer.forget();
    online = true;
    epoch += 1;
  }

  /** A request with the access token, renewed once if the server refuses it. */
  async function authorized(path: string, init: RequestInit = {}): Promise<Response> {
    let token = await auth.accessToken().catch((error: unknown) => {
      if (error instanceof MailError && error.code === 'offline') setOnline(false);
      throw error;
    });
    while (active >= maxRequests) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      for (let attempt = 0; ; attempt += 1) {
        let response: Response;
        try {
          response = await request(path, { ...init, cache: 'no-store', credentials: 'omit', redirect: 'error', headers: { ...init.headers, Authorization: `Bearer ${token}` } });
        } catch {
          setOnline(false);
          throw unreachable();
        }
        if (response.status === 401) {
          if (attempt > 0) throw auth.end();
          token = await auth.renew(token);
          continue;
        }
        // A proxy answers 502 to 504 when Stalwart is down.
        if (response.status >= 502 && response.status <= 504) {
          setOnline(false);
          throw unreachable();
        }
        setOnline(true);
        if (response.status === 429) throw new MailError('server', 'The mail server is busy. Wait a moment and try again.');
        if (response.status === 404) throw new MailError('notFound', 'The server no longer has this.');
        if (!response.ok) throw new MailError('server', `The mail server answered with an error (${response.status}).`);
        return response;
      }
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  }

  async function json(path: string, init?: RequestInit): Promise<Json> {
    const response = await authorized(path, init);
    try {
      return record(await response.json());
    } catch {
      throw new MailError('server', 'The mail server sent an answer that can’t be read.');
    }
  }

  async function call(calls: Call[]): Promise<Json[]> {
    for (const [name, args] of calls) allow(name, args);
    const using = [...new Set([CORE, MAIL, ...calls.flatMap(([name]) => capabilityOf(name))])];
    const answer = await json('/jmap/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ using, methodCalls: calls }) });
    const responses = list(answer.methodResponses).map(list);
    return calls.map(([name, , tag]) => {
      // The first answer with this tag; a submission's follow-up `Email/set` shares it.
      const found = responses.find((response) => response[2] === tag);
      if (found?.[0] !== name) throw new JmapError(line(record(found?.[1]).type, 80) || 'no answer');
      return record(found[1]);
    });
  }

  const one = async (method: string, args: Json) => (await call([[method, args, 'x']]))[0] as Json;

  /** The addresses each account may send from. */
  async function senders(accountIds: Id[]): Promise<Map<Id, Sender[]>> {
    const found = await Promise.all(accountIds.map(async (accountId) => {
      // An account that may not be sent from (a shared one, say) can still be read.
      const answer = await one('Identity/get', { accountId, ids: null }).catch((error: unknown): Json => {
        if (error instanceof JmapError) return {};
        throw error;
      });
      const identities = records(answer.list).map((entry): Sender => ({
        id: text(entry.id), name: line(entry.name, 200), email: line(entry.email, 320),
        signature: text(entry.textSignature).replace(/\r\n?/g, '\n'),
        replyTo: parse.addresses(entry.replyTo),
      }));
      // A wildcard identity ("*@domain") is no address to write as.
      return [accountId, identities.filter((identity) => ADDRESS.test(identity.email) && !identity.email.includes('*'))] as const;
    }));
    return new Map(found);
  }

  async function loadSession(): Promise<Server> {
    const session = await json('/jmap/session');
    const capabilities = record(session.capabilities);
    const core = record(capabilities[CORE]);
    const primary = text(record(session.primaryAccounts)[MAIL]);
    const entries = Object.entries(record(session.accounts))
      .filter(([, value]) => MAIL in record(record(value).accountCapabilities))
      .sort(([a], [b]) => Number(b === primary) - Number(a === primary));
    if (entries.length === 0) throw new MailError('server', 'This sign-in has no mailbox.');
    maxRequests = Math.max(1, Math.min(8, parse.number(core.maxConcurrentRequests) || 4));
    const submitting = entries.filter(([, value]) => SUBMISSION in record(record(value).accountCapabilities));
    const identities = SUBMISSION in capabilities ? await senders(submitting.map(([id]) => id)) : new Map<Id, Sender[]>();
    const accounts = entries.map(([id, value]): Account => {
      const address = line(record(value).name, 320) || line(session.username, 320);
      // Domains are the admin's; nothing here reads them.
      return {
        id, name: address.split('@')[0] || address, email: address, domains: [],
        identities: (identities.get(id) ?? []).map(({ id: identity, name, email, signature }) => ({ id: identity, name, email, signature })),
      };
    });
    const download = text(session.downloadUrl);
    const upload = ownPath(text(session.uploadUrl).replace('{accountId}', '__account__'))?.replace('__account__', '{accountId}');
    const submission = record(record(record(entries[0]?.[1]).accountCapabilities)[SUBMISSION]);
    const mailLimits = record(record(record(entries[0]?.[1]).accountCapabilities)[MAIL]);
    return {
      accounts,
      identities,
      maxGet: Math.max(1, Math.min(500, parse.number(core.maxObjectsInGet) || 500)),
      maxSet: Math.max(1, Math.min(500, parse.number(core.maxObjectsInSet) || 500)),
      maxUpload: Math.min(parse.number(core.maxSizeUpload) || 25_000_000, parse.number(mailLimits.maxSizeAttachmentsPerEmail) || Infinity),
      maxDelay: parse.number(submission.maxDelayedSend),
      upload: upload?.includes('{accountId}') ? upload : UPLOAD,
      download: download.includes('{blobId}') ? download : DOWNLOAD,
      quota: QUOTA in capabilities,
    };
  }

  function session(): Promise<Server> {
    if (!server) {
      const loading = loadSession();
      server = loading;
      loading.catch(() => {
        if (server === loading) server = null;
      });
    }
    return server;
  }

  function folders(accountId: Id) {
    let found = mailboxIds.get(accountId);
    if (!found) {
      const loading = call([['Mailbox/get', { accountId, ids: null }, 'm']]).then(([answer]) => parse.mailboxes(answer?.list));
      found = loading;
      mailboxIds.set(accountId, loading);
      loading.catch(() => {
        if (mailboxIds.get(accountId) === loading) mailboxIds.delete(accountId);
      });
    }
    return found;
  }

  /** The app's filter as a JMAP one, or null when nothing can match. */
  async function condition(accountId: Id, filter: EmailFilter): Promise<Json | null> {
    const { list: all, ids: map } = await folders(accountId);
    const result: Json = {};
    if (filter.inMailbox) {
      const wanted = filter.inMailbox.toLowerCase();
      const id = map.toServer(filter.inMailbox) ?? map.toServer(all.find((box) => box.name.toLowerCase() === wanted)?.id ?? '');
      if (!id) return null;
      result.inMailbox = id;
    } else {
      // Like any mail program: a search leaves Trash and Junk out.
      const hidden = ['trash', 'junk'].map((role) => map.toServer(role)).filter(Boolean);
      if (hidden.length > 0) result.inMailboxOtherThan = hidden;
    }
    for (const key of ['text', 'from', 'to', 'subject'] as const) if (filter[key]) result[key] = filter[key];
    if (filter.hasAttachment) result.hasAttachment = true;
    if (filter.unread) result.notKeyword = '$seen';
    if (filter.flagged) result.hasKeyword = '$flagged';
    return result;
  }

  async function getEmails(accountId: Id, emailIds: Id[], properties: string[], extra: Json = {}): Promise<Json[]> {
    const { maxGet } = await session();
    const found = await Promise.all(chunks(emailIds, maxGet).map((part) => call([['Email/get', { accountId, ids: part, properties, ...extra }, 'e']])));
    return found.flatMap(([answer]) => records(answer?.list));
  }

  /** Builds the list rows for `threadIds` that are not cached yet. */
  async function loadRows(cache: Map<string, ThreadSummary>, accountId: Id, view: string, inMailbox: Id | undefined, matches: { emailId: Id; threadId: Id }[]): Promise<void> {
    const { maxGet } = await session();
    const map = (await folders(accountId)).ids;
    const threads = (await Promise.all(chunks(matches.map((match) => match.threadId), maxGet).map((part) => call([['Thread/get', { accountId, ids: part }, 't']])))).flatMap(([answer]) => records(answer?.list));
    const found = await getEmails(accountId, threads.flatMap((thread) => ids(thread.emailIds)), SUMMARY);
    const emails = new Map(found.map((email) => [text(email.id), parse.email(email, map)]));
    // List rows fetch no message parts, so the server's own flag says which have attachments.
    const attached = new Set(found.filter((email) => email.hasAttachment === true).map((email) => text(email.id)));
    for (const thread of threads) {
      const all = ids(thread.emailIds).flatMap((id) => emails.get(id) ?? []).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
      const inView = inMailbox ? all.filter((email) => email.mailboxIds[inMailbox]) : all;
      const last = inView.at(-1) ?? all.at(-1);
      const marked = all.filter((email) => shownIn(email.mailboxIds, inMailbox));
      if (!last) continue;
      cache.set(`${view}|${text(thread.id)}`, {
        id: text(thread.id), emailIds: all.map((email) => email.id),
        mailboxIds: Object.assign({}, ...all.map((email) => email.mailboxIds)) as Record<Id, true>,
        from: last.from, to: last.to, subject: last.subject, preview: last.preview, receivedAt: last.receivedAt,
        messageCount: all.length,
        unread: marked.some((email) => !email.keywords.$seen),
        flagged: marked.some((email) => email.keywords.$flagged),
        hasAttachment: all.some((email) => attached.has(email.id)),
        encrypted: false, draftId: last.keywords.$draft ? last.id : null, sendError: writer.sendError(last.id) ?? null, warning: null,
      });
    }
  }

  /** Serves the last answer while the server cannot be reached. */
  async function remember<T>(key: string, load: () => Promise<T>): Promise<T> {
    const before = epoch;
    const asOf = version;
    try {
      const value = await load();
      // An answer older than the last change must not replace a newer one.
      if (before === epoch && asOf === version) {
        seen.delete(key);
        seen.set(key, value);
        if (seen.size > 100) seen.delete(seen.keys().next().value as string);
      }
      return value;
    } catch (error) {
      if (error instanceof MailError && error.code === 'offline' && seen.has(key)) return seen.get(key) as T;
      throw error;
    }
  }

  /** Looks for changes: new mail, or mail changed by another program. */
  async function poll(): Promise<void> {
    if (!auth.signedIn()) return;
    const wasOnline = online;
    try {
      const { accounts } = await session();
      let changed = false;
      for (const { id } of accounts) {
        const [emails, boxes] = await call([
          ['Email/get', { accountId: id, ids: [] }, 'e'],
          ['Mailbox/get', { accountId: id, ids: [] }, 'm'],
        ]);
        const state = `${text(emails?.state)}|${text(boxes?.state)}`;
        changed ||= states.has(id) && states.get(id) !== state;
        states.set(id, state);
      }
      if (changed || !wasOnline) {
        mailboxIds = new Map();
        rows = new Map();
        version += 1;
        emit();
      }
    } catch {
      // `authorized` has recorded being offline or ended the session.
    }
  }

  const wake = () => {
    if (document.visibilityState === 'visible') void poll();
  };
  function watch(on: boolean): void {
    clearInterval(timer);
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
    if (!on) return;
    timer = setInterval(wake, options.pollMs ?? 30_000);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
  }

  /** Drops what was read before a change, so the screens load it again. */
  function changed(): void {
    mailboxIds = new Map();
    rows = new Map();
    version += 1;
    emit();
  }

  const context: Context = {
    call,
    one,
    changed,
    folders,
    limits: session,
    epoch: () => epoch,
    version: () => version,
    forgetSession: () => {
      server = null;
    },
    send: (path, init) => json(path, init),
    async roleMailbox(accountId, role) {
      const names: Record<string, string> = { archive: 'Archive', drafts: 'Drafts', sent: 'Sent Items', junk: 'Junk Mail', trash: 'Deleted Items' };
      const existing = (await folders(accountId)).ids.toServer(role);
      if (existing) return existing;
      if (!names[role]) throw new MailError('notFound', 'That folder no longer exists.');
      const answer = await one('Mailbox/set', { accountId, create: { new: { name: names[role], role } } });
      const id = record(record(answer.created).new).id;
      changed();
      if (typeof id !== 'string') throw new MailError('server', `The ${names[role]} folder couldn’t be created.`);
      return id;
    },
  };
  const change = actions(context);
  const writer = compose(context);
  const { forget: _forget, sendError: _sendError, ...write } = writer;

  const client: MailClient = {
    isSample: false,

    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) watch(true);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) watch(false);
      };
    },
    getVersion: () => version,
    getEpoch: () => epoch,
    isOnline: () => online,

    /** Leaves for the server's sign-in page; the app starts again when it sends the browser back. */
    async signIn() {
      await auth.start();
      return new Promise<Account[]>(() => {});
    },
    async signOut() {
      clear();
      await auth.signOut();
    },
    async getAccounts() {
      const { accounts } = await session();
      if (states.size === 0) void poll();
      return accounts;
    },
    async getQuota(accountId) {
      if (!(await session()).quota) return null;
      return remember(`quota/${accountId}`, async () => {
        const [answer] = await call([['Quota/get', { accountId, ids: null }, 'q']]);
        const storage = records(answer?.list).find((quota) => quota.resourceType === 'octets' && parse.number(quota.hardLimit) > 0);
        return storage ? { used: parse.number(storage.used), hardLimit: parse.number(storage.hardLimit) } : null;
      });
    },
    getMailboxes: (accountId) => remember(`mailboxes/${accountId}`, async () => (await folders(accountId)).list),

    queryThreads(accountId, filter, limit) {
      const view = `${accountId}|${JSON.stringify(filter)}`;
      return remember(`list/${view}`, async () => {
        // A poll that sees a change replaces `rows`. What is fetched from here on may be from
        // before that change, so it stays in the cache this load started with.
        const cache = rows;
        const where = await condition(accountId, filter);
        if (!where) return { threads: [], total: 0 };
        const unique = new Set<Id>();
        let total = 0;
        // The server may return fewer than asked, so read on until the page is full. Mail that
        // arrives in between shifts the positions, so an id can come back a second time.
        for (let position = 0; position < limit; ) {
          const [answer] = await call([['Email/query', {
            accountId, filter: where, sort: [{ property: 'receivedAt', isAscending: false }], collapseThreads: true,
            position, limit: limit - position, calculateTotal: true,
          }, 'q']]);
          const page = ids(answer?.ids);
          total = parse.number(answer?.total);
          page.forEach((id) => unique.add(id));
          position += page.length;
          if (page.length === 0 || position >= total) break;
        }
        const found = [...unique];
        const heads = await getEmails(accountId, found, ['id', 'threadId']);
        const threadOf = new Map(heads.map((head) => [text(head.id), text(head.threadId)]));
        const listed = new Set<Id>();
        const matches = found.flatMap((emailId) => {
          const threadId = threadOf.get(emailId);
          if (!threadId || listed.has(threadId)) return [];
          listed.add(threadId);
          return [{ emailId, threadId }];
        });
        const inMailbox = filter.inMailbox ? (await folders(accountId)).ids.toApp(text(where.inMailbox)) : undefined;
        const missing = matches.filter((match) => !cache.has(`${view}|${match.threadId}`));
        if (missing.length > 0) await loadRows(cache, accountId, view, inMailbox, missing);
        return { threads: matches.flatMap((match) => cache.get(`${view}|${match.threadId}`) ?? []), total };
      });
    },

    getThread: (accountId, threadId) =>
      remember(`thread/${accountId}/${threadId}`, async (): Promise<Thread> => {
        const [answer] = await call([['Thread/get', { accountId, ids: [threadId] }, 't']]);
        const emailIds = ids(records(answer?.list)[0]?.emailIds);
        const map = (await folders(accountId)).ids;
        const found = await getEmails(accountId, emailIds, FULL, {
          fetchTextBodyValues: true, fetchHTMLBodyValues: true, maxBodyValueBytes: MAX_BODY,
          bodyProperties: ['partId', 'blobId', 'size', 'name', 'type'],
        });
        const emails = found.map((email) => parse.email(email, map)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
        if (emails.length === 0) throw new MailError('notFound', 'This conversation no longer exists.');
        return {
          id: threadId, subject: emails.at(-1)?.subject ?? '', emails, locked: false,
          mailboxIds: Object.assign({}, ...emails.map((email) => email.mailboxIds)) as Record<Id, true>,
        };
      }),

    async downloadBlob(accountId, attachment) {
      const { download } = await session();
      const values: Record<string, string> = { accountId, blobId: attachment.blobId, name: attachment.name, type: 'application/octet-stream' };
      const fill = (template: string) => template.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(values[key] ?? ''));
      // The server's own host is its public name; only the path is used, so the token stays here.
      const response = await authorized(ownPath(fill(download)) ?? fill(DOWNLOAD));
      let data: ArrayBuffer;
      try {
        data = await response.arrayBuffer();
      } catch {
        throw new MailError('blob', 'The download stopped before the end.');
      }
      // Always saved, never opened here, whatever type the sender or server claims.
      save(new Blob([data], { type: 'application/octet-stream' }), parse.fileName(attachment.name));
    },

    loadRemoteImage: () => '',
    ...change,
    ...write,

    async queryThreadIds(accountId, filter) {
      const where = await condition(accountId, filter);
      if (!where) return [];
      const found = new Set<Id>();
      for (let position = 0; ; ) {
        const answer = await one('Email/query', { accountId, filter: where, sort: [{ property: 'receivedAt', isAscending: false }], collapseThreads: true, position, limit: 500, calculateTotal: true });
        const page = ids(answer.ids);
        page.forEach((id) => found.add(id));
        position += page.length;
        if (page.length === 0 || position >= parse.number(answer.total)) break;
      }
      const heads = await getEmails(accountId, [...found], ['id', 'threadId']);
      return [...new Set(heads.map((head) => text(head.threadId)))];
    },

    getSubscriptions: notConnected,
    unsubscribeAndBlock: notConnected,
    unblock: notConnected,
    getAliases: notConnected,
    createAlias: notConnected,
    setAliasEnabled: notConnected,
    deleteAlias: notConnected,
    getEncryption: notConnected,
    prepareEncryption: notConnected,
    enableEncryption: notConnected,
    unlock: notConnected,
    lock: notConnected,
    stopEncrypting: notConnected,
    replaceLostKey: notConnected,
  };

  /** Called when the session ends on its own, so the caller can show sign-in. */
  function onEnded(listener: () => void): void {
    auth.onEnd(() => {
      clear();
      listener();
    });
  }

  return { client, poll, call, onEnded };
}
