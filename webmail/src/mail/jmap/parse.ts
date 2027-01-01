/**
 * Turns server answers into the app's types. Every field is treated as untrusted:
 * checked for its type, bounded, and stripped of characters that could disguise it.
 */
import type { Attachment, Email, EmailAddress, Id, Keyword, Mailbox, MailboxRole } from '../types';
import { htmlToText, readHtml } from './htmlText';

export { htmlToText };

export type Json = Record<string, unknown>;

export const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const records = (value: unknown): Json[] => list(value).map(record);
export const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
export const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);
export const ids = (value: unknown): Id[] => list(value).filter((id): id is string => typeof id === 'string');

// Control characters, and the bidirectional overrides and isolates that can make
// "gpj.exe" read as "exe.jpg". Joiners stay: Nepali and emoji need them.
// eslint-disable-next-line no-control-regex
const DISGUISE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** One line of server text, safe to show as a label. */
export const line = (value: unknown, limit = 500): string => text(value).replace(/\s+/g, ' ').replace(DISGUISE, '').trim().slice(0, limit);

/** A file name safe to show and to suggest for saving. */
export function fileName(value: unknown): string {
  const cleaned = line(value, 1000).replace(/[/\\:*?"<>|]/g, '_').replace(/^\.+/, '');
  // Not `[. ]+$`, which takes quadratic time on a long run of dots.
  let end = cleaned.length;
  while (end > 0 && (cleaned[end - 1] === '.' || cleaned[end - 1] === ' ')) end -= 1;
  const name = cleaned.slice(0, end);
  if (name.length <= 150) return name || 'attachment';
  // Keep the extension: it says what opening the file will do.
  const extension = /\.[^.]{1,20}$/.exec(name)?.[0] ?? '';
  return name.slice(0, 150 - extension.length) + extension;
}

export const mediaType = (value: unknown): string => (/^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(text(value)) ? text(value).toLowerCase() : 'application/octet-stream');

function date(value: unknown): string {
  const time = Date.parse(text(value));
  return new Date(Number.isNaN(time) ? 0 : time).toISOString();
}

export const addresses = (value: unknown): EmailAddress[] =>
  records(value).slice(0, 500).map((entry) => ({ name: line(entry.name, 200) || null, email: line(entry.email, 320) }));

const KEYWORDS: Keyword[] = ['$seen', '$flagged', '$draft', '$answered', '$forwarded'];

const ROLES: readonly string[] = ['inbox', 'archive', 'drafts', 'sent', 'junk', 'trash'];

/**
 * The screens know the standard mailboxes by role name ("inbox"). Others keep the
 * server id behind a prefix, so a folder can never pass for a standard one.
 */
export interface MailboxIds {
  toApp(serverId: string): Id;
  toServer(appId: Id): string | undefined;
}

export function mailboxes(found: unknown): { list: Mailbox[]; ids: MailboxIds } {
  const entries = records(found).filter((entry) => typeof entry.id === 'string');
  const app = new Map<string, Id>();
  const server = new Map<Id, string>();
  for (const entry of entries) {
    const role = text(entry.role);
    const id = ROLES.includes(role) && !server.has(role) ? role : `m-${String(entry.id)}`;
    app.set(String(entry.id), id);
    server.set(id, String(entry.id));
  }
  const byId = new Map(entries.map((entry) => [String(entry.id), entry]));

  // The sidebar shows two levels: a folder hangs under its highest ordinary ancestor.
  const top = (entry: Json): Id | null => {
    const seen = new Set([String(entry.id)]);
    let highest: Id | null = null;
    for (let parent = text(entry.parentId); parent && byId.has(parent) && !seen.has(parent); parent = text(byId.get(parent)?.parentId)) {
      seen.add(parent);
      const id = app.get(parent) as Id;
      if (id.startsWith('m-')) highest = id;
    }
    return highest;
  };

  return {
    list: entries
      .map((entry): Mailbox => {
        const id = app.get(String(entry.id)) as Id;
        return {
          id, name: line(entry.name, 200) || 'Folder', role: id.startsWith('m-') ? null : (id as MailboxRole), parentId: id.startsWith('m-') ? top(entry) : null,
          sortOrder: number(entry.sortOrder), totalThreads: number(entry.totalThreads), unreadThreads: number(entry.unreadThreads),
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    ids: { toApp: (id) => app.get(id) ?? `m-${id}`, toServer: (id) => server.get(id) },
  };
}

/** Properties for a list row. */
export const SUMMARY = ['id', 'threadId', 'mailboxIds', 'keywords', 'from', 'to', 'subject', 'receivedAt', 'preview', 'hasAttachment'];
/** Properties for reading a message. */
export const FULL = [...SUMMARY, 'cc', 'bcc', 'replyTo', 'header:Delivered-To:asAddresses:all', 'textBody', 'htmlBody', 'attachments', 'bodyValues', 'bodyStructure'];

export function email(found: Json, mailboxIds: MailboxIds): Email {
  const keywords = record(found.keywords);
  const values = record(found.bodyValues);
  const structure = text(record(found.bodyStructure).type).toLowerCase();
  const encrypted = structure === 'multipart/encrypted' || structure === 'application/pkcs7-mime';
  let cut = false;

  // `textBody` lists the HTML part when a message has no plain one, so go by each part's type.
  const read = (parts: unknown, type: string) =>
    records(parts)
      .filter((part) => text(part.type).toLowerCase() === type)
      .map((part) => {
        const value = record(values[text(part.partId)]);
        cut ||= value.isTruncated === true;
        return text(value.value);
      });
  const plain = read(found.textBody, 'text/plain');
  const html = plain.length === 0 ? read([...list(found.textBody), ...list(found.htmlBody)].filter(unique('partId')), 'text/html') : [];
  const extracted = plain.length === 0 && html.length > 0 ? readHtml(html.join('\n')) : null;
  const body = (extracted ? extracted.text : plain.join('\n\n')).replace(/\r\n?/g, '\n');

  return {
    id: text(found.id), threadId: text(found.threadId),
    mailboxIds: Object.fromEntries(Object.keys(record(found.mailboxIds)).map((id) => [mailboxIds.toApp(id), true as const])),
    keywords: Object.fromEntries(KEYWORDS.filter((keyword) => keywords[keyword] === true).map((keyword) => [keyword, true as const])),
    from: addresses(found.from), to: addresses(found.to), cc: addresses(found.cc), bcc: addresses(found.bcc),
    replyTo: addresses(found.replyTo),
    // The server puts its own header first; any the sender wrote come after it.
    deliveredTo: addresses(list(found['header:Delivered-To:asAddresses:all'])[0]),
    subject: line(found.subject, 998), receivedAt: date(found.receivedAt), preview: line(found.preview, 300),
    textBody: encrypted ? 'This message is encrypted. Parewa can’t open it yet.' : body,
    // Never passed on: HTML is not shown until it has a tested sanitizer.
    htmlBody: null,
    htmlOnly: !encrypted && html.length > 0,
    truncated: cut,
    textMayBeMissing: Boolean(extracted?.partial),
    attachments: encrypted ? [] : files(found),
    checks: null, warning: null, subscriptionId: null, encrypted: false, keyLost: false, sendError: null,
  };
}

/**
 * What can be downloaded. A part between two plain-text parts is listed by the server only in
 * `textBody` or `htmlBody` (RFC 8621, section 4.1.4), and the text shown here would lose it.
 * That goes for an image, and for HTML when the message has plain text as well.
 */
export function files(found: Json): Attachment[] {
  const type = (part: Json) => text(part.type).toLowerCase();
  const plain = records(found.textBody).some((part) => type(part) === 'text/plain');
  const inline = [
    ...records(found.textBody).filter((part) => type(part) !== 'text/plain' && (plain || type(part) !== 'text/html')),
    // `htmlBody` alone holds the other version of the same text.
    ...records(found.htmlBody).filter((part) => !['text/plain', 'text/html'].includes(type(part))),
  ];
  const seen = new Set<string>();
  return [...records(found.attachments), ...inline]
    .filter((part) => typeof part.blobId === 'string')
    // By part: two identical files share a blob, and both are shown.
    .filter((part) => {
      const key = text(part.partId) || `blob ${String(part.blobId)}`;
      return seen.has(key) ? false : Boolean(seen.add(key));
    })
    .map((part): Attachment => ({
      blobId: String(part.blobId),
      name: fileName(part.name ?? (type(part) === 'text/html' ? 'part.html' : null)),
      type: mediaType(part.type),
      size: number(part.size),
    }));
}

function unique(key: 'partId') {
  const seen = new Set<string>();
  return (part: unknown) => {
    const id = text(record(part)[key]);
    return seen.has(id) ? false : Boolean(seen.add(id));
  };
}
