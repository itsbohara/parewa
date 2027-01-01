import { mail, type Id, type UndoState } from '../mail';
import { count } from './format';
import { toMailError } from './resource';
import { showToast } from './toasts';

export interface ThreadActions {
  move: (ids: Id[], to: Id) => void;
  /** To Trash, or for good when already there. */
  remove: (ids: Id[]) => void;
  star: (ids: Id[], on: boolean) => void;
  markRead: (ids: Id[]) => void;
  markUnread: (ids: Id[]) => void;
}

export async function moveWithUndo(accountId: Id, ids: Id[], from: Id | null, to: Id, toName: string): Promise<boolean> {
  return attempt(`move ${count(ids.length, 'conversation')}`, async () => {
    const previous: UndoState = await mail.moveThreads(accountId, ids, from, to);
    showToast({
      message: `${ids.length === 1 ? 'Conversation' : count(ids.length, 'conversation')} moved to ${toName}`,
      action: { label: 'Undo', run: () => void attempt('undo', () => mail.restore(accountId, previous)) },
    });
  });
}

/** Runs a change and reports a failure in words. Resolves to whether it worked. */
export async function attempt(what: string, run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    showToast({ message: `Couldn’t ${what}. ${toMailError(error).message}`, tone: 'error' });
    return false;
  }
}
