/**
 * The only requests this client can send: these methods, with these argument shapes.
 * `call` refuses anything else before it leaves the page. The OAuth `mail` scope allows far
 * more than this (there is no narrower one), so this list is what keeps a mistake in the
 * code above from, say, adding a forwarding script or destroying a folder.
 */
import { MailError } from '../types';

type Check = (value: unknown) => boolean;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** An object with these keys only. Keys ending in "?" may be left out. */
const shape = (fields: Record<string, Check>): Check => (value) => {
  if (!isRecord(value)) return false;
  const known = new Map(Object.entries(fields).map(([key, check]) => [key.replace('?', ''), { check, optional: key.endsWith('?') }]));
  if (!Object.keys(value).every((key) => known.has(key))) return false;
  return [...known].every(([key, { check, optional }]) => (value[key] === undefined ? optional : check(value[key])));
};

const list = (item: Check, least = 0, most = 1000): Check => (value) => Array.isArray(value) && value.length >= least && value.length <= most && value.every(item);
const map = (key: Check, item: Check): Check => (value) => isRecord(value) && Object.entries(value).every(([k, v]) => key(k) && item(v));
const either = (...checks: Check[]): Check => (value) => checks.some((check) => check(value));
const is = (...wanted: unknown[]): Check => (value) => wanted.includes(value);
const matches = (pattern: RegExp): Check => (value) => typeof value === 'string' && pattern.test(value);

const id = matches(/^[\w-]{1,255}$/);
const ids = list(id);
const bool: Check = (value) => typeof value === 'boolean';
const count: Check = (value) => Number.isInteger(value) && (value as number) >= 0;
const text: Check = (value) => typeof value === 'string';
/** Goes into a mail header or an SMTP command, so nothing that could start a new line. */
// eslint-disable-next-line no-control-regex
const oneLine: Check = (value) => typeof value === 'string' && value.length <= 2000 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value);
export const ADDRESS = /^[^\s\p{Cc}<>()[\]",;:\\@]+@[^\s\p{Cc}<>()[\]",;:\\@]+$/u;
const email = (value: unknown) => matches(ADDRESS)(value) && (value as string).length <= 320;
const addresses = list(shape({ name: either(is(null), oneLine), email }), 0, 500);
/** A draft keeps an address still being typed, but nothing that could make it two. Sending is strict. */
const typed = (value: unknown) => oneLine(value) && (value as string).length <= 320 && !/[<>,;"\\]/.test(value as string);
const draftAddresses = list(shape({ name: either(is(null), oneLine), email: typed }), 0, 500);
const messageIds = either(is(null), list(matches(/^[^\s<>]{1,998}$/), 0, 100));

/** The keywords this app sets. `parewa-…` ones mark its drafts. */
const keyword = /^(\$seen|\$flagged|\$answered|\$forwarded|\$draft|parewa-[a-z]+-[\w-]{1,100})$/;

/** Changes to a message: single keywords and mailboxes, or all its mailboxes at once. */
const patch: Check = (value) =>
  isRecord(value) &&
  Object.entries(value).every(([key, v]) => {
    if (key === 'mailboxIds') return map(id, is(true))(v) && Object.keys(v as object).length > 0;
    const [kind, name, ...rest] = key.split('/');
    if (rest.length > 0 || name === undefined) return false;
    if (kind === 'keywords') return keyword.test(name) && is(true, null)(v);
    return kind === 'mailboxIds' && id(name) && is(true, null)(v);
  });

const draft = shape({
  mailboxIds: (value) => map(id, is(true))(value) && Object.keys(value as object).length === 1,
  keywords: (value) => map(matches(keyword), is(true))(value) && (value as Record<string, unknown>).$draft === true,
  from: list(shape({ name: either(is(null), oneLine), email }), 1, 1),
  'replyTo?': addresses,
  'to?': draftAddresses,
  'cc?': draftAddresses,
  'bcc?': draftAddresses,
  subject: oneLine,
  'inReplyTo?': messageIds,
  'references?': messageIds,
  textBody: list(shape({ partId: is('body'), type: is('text/plain') }), 1, 1),
  bodyValues: shape({ body: shape({ value: text }) }),
  'attachments?': list(shape({ blobId: id, type: matches(/^[\w.+-]{1,60}\/[\w.+-]{1,100}$/), name: oneLine, disposition: is('attachment') }), 0, 100),
});

const filter: Check = shape({
  'inMailbox?': id,
  'inMailboxOtherThan?': ids,
  'text?': text,
  'from?': text,
  'to?': text,
  'subject?': text,
  'hasAttachment?': is(true),
  'hasKeyword?': matches(keyword),
  'notKeyword?': is('$seen'),
});

const envelope = shape({
  mailFrom: shape({ email, parameters: either(is(null), shape({ HOLDFOR: matches(/^\d{1,3}$/) })) }),
  rcptTo: list(shape({ email }), 1, 500),
});

const get = shape({ accountId: id, ids: either(is(null), ids) });
/** A key of `update` may name an object created in the same call (`#s`). */
const reference = matches(/^#?[\w-]{1,255}$/);

const METHODS: Record<string, Check> = {
  'Mailbox/get': get,
  'Thread/get': get,
  'Quota/get': get,
  'Identity/get': get,
  'EmailSubmission/get': get,
  'Email/get': shape({
    accountId: id,
    ids: either(is(null), ids),
    'properties?': list(matches(/^[\w:-]+$/)),
    'fetchTextBodyValues?': bool,
    'fetchHTMLBodyValues?': bool,
    'maxBodyValueBytes?': count,
    'bodyProperties?': list(matches(/^\w+$/)),
  }),
  'Email/query': shape({
    accountId: id,
    'filter?': filter,
    'sort?': list(shape({ property: is('receivedAt'), isAscending: bool })),
    'collapseThreads?': bool,
    'position?': count,
    'limit?': count,
    'calculateTotal?': bool,
  }),
  'EmailSubmission/query': shape({
    accountId: id,
    filter: either(shape({ emailIds: ids }), shape({ undoStatus: is('pending', 'final'), 'after?': matches(/^[\d:TZ-]+$/) })),
  }),
  // A new folder at the top level. No renaming and no deleting.
  'Mailbox/set': shape({
    accountId: id,
    create: map(id, shape({ name: oneLine, 'role?': is('archive', 'drafts', 'sent', 'junk', 'trash') })),
  }),
  // The signature only.
  'Identity/set': shape({ accountId: id, update: map(id, shape({ textSignature: text })) }),
  'Email/set': shape({
    accountId: id,
    'ifInState?': oneLine,
    'create?': map(id, draft),
    'update?': map(id, patch),
    'destroy?': ids,
  }),
  // Send, and stop a held message. Nothing is destroyed here.
  'EmailSubmission/set': shape({
    accountId: id,
    'ifInState?': oneLine,
    'create?': map(id, shape({ identityId: id, emailId: id, envelope })),
    'update?': map(id, shape({ undoStatus: is('canceled') })),
    'onSuccessUpdateEmail?': map(reference, patch),
  }),
};

export function allow(method: string, args: unknown): void {
  const check = Object.prototype.hasOwnProperty.call(METHODS, method) ? METHODS[method] : undefined;
  if (!check?.(args)) throw new MailError('unsupported', `${method} is not allowed with these arguments.`);
}

export const capabilityOf = (method: string): string[] => {
  if (method.startsWith('Quota/')) return ['urn:ietf:params:jmap:quota'];
  return /^(Identity|EmailSubmission)\//.test(method) ? ['urn:ietf:params:jmap:submission'] : [];
};
