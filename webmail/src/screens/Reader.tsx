import { backend } from '#backend';
import { Archive, ArrowDown, ArrowLeft, ArrowUp, ChevronDown, FolderInput, Mail, OctagonAlert, Star, Trash, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Attachments } from '../components/Attachments';
import { hasRemoteImages, MessageBody } from '../components/MessageBody';
import { Avatar, Button, ErrorState, IconButton, Loading, Menu, Notice } from '../components/ui';
import { mail, shownIn, type Account, type Email, type Id, type Mailbox, type SenderChecks, type Thread } from '../mail';
import { openComposer, openDraft, replyDraft } from '../state/composer';
import { count, displayName, longDate, peopleList, shortDate } from '../state/format';
import { useHotkeys } from '../state/hotkeys';
import { prefsStore, setPrefs } from '../state/prefs';
import { useResource } from '../state/resource';
import type { ThreadActions } from '../state/threadActions';
import { blockSender } from '../state/newsletters';

function checksText(checks: SenderChecks): string {
  if (checks.dmarc === 'pass') return 'The sender’s domain is confirmed (DMARC passed).';
  return checks.dmarc === 'fail' ? 'The sender’s domain is not confirmed (DMARC failed).' : 'The sender’s domain publishes no DMARC policy.';
}

/** Where a reply would go, when that is not where the message came from. */
const replyElsewhere = (email: Email) =>
  (email.replyTo ?? []).map((address) => address.email).filter((address) => !email.from.some((from) => from.email.toLowerCase() === address.toLowerCase()));

function Details({ email }: { email: Email }) {
  const rows: [string, string][] = [
    ['From', email.from.map((a) => `${displayName(a)} <${a.email}>`).join(', ')],
    ['To', email.to.map((a) => a.email).join(', ')],
    ...(replyElsewhere(email).length > 0 ? [['Reply-To', replyElsewhere(email).join(', ')] as [string, string]] : []),
    ...(email.cc.length > 0 ? [['Cc', email.cc.map((a) => a.email).join(', ')] as [string, string]] : []),
    ['Date', longDate(email.receivedAt)],
    ...(email.checks ? [['Checks', `SPF ${email.checks.spf}, DKIM ${email.checks.dkim}, DMARC ${email.checks.dmarc}`] as [string, string]] : []),
  ];
  return (
    <dl className="message-details">
      {rows.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
      {email.checks && <p className="hint">{checksText(email.checks)}</p>}
    </dl>
  );
}

/** What to say about text taken out of HTML. A message is never just blank without a reason. */
function htmlNote(email: Email): string {
  if (!email.textBody?.trim()) return 'This message was sent as HTML only, and no text could be taken from it. It can’t be shown yet.';
  if (email.textMayBeMissing) return 'This message was sent as HTML only. Here is its text, but some may be missing: the HTML is incomplete or unusual.';
  return 'This message was sent as HTML only. Here is its text; formatting and images are not shown yet.';
}

interface MessageProps {
  account: Account;
  email: Email;
  startOpen: boolean;
  onJunk: () => void;
  onNotJunk: (() => void) | null;
  onUnlock: () => void;
}

function Message({ account, email, startOpen, onJunk, onNotJunk, onUnlock }: MessageProps) {
  const prefs = prefsStore.use();
  const [open, setOpen] = useState(startOpen);
  const [details, setDetails] = useState(false);
  const [imagesShown, setImagesShown] = useState(false);
  const sender = email.from[0];
  const phishing = email.warning?.kind === 'phishing';
  const trusted = prefs.remoteImages === 'always' || prefs.trustedSenders.includes(sender?.email ?? '');
  const showImages = !email.warning && (imagesShown || trusted);
  const isLocked = email.encrypted && email.textBody === null && email.htmlBody === null;

  if (email.keywords.$draft) {
    return (
      <article className="message message-draft">
        <p><strong>Draft</strong><span>{email.preview || 'Nothing written yet'}</span></p>
        <Button onClick={() => void openDraft(account.id, email.id)}>Continue writing</Button>
      </article>
    );
  }

  return (
    <article className="message" data-open={open || undefined} aria-label={`Message from ${displayName(sender)}`}>
      <header className="message-header">
        <Avatar address={sender} />
        <div className="message-who">
          <h2>
            <button type="button" className="message-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{displayName(sender)}</button>
            {email.keywords.$draft && <span className="message-address">Draft</span>}
            {open && sender?.name && <span className="message-address">{sender.email}</span>}
          </h2>
          {open ? (
            <button type="button" className="message-to" aria-expanded={details} onClick={() => setDetails(!details)}>
              <span>To {peopleList([...email.to, ...email.cc]) || 'no one'}</span>
              <ChevronDown size={14} aria-hidden="true" />
              <span className="visually-hidden">Message details</span>
            </button>
          ) : (
            <p className="message-snippet">{isLocked ? 'Encrypted message' : email.preview}</p>
          )}
        </div>
        <time dateTime={email.receivedAt} title={longDate(email.receivedAt)}>{shortDate(email.receivedAt)}</time>
      </header>
      {open && (
        <div className="message-body">
          {details && <Details email={email} />}
          {replyElsewhere(email).length > 0 && <p className="hint">Replies go to {replyElsewhere(email).join(', ')}</p>}
          {phishing && (
            <Notice
              tone="danger" title="This message looks like phishing"
              actions={<Button onClick={onJunk}>Move to Junk</Button>}
            >
              <ul>{email.warning?.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
              <p>Links and images are off. Don’t reply or enter a password.</p>
            </Notice>
          )}
          {email.warning?.kind === 'spam' && (
            <Notice title="Suspected spam" actions={onNotJunk && <Button onClick={onNotJunk}>Not junk</Button>}>
              <p>{email.warning.reasons.join(' ')}</p>
            </Notice>
          )}
          {!email.warning && hasRemoteImages(email.htmlBody) && !showImages && (
            <Notice
              actions={
                <>
                  <Button onClick={() => setImagesShown(true)}>Load images</Button>
                  <Button onClick={() => setPrefs({ trustedSenders: [...prefs.trustedSenders, sender?.email ?? ''] })}>Always for this sender</Button>
                </>
              }
            >
              <p>Images are blocked. Loading them can tell the sender you opened this.</p>
            </Notice>
          )}
          {isLocked ? (
            <div className="locked-message">
              {email.keyLost ? (
                <><h3>This message can’t be opened</h3><p>It was encrypted with a key that was lost and replaced. Only the sender, subject and date can still be read.</p></>
              ) : (
                <><h3>This message is encrypted</h3><p>Unlock your mailbox to read the text and see any attachments. The sender, subject and date are not encrypted.</p><Button variant="primary" onClick={onUnlock}>Unlock mailbox</Button></>
              )}
            </div>
          ) : (
            <>
              {email.htmlOnly && <p className="hint">{htmlNote(email)}</p>}
              <MessageBody email={email} showImages={showImages} />
              {email.truncated && <p className="hint">This message is too long to show in full.</p>}
              <Attachments accountId={account.id} attachments={email.attachments} />
            </>
          )}
        </div>
      )}
    </article>
  );
}

interface ReaderProps {
  account: Account;
  threadId: Id;
  mailboxes: Mailbox[];
  actions: ThreadActions;
  /** Search results come from many folders, so the folder is named. */
  inSearch: boolean;
  /** The mailbox on screen, or null for a search. */
  view: Id | null;
  onBack: () => void;
  onPrevious: (() => void) | null;
  onNext: (() => void) | null;
}

/** An arrow when the conversation covers the list, a cross when it sits beside it. */
const BackButtons = ({ onBack }: { onBack: () => void }) => (
  <>
    <IconButton className="back" label="Back to list" icon={ArrowLeft} onClick={onBack} />
    <IconButton className="close" label="Close conversation" shortcut="Esc" icon={X} onClick={onBack} />
  </>
);

export function Reader(props: ReaderProps) {
  const { account, threadId, onBack } = props;
  const thread = useResource(`${account.id}/${threadId}`, () => mail.getThread(account.id, threadId));
  useHotkeys({ Escape: onBack });
  if (thread.status !== 'ready') {
    return (
      <div className="reader">
        <div className="bar reader-bar"><BackButtons onBack={onBack} /></div>
        {thread.status === 'loading' ? <div className="thread"><Loading label="Loading conversation" rows={7} /></div> : <ErrorState what="this conversation" error={thread.error} onRetry={thread.reload} />}
      </div>
    );
  }
  return <OpenThread {...props} thread={thread.data} />;
}

function OpenThread({ account, threadId, thread, mailboxes, actions, inSearch, view, onBack, onPrevious, onNext }: ReaderProps & { thread: Thread }) {
  const [unlocking, setUnlocking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const received = thread.emails.filter((email) => !email.keywords.$draft);
  const last = received.at(-1);
  const flagged = thread.emails.some((email) => shownIn(email.mailboxIds, view) && email.keywords.$flagged);
  const inJunk = Boolean(thread.mailboxIds.junk);
  const inTrash = Boolean(thread.mailboxIds.trash);
  const subscriptionId = last?.subscriptionId;

  // Runs once per opened conversation, so "mark as unread" is not undone straight away.
  const onOpen = useEffectEvent(() => {
    heading.current?.focus({ preventScroll: true });
    if (thread.emails.some((email) => shownIn(email.mailboxIds, view) && !email.keywords.$seen)) {
      // Offline it simply stays unread; nothing for the reader to act on.
      mail.setKeyword(account.id, [threadId], '$seen', true, view).catch(() => {});
    }
  });
  useEffect(() => onOpen(), [threadId]);

  const reply = (kind: 'reply' | 'replyAll' | 'forward') => {
    if (last && !thread.locked) openComposer(replyDraft(account, last, kind));
  };
  useHotkeys({ r: () => reply('reply'), a: () => reply('replyAll'), f: () => reply('forward') });

  const folders = mailboxes.filter((mailbox) => !thread.mailboxIds[mailbox.id] && mailbox.role !== 'drafts' && mailbox.role !== 'sent');
  const facts = [
    ...(inSearch ? mailboxes.filter((mailbox) => thread.mailboxIds[mailbox.id] && mailbox.role !== 'drafts').map((mailbox) => mailbox.name) : []),
    ...(received.length > 1 ? [count(received.length, 'message')] : []),
    ...(thread.emails.some((email) => email.encrypted) ? ['Stored encrypted'] : []),
  ];
  const ids = [threadId];

  return (
    <section className="reader" aria-label="Conversation">
      <div className="bar reader-bar">
        <BackButtons onBack={onBack} />
        <IconButton className="step" label="Previous conversation" shortcut="K" icon={ArrowUp} disabled={!onPrevious} onClick={() => onPrevious?.()} />
        <IconButton className="step" label="Next conversation" shortcut="J" icon={ArrowDown} disabled={!onNext} onClick={() => onNext?.()} />
        <span className="gap" />
        {inTrash || inJunk ? (
          <Button onClick={() => actions.move(ids, 'inbox')}>{inJunk ? 'Not junk' : 'Move to Inbox'}</Button>
        ) : (
          <IconButton label="Archive" shortcut="E" icon={Archive} onClick={() => actions.move(ids, 'archive')} />
        )}
        <Menu label="Move to" icon={FolderInput} align="end" items={folders.map((mailbox) => ({ label: mailbox.name, onSelect: () => actions.move(ids, mailbox.id) }))} />
        {!inTrash && !inJunk && <IconButton label="Move to Junk" shortcut="!" icon={OctagonAlert} onClick={() => actions.move(ids, 'junk')} />}
        <IconButton label={inTrash ? 'Delete forever' : 'Delete'} shortcut="#" icon={Trash} onClick={() => actions.remove(ids)} />
        <IconButton label="Mark as unread" shortcut="U" icon={Mail} onClick={() => actions.markUnread(ids)} />
        <IconButton label={flagged ? 'Remove star' : 'Add star'} shortcut="S" icon={Star} filled={flagged} aria-pressed={flagged} onClick={() => actions.star(ids, !flagged)} />
      </div>
      <div className="thread">
        <header className="thread-header">
          <h1 ref={heading} tabIndex={-1} dir="auto">{thread.subject || 'No subject'}</h1>
          {facts.length > 0 && <p className="hint">{facts.join(', ')}</p>}
        </header>
        {subscriptionId && (
          <Notice
            actions={<Button onClick={() => void blockSender(account.id, subscriptionId, displayName(last.from[0]))}>Unsubscribe &amp; Block</Button>}
          >
            <p>You get this newsletter from {displayName(last.from[0])}.</p>
          </Notice>
        )}
        {thread.emails.map((email) => (
          <Message
            key={email.id} account={account} email={email} startOpen={email === last || !email.keywords.$seen}
            onJunk={() => actions.move(ids, 'junk')} onNotJunk={inJunk ? () => actions.move(ids, 'inbox') : null} onUnlock={() => setUnlocking(true)}
          />
        ))}
        {last && !thread.locked && !last.warning && (
          <div className="reply-bar">
            <Button variant="primary" onClick={() => reply('reply')}>Reply</Button>
            {last.to.length + last.cc.length > 1 && <Button onClick={() => reply('replyAll')}>Reply all</Button>}
            <Button onClick={() => reply('forward')}>Forward</Button>
          </div>
        )}
      </div>
      {unlocking && backend.parts && <backend.parts.UnlockDialog accountId={account.id} onClose={() => setUnlocking(false)} />}
    </section>
  );
}
