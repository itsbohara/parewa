/**
 * Drafts and sending.
 *
 * A draft carries a keyword that stays the same through its versions (`parewa-d-<key>`), and
 * one for each save (`parewa-v-<id>`). So a save whose answer was lost is found and replaced
 * instead of piling up, and a version saved by someone else is never overwritten.
 *
 * Sending is `EmailSubmission/set` with `HOLDFOR`. The server files the message in Sent as it
 * accepts it and puts it back in Drafts when a held one is cancelled, in the same request.
 *
 * Stalwart accepts a second submission of the same message, and does not enforce `ifInState`
 * between two requests that arrive together. What it does do exactly once is destroy a
 * message. So before sending, the draft is copied and the version being sent is destroyed, and
 * only the session whose destroy succeeded sends its copy. A save replaces a version the same
 * way, so a draft changed, sent or deleted elsewhere is noticed and nothing is sent.
 */
import { MailError, SendError, type Attachment, type Delivery, type Draft, type EmailAddress, type Id, type Submission } from '../types';
import { change, reason } from './actions';
import { chunks, JmapError, type Context, type Sender } from './context';
import { ADDRESS } from './guard';
import * as parse from './parse';
import { files, ids, line, record, records, text, type Json } from './parse';

/** Longest draft that can be edited here. */
const MAX_DRAFT = 5 * 1024 * 1024;
const SENT_ELSEWHERE = 'This message was already sent from another window or device.';
/** How long after its time a message may stay queued before the screen stops waiting. */
const PATIENCE = 60_000;

const marker = (key: string) => `parewa-d-${key}`;
const random = () => crypto.randomUUID().replace(/-/g, '');
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Text that goes into a header keeps no line breaks or control characters. */
const header = (value: string, limit = 998) => line(value.replace(/[\u2028\u2029]/g, ' '), limit);

function written(addresses: EmailAddress[]): EmailAddress[] {
  return addresses.map(({ name, email }) => {
    // Changing a bad address here could turn it into someone else's, so it is refused.
    // eslint-disable-next-line no-control-regex
    if (email.length > 320 || /[\u0000-\u001f\u007f-\u009f<>,;"\\\u2028\u2029]/.test(email)) throw new MailError('server', `“${header(email, 80)}” is not a usable address.`);
    return { name: (name && header(name, 200)) || null, email: email.trim() };
  });
}

/** RFC 5322: the first id and the latest ones, so a very long thread stays a sane header. */
const trimmed = (references: string[]) => (references.length > 20 ? [references[0] as string, ...references.slice(-19)] : references);

interface Submitted {
  id: Id;
  emailId: Id;
  undoStatus: string;
  sendAt: number;
  refused: { email: string; reply: string }[];
  recipients: number;
  /** Every recipient's server has taken it. */
  taken: boolean;
}

function submission(found: Json): Submitted {
  const delivery = Object.entries(record(found.deliveryStatus));
  return {
    id: String(found.id),
    emailId: String(found.emailId),
    undoStatus: text(found.undoStatus),
    sendAt: Date.parse(text(found.sendAt)) || 0,
    refused: delivery.filter(([, status]) => record(status).delivered === 'no').map(([email, status]) => ({ email: line(email, 320), reply: line(record(status).smtpReply, 200) })),
    recipients: delivery.length,
    taken: delivery.length > 0 && delivery.every(([, status]) => record(status).delivered === 'yes'),
  };
}
const allRefused = (found: Submitted) => found.refused.length > 0 && found.refused.length === found.recipients;

export function compose(context: Context) {
  /** Per draft key: the versions this page has tried to save. */
  const saves = new Map<string, Set<string>>();
  /** A draft that had to be saved apart continues under another key. */
  const forks = new Map<string, string>();
  const headers = new Map<string, { inReplyTo: string[] | null; references: string[] | null; source: string | null }>();
  /** Per draft key: the blob a screen knows an attachment by, to the one in the latest saved version. */
  const blobs = new Map<string, Map<Id, Id>>();
  /** Which draft an id was, for when the screen still holds the id of a replaced version. */
  const keys = new Map<Id, string>();
  /** A draft this page copied in order to send it, to that copy. */
  const moved = new Map<Id, Id>();
  const notices = new Map<string, string>();
  const refusals = new Map<Id, string>();
  /** Submissions this page knows about. */
  const held = new Map<Id, { accountId: Id; draftId: Id; sendAt: number; cancelled: boolean }>();
  let recent: { key: string; people: Promise<EmailAddress[]> } | null = null;

  function forget(): void {
    saves.clear();
    forks.clear();
    headers.clear();
    blobs.clear();
    moved.clear();
    keys.clear();
    notices.clear();
    refusals.clear();
    held.clear();
    recent = null;
  }

  async function sender(accountId: Id, pick: (identity: Sender) => boolean): Promise<Sender> {
    const all = (await context.limits()).identities.get(accountId) ?? [];
    const found = all.find(pick) ?? all[0];
    if (!found) throw new MailError('server', 'This account has no address to send from. Ask whoever runs the server.');
    return found;
  }

  async function drafts(accountId: Id): Promise<Id> {
    return (await context.folders(accountId)).ids.toServer('drafts') ?? context.roleMailbox(accountId, 'drafts');
  }
  async function sentBox(accountId: Id): Promise<Id> {
    return (await context.folders(accountId)).ids.toServer('sent') ?? context.roleMailbox(accountId, 'sent');
  }

  const VERSION = ['id', 'mailboxIds', 'keywords', 'inReplyTo', 'references', 'attachments'];

  async function versions(accountId: Id, key: string, draftId: Id | null): Promise<{ state: string; found: Json[] }> {
    const query = await context.one('Email/query', { accountId, filter: { hasKeyword: marker(key) }, limit: 50 });
    const wanted = [...new Set([...ids(query.ids), ...(draftId ? [draftId] : [])])];
    const answer = await context.one('Email/get', { accountId, ids: wanted, properties: VERSION, bodyProperties: ['partId', 'blobId', 'size', 'name', 'type'] });
    return { state: String(answer.state), found: records(answer.list) };
  }

  /** In-Reply-To and References for an answer, or nothing for a new or forwarded message. */
  async function threading(accountId: Id, draft: Draft) {
    const source = draft.inReplyTo;
    if (!source) return { inReplyTo: null, references: null, source: null };
    if (!draft.threadId) return { inReplyTo: null, references: null, source: `parewa-fw-${source}` };
    const answer = await context.one('Email/get', { accountId, ids: [source], properties: ['messageId', 'references', 'inReplyTo'] });
    const found = record(records(answer.list)[0]);
    const messageId = ids(found.messageId);
    if (messageId.length === 0) return { inReplyTo: null, references: null, source: `parewa-re-${source}` };
    const before = ids(found.references).length > 0 ? ids(found.references) : ids(found.inReplyTo);
    return { inReplyTo: messageId, references: trimmed([...before, ...messageId]), source: `parewa-re-${source}` };
  }

  const attached = (attachment: Attachment) => ({ blobId: attachment.blobId, type: parse.mediaType(attachment.type), name: parse.fileName(attachment.name), disposition: 'attachment' });

  function attachmentsFor(key: string, draft: Draft, previous: Attachment[]) {
    const present = new Set(previous.map((part) => part.blobId));
    return draft.attachments.map((attachment) => {
      // A part's blob dies with its version, so the newer id counts only while that part is there.
      const saved = blobs.get(key)?.get(attachment.blobId);
      let blobId = saved && present.has(saved) ? saved : attachment.blobId;
      // A save whose answer was lost: the part is in that version under a new blob id.
      if (previous.length > 0 && !present.has(blobId)) {
        const same = previous.filter((part) => part.name === attachment.name && part.size === attachment.size && part.type === attachment.type);
        if (same.length === 1) blobId = (same[0] as Attachment).blobId;
      }
      return attached({ ...attachment, blobId });
    });
  }

  const PARTS = ['partId', 'blobId', 'size', 'name', 'type'];

  /** Submissions of these messages that will deliver, or have. */
  async function live(accountId: Id, emailIds: Id[]): Promise<Submitted[]> {
    return (await query(accountId, { emailIds })).filter((each) => each.undoStatus !== 'canceled' && !allRefused(each));
  }

  /** A message the server has accepted belongs in Sent, whatever became of that move. */
  async function file(accountId: Id, emailId: Id): Promise<void> {
    const from = await drafts(accountId);
    const to = await sentBox(accountId);
    await change(context, accountId, [emailId], (email) => (email.mailboxIds[from] ? { update: { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true, 'keywords/$draft': null } } : null));
  }

  /** Removes versions of a draft. True only if this request is the one that removed them all. */
  async function destroy(accountId: Id, emailIds: Id[]): Promise<boolean> {
    const answer = await context.one('Email/set', { accountId, destroy: emailIds });
    const gone = new Set(ids(answer.destroyed));
    return emailIds.every((id) => gone.has(id));
  }

  async function saveDraft(draft: Draft): Promise<Id> {
    const { accountId } = draft;
    const original = draft.key && /^[a-z0-9-]{1,64}$/.test(draft.key) ? draft.key : random();
    const identity = await sender(accountId, (each) => each.id === draft.identityId);
    const box = await drafts(accountId);
    for (let attempt = 0; ; attempt += 1) {
      let key = forks.get(original) ?? original;
      const { state, found } = await versions(accountId, key, draft.id);
      if (found.some((email) => record(email.keywords).$draft !== true)) {
        throw new MailError('conflict', SENT_ELSEWHERE);
      }
      const tried = saves.get(key) ?? new Set<string>();
      const inDrafts = found.filter((email) => record(email.mailboxIds)[box] === true);
      // Accepted by the server, but still filed as a draft: saving over it would lose track of that.
      const accepted = inDrafts.length > 0 ? await live(accountId, inDrafts.map((email) => String(email.id))) : [];
      if (accepted.length > 0) {
        await Promise.all(accepted.map((each) => file(accountId, each.emailId))).catch(() => {});
        throw new MailError('conflict', SENT_ELSEWHERE);
      }
      const mine = (email: Json) => email.id === draft.id || [...tried].some((version) => record(email.keywords)[version] === true);
      let replace = inDrafts.filter(mine);
      const elsewhere = inDrafts.some((email) => !mine(email)) || (draft.id !== null && replace.length === 0);
      const old = replace[0] ?? inDrafts[0] ?? found[0];
      const source = Object.keys(record(old?.keywords)).find((name) => /^parewa-(re|fw)-/.test(name));
      const thread = old
        ? { inReplyTo: old.inReplyTo ? ids(old.inReplyTo) : null, references: old.references ? ids(old.references) : null, source: source ?? null }
        : (headers.get(key) ?? (await threading(accountId, draft)));
      if (elsewhere) {
        // Keep theirs as it is, and save this one beside it.
        key = random();
        forks.set(original, key);
        replace = [];
        notices.set(original, 'This draft was changed or deleted somewhere else. Your version is saved as a separate draft.');
      }
      headers.set(key, thread);

      const version = `parewa-v-${random()}`;
      saves.set(key, new Set([...(saves.get(key) ?? []), version]));
      const attachments = attachmentsFor(original, draft, replace.flatMap((email) => files(email)));
      const keywords: Record<string, true> = { $draft: true, $seen: true, [marker(key)]: true, [version]: true, ...(thread.source ? { [thread.source]: true } : {}) };
      const create = {
        mailboxIds: { [box]: true }, keywords,
        from: [{ name: header(identity.name, 200) || null, email: identity.email }],
        ...(identity.replyTo.length > 0 ? { replyTo: identity.replyTo } : {}),
        // An empty list would be written as an empty header.
        ...Object.fromEntries((['to', 'cc', 'bcc'] as const).filter((field) => draft[field].length > 0).map((field) => [field, written(draft[field])])),
        subject: header(draft.subject),
        ...(thread.inReplyTo ? { inReplyTo: thread.inReplyTo } : {}),
        ...(thread.references ? { references: thread.references } : {}),
        textBody: [{ partId: 'body', type: 'text/plain' }],
        bodyValues: { body: { value: draft.text.replace(/\r\n?/g, '\n') } },
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      // The old version goes in a second request: in one, it would go even if the new one were refused.
      let answer: Json;
      try {
        answer = await context.one('Email/set', { accountId, ifInState: state, create: { draft: create } });
      } catch (error) {
        if (error instanceof JmapError && error.type === 'stateMismatch' && attempt < 5) continue;
        throw error;
      }
      const id = record(record(answer.created).draft).id;
      if (typeof id !== 'string') {
        const error = record(record(answer.notCreated).draft);
        throw new MailError(error.type === 'blobNotFound' ? 'blob' : 'server', error.type === 'blobNotFound' ? 'An attachment is no longer on the server. Remove it and attach it again.' : `The draft wasn’t saved: ${reason(error)}.`);
      }
      if (replace.length > 0 && !(await destroy(accountId, replace.map((email) => String(email.id))))) {
        // Someone else replaced or sent it in between. Take this copy back and look again.
        await destroy(accountId, [id]);
        if (attempt < 5) continue;
        throw new MailError('server', 'The draft kept changing somewhere else. Try again.');
      }
      if (draft.attachments.length > 0) {
        // If this answer is lost, the next save finds the parts by name and size.
        try {
          const saved = await context.one('Email/get', { accountId, ids: [id], properties: VERSION, bodyProperties: PARTS });
          const parts = files(record(records(saved.list)[0]));
          blobs.set(original, new Map(draft.attachments.flatMap((attachment, at) => (parts[at] ? [[attachment.blobId, parts[at].blobId] as const] : []))));
        } catch {
          // The draft itself is saved.
        }
      }
      keys.set(id, key);
      context.changed();
      return id;
    }
  }

  async function getDraft(accountId: Id, draftId: Id): Promise<Draft> {
    const answer = await context.one('Email/get', {
      accountId, ids: [draftId], properties: [...VERSION, 'threadId', 'from', 'to', 'cc', 'bcc', 'subject', 'textBody', 'htmlBody', 'bodyValues', 'bodyStructure'],
      fetchTextBodyValues: true, fetchHTMLBodyValues: true, maxBodyValueBytes: MAX_DRAFT, bodyProperties: ['partId', 'blobId', 'size', 'name', 'type'],
    });
    const found = records(answer.list)[0];
    if (!found || record(found.keywords).$draft !== true) throw new MailError('notFound', 'This draft is no longer here. It may have been sent or changed somewhere else.');
    const values = record(found.bodyValues);
    const parts = records(found.textBody);
    // Saving writes plain text, which would throw away formatting or the end of a long text.
    if (parts.some((part) => text(part.type) === 'text/html') || Object.values(values).some((value) => record(value).isTruncated === true) || text(record(found.bodyStructure).type).startsWith('multipart/encrypted')) {
      throw new MailError('unsupported', 'This draft has formatting or is too long for this webmail to edit without losing part of it.');
    }
    if ((await live(accountId, [draftId])).length > 0) {
      await file(accountId, draftId).catch(() => {});
      context.changed();
      throw new MailError('conflict', 'This message was already sent. It is in Sent.');
    }
    const email = parse.email(found, (await context.folders(accountId)).ids);
    const existing = Object.keys(record(found.keywords)).find((name) => name.startsWith('parewa-d-'))?.slice('parewa-d-'.length);
    const identity = await sender(accountId, (each) => each.email.toLowerCase() === email.from[0]?.email.toLowerCase());
    return {
      id: draftId, key: existing ?? random(), accountId, identityId: identity.id, to: email.to, cc: email.cc, bcc: email.bcc, subject: email.subject,
      text: parts.filter((part) => text(part.type) === 'text/plain').map((part) => text(record(values[text(part.partId)]).value)).join('\n').replace(/\r\n?/g, '\n'),
      attachments: email.attachments, inReplyTo: null, threadId: email.threadId, sendError: refusals.get(draftId) ?? null,
    };
  }

  async function discardDraft(accountId: Id, draftId: Id): Promise<void> {
    const answer = await context.one('Email/get', { accountId, ids: [draftId], properties: ['id', 'keywords'] });
    const known = keys.get(draftId);
    const key = Object.keys(record(records(answer.list)[0]?.keywords)).find((name) => name.startsWith('parewa-d-')) ?? (known ? marker(known) : undefined);
    const all = key ? ids((await context.one('Email/query', { accountId, filter: { hasKeyword: key }, limit: 50 })).ids) : [];
    const box = await drafts(accountId);
    await change(context, accountId, [...new Set([draftId, ...all])], (email) => (email.keywords.$draft && email.mailboxIds[box] ? { destroy: true } : null));
  }

  async function submissions(accountId: Id, found: Id[]): Promise<Submitted[]> {
    const { maxGet } = await context.limits();
    const answers = await Promise.all(chunks(found, maxGet).map((part) => context.one('EmailSubmission/get', { accountId, ids: part })));
    return answers.flatMap((answer) => records(answer.list).map(submission));
  }

  const query = async (accountId: Id, filter: Json) => submissions(accountId, ids((await context.one('EmailSubmission/query', { accountId, filter })).ids));

  function hold(accountId: Id, draftId: Id, id: Id, sendAt: number): Submission {
    held.set(id, { accountId, draftId, sendAt, cancelled: false });
    return { id, draftId, accountId, sendAt };
  }

  /**
   * Copies the draft and destroys the version being sent. The server destroys a message for
   * one request only, so of all the sessions sending this version, one gets its copy back.
   */
  async function claim(accountId: Id, draftId: Id, box: Id, email: Json): Promise<Id> {
    const keywords = Object.keys(record(email.keywords));
    const key = keywords.find((name) => name.startsWith('parewa-d-'))?.slice('parewa-d-'.length);
    const values = record(email.bodyValues);
    const parts = records(email.textBody);
    if (!key || parts.some((part) => text(part.type) !== 'text/plain') || Object.values(values).some((value) => record(value).isTruncated === true)) {
      throw new SendError('notSent', 'Open this draft and save it here before sending it.');
    }
    const version = `parewa-v-${random()}`;
    saves.set(key, new Set([...(saves.get(key) ?? []), version]));
    const previous = files(email);
    const people = (['from', 'replyTo', 'to', 'cc', 'bcc'] as const).filter((field) => records(email[field]).length > 0);
    const copy = {
      mailboxIds: { [box]: true },
      keywords: Object.fromEntries([...keywords.filter((name) => name === '$draft' || name === '$seen' || (name.startsWith('parewa-') && !name.startsWith('parewa-v-'))), version].map((name) => [name, true])),
      ...Object.fromEntries(people.map((field) => [field, records(email[field]).map((each) => ({ name: typeof each.name === 'string' ? header(each.name, 200) || null : null, email: text(each.email) }))])),
      subject: header(text(email.subject)),
      ...(email.inReplyTo ? { inReplyTo: ids(email.inReplyTo) } : {}),
      ...(email.references ? { references: ids(email.references) } : {}),
      textBody: [{ partId: 'body', type: 'text/plain' }],
      bodyValues: { body: { value: parts.map((part) => text(record(values[text(part.partId)]).value)).join('\n').replace(/\r\n?/g, '\n') } },
      ...(previous.length > 0 ? { attachments: previous.map(attached) } : {}),
    };
    let id: string;
    try {
      const created = await context.one('Email/set', { accountId, create: { copy } });
      const made = record(record(created.created).copy).id;
      if (typeof made !== 'string') throw new SendError('notSent', `The server refused it: ${reason(record(created.notCreated).copy)}.`);
      id = made;
      if (!(await destroy(accountId, [draftId]))) {
        await destroy(accountId, [id]);
        context.changed();
        throw new SendError('notSent', 'This draft was sent, changed or deleted somewhere else just now, so nothing was sent from here. Check Sent and Drafts.');
      }
    } catch (error) {
      if (error instanceof SendError || (error instanceof MailError && error.code === 'auth')) throw error;
      throw new SendError('notSent', `Nothing was handed over for sending. ${error instanceof Error ? error.message : ''}`);
    }
    moved.set(draftId, id);
    keys.set(draftId, key);
    keys.set(id, key);
    // The screen still knows the attachments by the old parts.
    const known = blobs.get(key);
    if (known && previous.length > 0) {
      const saved = await context.one('Email/get', { accountId, ids: [id], properties: VERSION, bodyProperties: PARTS }).catch(() => null);
      const now = saved ? files(record(records(saved.list)[0])) : [];
      for (const [screen, old] of known) {
        const part = now[previous.findIndex((each) => each.blobId === old)];
        if (part) known.set(screen, part.blobId);
      }
    }
    return id;
  }

  async function submitDraft(accountId: Id, draftId: Id, holdSeconds: number): Promise<Submission> {
    const { maxDelay } = await context.limits();
    const from = await drafts(accountId);
    const to = await sentBox(accountId);
    // Sent or held already, by this page or another: never a second time.
    const latest = moved.get(draftId) ?? draftId;
    const [already] = await live(accountId, [latest]);
    if (already) {
      await file(accountId, latest).catch(() => {});
      return hold(accountId, latest, already.id, already.sendAt);
    }

    const answer = await context.one('Email/get', {
      accountId, ids: [draftId], properties: [...VERSION, 'from', 'replyTo', 'to', 'cc', 'bcc', 'subject', 'textBody', 'bodyValues'],
      fetchTextBodyValues: true, maxBodyValueBytes: MAX_DRAFT, bodyProperties: PARTS,
    });
    const email = records(answer.list)[0];
    if (!email || record(email.keywords).$draft !== true || record(email.mailboxIds)[from] !== true) {
      throw new SendError('notSent', 'This draft is no longer in Drafts. It may have been sent, changed or deleted somewhere else.');
    }
    const recipients = [...parse.records(email.to), ...parse.records(email.cc), ...parse.records(email.bcc)].map((each) => text(each.email));
    const bad = recipients.find((address) => !ADDRESS.test(address));
    if (recipients.length === 0) throw new SendError('notSent', 'Add at least one recipient.');
    if (bad !== undefined) throw new SendError('notSent', `“${line(bad, 80)}” is not a complete email address.`);
    const writer = text(parse.records(email.from)[0]?.email).toLowerCase();
    const identity = await sender(accountId, (each) => each.email.toLowerCase() === writer);
    const seconds = Math.max(0, Math.min(holdSeconds, maxDelay, 999));
    const sending = await claim(accountId, draftId, from, email);

    for (let attempt = 0; ; attempt += 1) {
      const state = String((await context.one('EmailSubmission/get', { accountId, ids: [] })).state);
      // The copy is visible in Drafts for a moment, so someone else may just have sent it.
      const [first] = await live(accountId, [sending]);
      if (first) return hold(accountId, sending, first.id, first.sendAt);

      let result: Json;
      try {
        result = await context.one('EmailSubmission/set', {
          accountId, ifInState: state,
          create: { send: { identityId: identity.id, emailId: sending, envelope: { mailFrom: { email: identity.email, parameters: seconds > 0 ? { HOLDFOR: String(seconds) } : null }, rcptTo: [...new Set(recipients)].map((address) => ({ email: address })) } } },
          onSuccessUpdateEmail: { '#send': { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true, 'keywords/$draft': null } },
        });
      } catch (error) {
        if (error instanceof JmapError) {
          if (error.type === 'stateMismatch' && attempt < 5) continue;
          throw new SendError('notSent', error.message);
        }
        if (error instanceof MailError && (error.code === 'auth' || error.code === 'unsupported')) throw error;
        // The request may or may not have arrived. Ask before saying anything.
        const arrived = await query(accountId, { emailIds: [sending] }).then(
          (found) => found.find((each) => each.undoStatus !== 'canceled') ?? null,
          () => undefined,
        );
        context.changed();
        if (arrived) return hold(accountId, sending, arrived.id, arrived.sendAt);
        throw new SendError('unknown', arrived === null
          ? 'The connection dropped while sending, and the server has no record of the message. Check Sent before sending it again.'
          : 'The connection dropped while sending, so it isn’t known whether the message left. When you’re back, check Sent and Drafts before sending it again.');
      }
      const created = record(record(result.created).send);
      if (typeof created.id !== 'string') {
        const error = record(record(result.notCreated).send);
        throw new SendError('notSent', `The server refused it: ${reason(error)}.`);
      }
      // If the move to Sent didn't happen with it, do it now: a draft invites another send.
      await file(accountId, sending).catch(() => {});
      refusals.delete(draftId);
      context.changed();
      return hold(accountId, sending, created.id, Date.now() + seconds * 1000);
    }
  }

  /** Back to Drafts: it was cancelled, or nobody could be given it. */
  async function draftPatch(accountId: Id) {
    return { [`mailboxIds/${await sentBox(accountId)}`]: null, [`mailboxIds/${await drafts(accountId)}`]: true, 'keywords/$draft': true };
  }

  async function cancelSubmission(submissionId: Id): Promise<void> {
    const found = held.get(submissionId);
    if (!found) throw new MailError('notFound', 'This message can no longer be undone here.');
    const { accountId } = found;
    let answer: Json;
    try {
      answer = await context.one('EmailSubmission/set', {
        accountId, update: { [submissionId]: { undoStatus: 'canceled' } },
        onSuccessUpdateEmail: { [submissionId]: await draftPatch(accountId) },
      });
    } catch (error) {
      const status = await submissions(accountId, [submissionId]).then((list) => list[0]?.undoStatus, () => undefined);
      if (status !== 'canceled') {
        if (error instanceof MailError && error.code === 'auth') throw error;
        throw new MailError('offline', 'The undo wasn’t confirmed. The message may still be sent.');
      }
      answer = { updated: { [submissionId]: null } };
    }
    const failed = record(answer.notUpdated)[submissionId];
    if (failed) {
      throw new MailError('send', record(failed).type === 'cannotUnsend' ? 'Too late to undo: the message has already left.' : `The undo was refused: ${reason(failed)}.`);
    }
    if (!(submissionId in record(answer.updated))) throw new MailError('server', 'The undo wasn’t confirmed. The message may still be sent.');
    found.cancelled = true;
    context.changed();
  }

  /** After the server's last word on a message: mark what it answered, and report refusals. */
  async function settle(accountId: Id, draftId: Id, result: Submitted): Promise<Delivery> {
    const answer = await context.one('Email/get', { accountId, ids: [draftId], properties: ['keywords'] });
    const keywords = Object.keys(record(records(answer.list)[0]?.keywords));
    const why = result.refused.map((each) => `${each.email} (${each.reply})`).join(', ');
    if (allRefused(result)) {
      const patch = await draftPatch(accountId);
      const back = await change(context, accountId, [draftId], () => ({ update: patch })).catch(() => null);
      refusals.set(draftId, `The server couldn’t deliver to ${why}.`);
      context.changed();
      if (!back || back.done.length === 0) throw new SendError('partly', `Nobody got this message: ${why}. A copy is in Sent.`);
      throw new SendError('notSent', `The server couldn’t deliver to ${why}.`);
    }
    const source = keywords.map((name) => /^parewa-(re|fw)-([\w-]+)$/.exec(name)).find(Boolean);
    const mark = source && (source[1] === 're' ? '$answered' : '$forwarded');
    // A courtesy mark: the message has left whether or not it can be set.
    if (source && mark) await change(context, accountId, [source[2] as string], () => ({ update: { [`keywords/${mark}`]: true } })).catch(() => {});
    context.changed();
    if (result.refused.length > 0) {
      await change(context, accountId, [draftId], () => ({ update: { 'keywords/parewa-note-refused': true } })).catch(() => {});
      throw new SendError('partly', `Not delivered to ${why}. It went to the other recipients, and a copy is in Sent.`);
    }
    return result.taken ? 'sent' : 'accepted';
  }

  async function waitForSubmission(submissionId: Id): Promise<Delivery> {
    const found = held.get(submissionId);
    if (!found) throw new SendError('unknown', 'Check Sent to see whether the message left.');
    const started = context.epoch();
    let pause = 500;
    for (;;) {
      await wait(Math.max(0, Math.min(500, found.sendAt - Date.now())) || pause);
      if (found.cancelled) return 'cancelled';
      // Signed out: there is nobody to tell.
      if (context.epoch() !== started) return new Promise<Delivery>(() => {});
      if (Date.now() < found.sendAt) continue;
      let result: Submitted | undefined;
      try {
        [result] = await submissions(found.accountId, [submissionId]);
        if (result && (result.undoStatus === 'final' || (result.undoStatus === 'pending' && result.taken))) return await settle(found.accountId, found.draftId, result);
      } catch (error) {
        if (!(error instanceof MailError && error.code === 'offline')) throw error;
        // Unreachable: say nothing either way, and ask again.
        pause = Math.min(10_000, pause * 2);
        continue;
      }
      if (!result) throw new SendError('unknown', 'The server no longer lists this message. Check Sent to see whether it left.');
      if (result.undoStatus === 'canceled') return 'cancelled';
      if (Date.now() > found.sendAt + PATIENCE) throw new SendError('queued', 'Your server has the message and is still trying to deliver it. It is not confirmed as sent.');
      pause = Math.min(5000, pause + 500);
    }
  }

  async function recoverSubmissions(accountId: Id): Promise<Submission[]> {
    if (((await context.limits()).identities.get(accountId) ?? []).length === 0) return [];
    const since = new Date(Date.now() - 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
    const pending = await query(accountId, { undoStatus: 'pending' });
    const refused = (await query(accountId, { undoStatus: 'final', after: since })).filter((each) => each.refused.length > 0);
    if (refused.length > 0) {
      const answer = await context.one('Email/get', { accountId, ids: refused.map((each) => each.emailId), properties: ['id', 'mailboxIds', 'keywords'] });
      const box = await sentBox(accountId);
      // Still filed as sent, and not yet reported.
      const unseen = new Set(records(answer.list).filter((email) => record(email.mailboxIds)[box] && !record(email.keywords)['parewa-note-refused']).map((email) => String(email.id)));
      pending.push(...refused.filter((each) => unseen.has(each.emailId)));
    }
    return pending.map((each) => hold(accountId, each.emailId, each.id, each.sendAt));
  }

  async function uploadBlob(accountId: Id, file: File, onProgress: (ratio: number) => void): Promise<Attachment> {
    const { maxUpload, upload } = await context.limits();
    if (file.size > maxUpload) throw new MailError('tooLarge', `Larger than the ${Math.floor(maxUpload / 1_000_000)} MB limit.`);
    const type = parse.mediaType(file.type);
    const body = new Uint8Array(await file.arrayBuffer());
    const answer = await context.send(upload.replace('{accountId}', encodeURIComponent(accountId)), { method: 'POST', headers: { 'Content-Type': type }, body });
    if (typeof answer.blobId !== 'string') throw new MailError('blob', 'The server did not keep the file.');
    onProgress(1);
    return { blobId: answer.blobId, name: parse.fileName(file.name), type, size: file.size };
  }

  /** People from recent mail, outside Junk and Trash. The server can't search parts of addresses. */
  async function people(accountId: Id): Promise<EmailAddress[]> {
    const map = (await context.folders(accountId)).ids;
    const hidden = ['junk', 'trash'].map((role) => map.toServer(role)).filter((id): id is string => Boolean(id));
    const query = await context.one('Email/query', {
      accountId, filter: hidden.length > 0 ? { inMailboxOtherThan: hidden } : {}, sort: [{ property: 'receivedAt', isAscending: false }], limit: 200,
    });
    const answer = await context.one('Email/get', { accountId, ids: ids(query.ids).slice(0, (await context.limits()).maxGet), properties: ['from', 'to', 'cc'] });
    const found = new Map<string, EmailAddress>();
    for (const email of records(answer.list)) {
      for (const address of [...parse.addresses(email.from), ...parse.addresses(email.to), ...parse.addresses(email.cc)]) {
        if (ADDRESS.test(address.email) && !found.has(address.email.toLowerCase())) found.set(address.email.toLowerCase(), address);
      }
    }
    return [...found.values()];
  }

  async function suggestAddresses(accountId: Id, typed: string): Promise<EmailAddress[]> {
    const needle = typed.trim().toLowerCase();
    if (!needle) return [];
    const key = `${context.epoch()}|${context.version()}|${accountId}`;
    if (recent?.key !== key) {
      const loading = people(accountId);
      recent = { key, people: loading };
      loading.catch(() => (recent = null));
    }
    return (await recent.people).filter((address) => `${address.name ?? ''} ${address.email}`.toLowerCase().includes(needle)).slice(0, 5);
  }

  async function updateSignature(accountId: Id, identityId: Id, signature: string): Promise<void> {
    const answer = await context.one('Identity/set', { accountId, update: { [identityId]: { textSignature: signature } } });
    if (!(identityId in record(answer.updated))) throw new MailError('server', `The signature wasn’t saved: ${reason(record(answer.notUpdated)[identityId])}.`);
    context.forgetSession();
    context.changed();
  }

  return {
    forget,
    saveDraft, getDraft, discardDraft, submitDraft, cancelSubmission, waitForSubmission, recoverSubmissions, uploadBlob, suggestAddresses, updateSignature,
    draftNotice(key: string): string | null {
      const notice = notices.get(key) ?? null;
      notices.delete(key);
      return notice;
    },
    sendError: (emailId: Id) => refusals.get(emailId) ?? null,
  };
}
