/**
 * Enough of a JMAP server, in memory, to test the client's changes and sending without
 * Stalwart. Like Stalwart it takes a second submission of the same message, and destroys a
 * message for one request only. Behaviour that matters is proven again on the real server.
 */
import { createJmapMail } from '../mail/jmap/client';
import { createOAuth } from '../mail/jmap/oauth';

type Json = Record<string, unknown>;

export interface FakeEmail {
  id: string;
  threadId: string;
  mailboxIds: Record<string, true>;
  keywords: Record<string, true>;
  [field: string]: unknown;
}

export interface FakeSubmission {
  id: string;
  emailId: string;
  undoStatus: string;
  sendAt: string;
  deliveryStatus: Record<string, { delivered: string; smtpReply: string }>;
}

const ROLES = ['inbox', 'archive', 'drafts', 'sent', 'junk', 'trash'];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

export function fakeJmap() {
  const emails = new Map<string, FakeEmail>();
  const submissions: FakeSubmission[] = [];
  let count = 0;
  let emailState = 0;
  let submissionState = 0;

  const server = {
    emails,
    submissions,
    /** What the next servers say about each recipient. */
    delivered: (() => 'yes') as (recipient: string) => string,
    /** False: a submission is accepted and the message is not moved with it. */
    files: true,
    /** Runs before a method is carried out, as another session might. */
    before: null as null | ((method: string, args: Json) => void | Promise<void>),
    asked: [] as [string, Json][],
    /** True: submissions are refused. */
    refuse: false,

    add(patch: Partial<FakeEmail> = {}): FakeEmail {
      const id = `e${++count}`;
      const email: FakeEmail = { id, threadId: `t${count}`, mailboxIds: { inbox: true }, keywords: {}, subject: id, ...patch };
      emails.set(id, email);
      emailState += 1;
      return email;
    },
    touch(id: string, patch: Partial<FakeEmail>) {
      emails.set(id, { ...(emails.get(id) as FakeEmail), ...patch });
      emailState += 1;
    },
    remove(id: string) {
      emails.delete(id);
      emailState += 1;
    },
    submit(emailId: string, recipients: string[], hold = 0): FakeSubmission {
      const made: FakeSubmission = {
        id: `s${++count}`, emailId, undoStatus: hold > 0 ? 'pending' : 'final', sendAt: new Date(Date.now() + hold * 1000).toISOString(),
        deliveryStatus: Object.fromEntries(recipients.map((each) => [each, { delivered: server.delivered(each), smtpReply: server.delivered(each) === 'no' ? '550 no such mailbox' : '250 ok' }])),
      };
      submissions.push(made);
      submissionState += 1;
      return made;
    },
    /** One signed-in page. */
    client() {
      sessionStorage.setItem('parewa.oauth', JSON.stringify({ refreshToken: 'r' }));
      const auth = createOAuth({ clientId: 'parewa-webmail', redirectUri: () => '', fetch: request });
      return createJmapMail({ auth, fetch: request, save: () => {} }).client;
    },
  };

  function patch(email: FakeEmail, changes: Json): void {
    const next = { ...email, mailboxIds: { ...email.mailboxIds }, keywords: { ...email.keywords } };
    for (const [key, value] of Object.entries(changes)) {
      const [kind, name] = key.split('/') as ['mailboxIds' | 'keywords', string | undefined];
      if (name === undefined) next[kind] = value as Record<string, true>;
      else if (value === true) next[kind][name] = true;
      else delete next[kind][name];
    }
    emails.set(email.id, next);
    emailState += 1;
  }

  /** A stored message, with the ids the server gives its parts. */
  function stored(create: Json): FakeEmail {
    const attachments = ((create.attachments ?? []) as Json[]).map((part) => ({ ...part, partId: `p${++count}`, blobId: `b${count}`, size: 3 }));
    return server.add({ ...(create as Partial<FakeEmail>), textBody: [{ partId: 'body', type: 'text/plain' }], attachments });
  }

  function answer(method: string, args: Json): [string, Json] {
    const wanted = (args.ids ?? null) as string[] | null;
    const filter = (args.filter ?? {}) as Json;
    const stale = (state: number) => args.ifInState !== undefined && args.ifInState !== String(state);
    if (method === 'Mailbox/get') return [method, { state: '1', list: ROLES.map((role) => ({ id: role, role, name: role, totalEmails: 0 })) }];
    if (method === 'Identity/get') return [method, { list: ['me@example.test', 'other@example.test'].map((email, at) => ({ id: `i${at + 1}`, name: 'Me', email })) }];
    if (method === 'Email/get') {
      const found = (wanted ?? [...emails.keys()]).flatMap((id) => emails.get(id) ?? []);
      return [method, { state: String(emailState), list: found, notFound: (wanted ?? []).filter((id) => !emails.has(id)) }];
    }
    if (method === 'Thread/get') {
      const list = (wanted ?? []).map((id) => ({ id, emailIds: [...emails.values()].filter((email) => email.threadId === id).map((email) => email.id) }));
      return [method, { list: list.filter((thread) => thread.emailIds.length > 0) }];
    }
    if (method === 'Email/query') {
      const found = [...emails.values()].filter((email) => (!filter.inMailbox || email.mailboxIds[filter.inMailbox as string]) && (!filter.hasKeyword || email.keywords[filter.hasKeyword as string]));
      const position = (args.position ?? 0) as number;
      return [method, { ids: found.slice(position, position + ((args.limit ?? 500) as number)).map((email) => email.id), total: found.length }];
    }
    if (method === 'Email/set') {
      if (stale(emailState)) return ['error', { type: 'stateMismatch' }];
      const created = Object.fromEntries(Object.entries((args.create ?? {}) as Record<string, Json>).map(([key, create]) => [key, { id: stored(create).id }]));
      const updated: Json = {};
      const destroyed: string[] = [];
      const notDestroyed: Json = {};
      for (const [id, changes] of Object.entries((args.update ?? {}) as Record<string, Json>)) {
        const email = emails.get(id);
        if (email) {
          patch(email, changes);
          updated[id] = null;
        }
      }
      for (const id of (args.destroy ?? []) as string[]) {
        if (emails.delete(id)) {
          destroyed.push(id);
          emailState += 1;
        } else notDestroyed[id] = { type: 'notFound' };
      }
      return [method, { created, updated, destroyed, notDestroyed }];
    }
    if (method === 'EmailSubmission/get') return [method, { state: String(submissionState), list: submissions.filter((each) => wanted?.includes(each.id)) }];
    if (method === 'EmailSubmission/query') {
      const found = submissions.filter((each) => (filter.emailIds ? (filter.emailIds as string[]).includes(each.emailId) : each.undoStatus === filter.undoStatus));
      return [method, { ids: found.map((each) => each.id) }];
    }
    if (method === 'EmailSubmission/set') {
      if (server.refuse) return [method, { notCreated: Object.fromEntries(Object.keys(args.create as Json).map((key) => [key, { type: 'forbiddenToSend' }])) }];
      if (stale(submissionState)) return ['error', { type: 'stateMismatch' }];
      const created: Json = {};
      for (const [key, value] of Object.entries((args.create ?? {}) as Record<string, { emailId: string; envelope: { mailFrom: { parameters: { HOLDFOR?: string } | null }; rcptTo: { email: string }[] } }>)) {
        const made = server.submit(value.emailId, value.envelope.rcptTo.map((each) => each.email), Number(value.envelope.mailFrom.parameters?.HOLDFOR ?? 0));
        created[key] = { id: made.id };
        const email = emails.get(value.emailId);
        const changes = (args.onSuccessUpdateEmail as Record<string, Json> | undefined)?.[`#${key}`];
        if (server.files && email && changes) patch(email, changes);
      }
      return [method, { created }];
    }
    return ['error', { type: 'unknownMethod' }];
  }

  const request: typeof fetch = async (input, init) => {
    const path = String(input);
    if (path === '/auth/token') return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    if (path === '/jmap/session') {
      return json({
        capabilities: { 'urn:ietf:params:jmap:core': {}, 'urn:ietf:params:jmap:submission': {} },
        accounts: { a: { name: 'me@example.test', accountCapabilities: { 'urn:ietf:params:jmap:mail': {}, 'urn:ietf:params:jmap:submission': { maxDelayedSend: 999 } } } },
      });
    }
    const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: [string, Json, string][] };
    const methodResponses = [];
    for (const [method, args, tag] of methodCalls) {
      server.asked.push([method, args]);
      await server.before?.(method, args);
      methodResponses.push([...answer(method, args), tag]);
    }
    return json({ methodResponses });
  };

  return server;
}
