import { mail, type Id } from '../mail';
import { toMailError } from './resource';
import { showToast } from './toasts';

const HOLD_SECONDS = 8;

/** One click: block now, send the unsubscribe request once the undo time is over. */
export async function blockSender(accountId: Id, subscriptionId: Id, name: string): Promise<void> {
  try {
    const subscription = (await mail.getSubscriptions(accountId)).find((item) => item.id === subscriptionId);
    await mail.unsubscribeAndBlock(accountId, subscriptionId, HOLD_SECONDS);
    showToast({
      message: subscription?.oneClick ? `Unsubscribing from ${name}. Anything that still arrives goes to Junk.` : `${name} is blocked. It offers no one-click unsubscribe, so new mail goes to Junk.`,
      until: Date.now() + HOLD_SECONDS * 1000,
      action: { label: 'Undo', run: () => void unblockSender(accountId, subscriptionId, null) },
    });
  } catch (error) {
    showToast({ message: `Couldn’t block ${name}. ${toMailError(error).message}`, tone: 'error' });
  }
}

export async function unblockSender(accountId: Id, subscriptionId: Id, name: string | null): Promise<void> {
  try {
    await mail.unblock(accountId, subscriptionId);
    if (name) showToast({ message: `${name} is unblocked. To get its newsletter again you may need to sign up again.` });
  } catch (error) {
    showToast({ message: toMailError(error).message, tone: 'error' });
  }
}
