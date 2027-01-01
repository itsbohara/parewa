/**
 * Changes to mail that is already there. Each one reads the messages as they are now, and
 * writes with `ifInState`, so that a change made elsewhere in between is read again rather
 * than overwritten. What could not be changed is reported message by message.
 */
import { MailError, PartialError, shownIn, type Id, type Keyword, type TrashContents, type UndoState } from '../types';
import { chunks, JmapError, type Context } from './context';
import { ids, line, record, records, type Json } from './parse';

export interface Current {
  id: Id;
  mailboxIds: Record<Id, true>;
  keywords: Record<string, true>;
  subject: string;
}

export type Step = { update: Json } | { destroy: true } | { fail: string } | null;

export interface Outcome {
  /** What was changed, with the message as it was before. */
  done: { before: Current; patch: Json | null }[];
  failed: { subject: string; reason: string }[];
}

const REASONS: Record<string, string> = {
  notFound: 'it no longer exists',
  forbidden: 'not allowed',
  overQuota: 'the mailbox is full',
  tooManyMailboxes: 'too many folders',
};
export const reason = (error: unknown): string => {
  const type = line(record(error).type, 60);
  return REASONS[type] ?? (line(record(error).description, 200) || type || 'no answer');
};

export async function change(context: Context, accountId: Id, emailIds: Id[], plan: (email: Current) => Step): Promise<Outcome> {
  const { maxSet, maxGet } = await context.limits();
  const outcome: Outcome = { done: [], failed: [] };
  try {
    for (const part of chunks(emailIds, Math.min(maxSet, maxGet))) {
      for (let attempt = 0; ; attempt += 1) {
        const answer = await context.one('Email/get', { accountId, ids: part, properties: ['id', 'mailboxIds', 'keywords', 'subject'] });
        const found = records(answer.list).map((email): Current => ({
          id: String(email.id), subject: line(email.subject, 80),
          mailboxIds: record(email.mailboxIds) as Record<Id, true>, keywords: record(email.keywords) as Record<string, true>,
        }));
        const failed = ids(answer.notFound).map(() => ({ subject: '', reason: REASONS.notFound as string }));
        const update: Record<Id, Json> = {};
        const destroy: Id[] = [];
        for (const email of found) {
          const step = plan(email);
          if (!step) continue;
          if ('fail' in step) failed.push({ subject: email.subject, reason: step.fail });
          else if ('destroy' in step) destroy.push(email.id);
          else update[email.id] = step.update;
        }
        if (destroy.length === 0 && Object.keys(update).length === 0) {
          outcome.failed.push(...failed);
          break;
        }
        let result: Json;
        try {
          result = await context.one('Email/set', { accountId, ifInState: String(answer.state), ...(Object.keys(update).length > 0 ? { update } : {}), ...(destroy.length > 0 ? { destroy } : {}) });
        } catch (error) {
          // Something changed since the read (new mail counts too): read again.
          if (error instanceof JmapError && error.type === 'stateMismatch') {
            if (attempt < 5) continue;
            throw new MailError('conflict', 'The mailbox kept changing. Try again.');
          }
          throw error;
        }
        outcome.failed.push(...failed);
        for (const email of found) {
          const error = record(result.notUpdated)[email.id] ?? record(result.notDestroyed)[email.id];
          if (error) outcome.failed.push({ subject: email.subject, reason: reason(error) });
          else if (update[email.id]) outcome.done.push({ before: email, patch: update[email.id] as Json });
          else if (destroy.includes(email.id)) outcome.done.push({ before: email, patch: null });
        }
        break;
      }
    }
  } catch (error) {
    if (outcome.done.length === 0) throw error;
    context.changed();
    throw new PartialError(`Only ${outcome.done.length} of ${emailIds.length} messages were changed. ${error instanceof Error ? error.message : ''}`, {});
  }
  if (outcome.done.length > 0) context.changed();
  return outcome;
}

function report(outcome: Outcome, verb: string, undo: UndoState): UndoState {
  const { done, failed } = outcome;
  if (failed.length === 0) return undo;
  const named = failed.slice(0, 3).map((each) => (each.subject ? `“${each.subject}”: ${each.reason}` : each.reason));
  const more = failed.length > 3 ? `, and ${failed.length - 3} more` : '';
  const message = `${failed.length} of ${done.length + failed.length} messages couldn’t be ${verb} (${named.join('; ')}${more}).`;
  if (done.length === 0) throw new MailError('conflict', message);
  throw new PartialError(message, undo);
}

export function actions(context: Context) {
  /** How to take back each change, kept beside the `UndoState` the screens hold. */
  const undone = new WeakMap<UndoState, Map<Id, { before: Current; patch: Json }>>();

  async function threadEmails(accountId: Id, threadIds: Id[]): Promise<Id[][]> {
    const { maxGet } = await context.limits();
    const answers = await Promise.all(chunks(threadIds, maxGet).map((part) => context.one('Thread/get', { accountId, ids: part })));
    return answers.flatMap((answer) => records(answer.list).map((thread) => ids(thread.emailIds)));
  }

  function remember(map: Awaited<ReturnType<Context['folders']>>['ids'], done: Outcome['done']): UndoState {
    const undo: UndoState = {};
    const back = new Map<Id, { before: Current; patch: Json }>();
    for (const { before, patch } of done) {
      if (!patch) continue;
      back.set(before.id, { before, patch });
      undo[before.id] = {
        mailboxIds: Object.fromEntries(Object.keys(before.mailboxIds).map((id) => [map.toApp(id), true as const])),
        keywords: before.keywords,
      };
    }
    undone.set(undo, back);
    return undo;
  }

  /** Runs `plan` over every message of the threads. A thread with nothing left to act on is reported. */
  async function overThreads(accountId: Id, threadIds: Id[], verb: string, wanted: (email: Current) => boolean, plan: (email: Current) => Step, reportGone = true): Promise<UndoState> {
    const threads = await threadEmails(accountId, threadIds);
    const threadOf = new Map(threads.flatMap((emails, at) => emails.map((id) => [id, at] as const)));
    const matched = new Set<number>();
    const outcome = await change(context, accountId, threads.flat(), (email) => {
      if (!wanted(email)) return null;
      matched.add(threadOf.get(email.id) ?? -1);
      return plan(email);
    });
    const gone = reportGone ? threadIds.length - matched.size : 0;
    for (let n = 0; n < gone; n += 1) outcome.failed.push({ subject: '', reason: 'already moved or deleted somewhere else' });
    // What is on screen is out of date: load it again.
    if (outcome.failed.length > 0) context.changed();
    const map = (await context.folders(accountId)).ids;
    return report(outcome, verb, remember(map, outcome.done));
  }

  const server = async (accountId: Id, appId: Id) => (await context.folders(accountId)).ids.toServer(appId);

  async function trashBox(accountId: Id): Promise<Id> {
    const trash = await server(accountId, 'trash');
    if (!trash) throw new MailError('notFound', 'There is no Trash folder.');
    return trash;
  }

  async function allIn(accountId: Id, mailbox: Id): Promise<Id[]> {
    const found = new Set<Id>();
    for (let position = 0; ; ) {
      const answer = await context.one('Email/query', { accountId, filter: { inMailbox: mailbox }, position, limit: 500, calculateTotal: true });
      const page = ids(answer.ids);
      page.forEach((id) => found.add(id));
      position += page.length;
      if (page.length === 0 || position >= Number(answer.total)) return [...found];
    }
  }

  return {
    async setKeyword(accountId: Id, threadIds: Id[], keyword: Keyword, on: boolean, view: Id | null = null): Promise<UndoState> {
      const sent = await server(accountId, 'sent');
      const map = (await context.folders(accountId)).ids;
      const shown = (email: Current) => shownIn(Object.fromEntries(Object.keys(email.mailboxIds).map((id) => [map.toApp(id), true as const])), view);
      return overThreads(accountId, threadIds, 'changed', shown, (email) => {
        // Removing a mark leaves the writer's own sent messages alone, except when looking at them.
        if (!on && view !== 'sent' && sent && email.mailboxIds[sent]) return null;
        if (Boolean(email.keywords[keyword]) === on) return null;
        return { update: { [`keywords/${keyword}`]: on ? true : null } };
      });
    },

    async moveThreads(accountId: Id, threadIds: Id[], from: Id | null, to: Id): Promise<UndoState> {
      const target = (await server(accountId, to)) ?? (await context.roleMailbox(accountId, to));
      const source = from ? await server(accountId, from) : undefined;
      const kept = await Promise.all([server(accountId, 'sent'), server(accountId, 'drafts')]);
      const movable = (email: Current) => (source ? Boolean(email.mailboxIds[source]) : !kept.some((id) => id && email.mailboxIds[id]));
      return overThreads(accountId, threadIds, 'moved', movable, (email) => {
        if (Object.keys(email.mailboxIds).length === 1 && email.mailboxIds[target]) return null;
        if (!source) return { update: { mailboxIds: { [target]: true } } };
        return source === target ? null : { update: { [`mailboxIds/${source}`]: null, [`mailboxIds/${target}`]: true } };
        // From a search there is no folder it should still be in: a sent message simply stays.
      }, Boolean(source));
    },

    /** Takes a change back, but only where the message is still as that change left it. */
    async restore(accountId: Id, previous: UndoState): Promise<void> {
      const back = undone.get(previous);
      if (!back || back.size === 0) return;
      const outcome = await change(context, accountId, [...back.keys()], (email) => {
        const was = back.get(email.id);
        if (!was) return null;
        const update: Json = {};
        for (const [key, value] of Object.entries(was.patch)) {
          const [kind, name] = key.split('/') as ['mailboxIds' | 'keywords', string | undefined];
          if (name === undefined) {
            const now = Object.keys(email.mailboxIds).sort().join();
            if (now !== Object.keys(value as Json).sort().join()) return { fail: 'changed somewhere else since' };
            update.mailboxIds = was.before.mailboxIds;
          } else {
            if (Boolean(email[kind][name]) !== (value === true)) return { fail: 'changed somewhere else since' };
            update[key] = was.before[kind][name] ? true : null;
          }
        }
        return { update };
      });
      if (outcome.failed.length > 0) context.changed();
      report(outcome, 'restored', {});
    },

    async trashContents(accountId: Id, threadIds: Id[] | null): Promise<TrashContents> {
      const trash = await trashBox(accountId);
      const wanted = threadIds ? (await threadEmails(accountId, threadIds)).flat() : await allIn(accountId, trash);
      const { maxGet } = await context.limits();
      const answers = await Promise.all(chunks(wanted, maxGet).map((part) => context.one('Email/get', { accountId, ids: part, properties: ['id', 'threadId', 'mailboxIds'] })));
      const found = answers.flatMap((answer) => records(answer.list)).filter((email) => record(email.mailboxIds)[trash] === true);
      return { emailIds: found.map((email) => String(email.id)), threadIds: [...new Set(found.map((email) => String(email.threadId)))] };
    },

    /** For good, and only what is still in Trash: a message taken out elsewhere stays. */
    async destroyEmails(accountId: Id, emailIds: Id[]): Promise<void> {
      const trash = await trashBox(accountId);
      const outcome = await change(context, accountId, emailIds, (email) => {
        if (!email.mailboxIds[trash]) return { fail: 'no longer in Trash, so it was kept' };
        // Filed elsewhere too: only this copy goes.
        return Object.keys(email.mailboxIds).length > 1 ? { update: { [`mailboxIds/${trash}`]: null } } : { destroy: true };
      });
      if (outcome.failed.length > 0) context.changed();
      report(outcome, 'deleted', {});
    },

    async createMailbox(accountId: Id, name: string): Promise<Id> {
      const clean = line(name, 100);
      if (!clean) throw new MailError('server', 'Give the folder a name.');
      const answer = await context.one('Mailbox/set', { accountId, create: { new: { name: clean } } });
      const id = record(record(answer.created).new).id;
      if (typeof id !== 'string') {
        const error = record(record(answer.notCreated).new);
        throw new MailError('server', error.type === 'alreadyExists' ? 'A folder with this name already exists.' : `The folder wasn’t created: ${reason(error)}.`);
      }
      context.changed();
      return (await context.folders(accountId)).ids.toApp(id);
    },
  };
}
