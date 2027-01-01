/** What the parts of the JMAP client share. */
import { MailError, type Id } from '../types';
import type * as parse from './parse';
import type { Json } from './parse';

export type Call = [name: string, args: Json, tag: string];

/** The server answered a method with an error, so it did not do it. */
export class JmapError extends MailError {
  readonly type: string;
  constructor(type: string) {
    super(type === 'accountNotFound' ? 'notFound' : 'server', `The mail server could not do that (${type}).`);
    this.type = type;
  }
}

export interface Sender {
  id: Id;
  name: string;
  email: string;
  signature: string;
  replyTo: { name: string | null; email: string }[];
}

export interface Limits {
  maxGet: number;
  maxSet: number;
  maxUpload: number;
  upload: string;
  maxDelay: number;
  identities: Map<Id, Sender[]>;
}

export interface Context {
  call(calls: Call[]): Promise<Json[]>;
  /** One method call. */
  one(method: string, args: Json): Promise<Json>;
  limits(): Promise<Limits>;
  folders(accountId: Id): Promise<ReturnType<typeof parse.mailboxes>>;
  /** The server id of a standard mailbox, which is created if the account lacks it. */
  roleMailbox(accountId: Id, role: string): Promise<Id>;
  /** A request to this page's own origin with the access token. */
  send(path: string, init: RequestInit): Promise<Json>;
  /** Mail was changed: drop what was cached and tell the screens. */
  changed(): void;
  /** Goes up with each change to mail, ours or one a poll saw. */
  version(): number;
  /** Goes up when the session changes, so waiting work can stop. */
  epoch(): number;
  /** Signs the identities and folders to be read again. */
  forgetSession(): void;
}

export const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, at) => items.slice(at * size, (at + 1) * size));
