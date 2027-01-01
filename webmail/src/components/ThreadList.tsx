import { Archive, Lock, Paperclip, Star, Trash } from 'lucide-react';
import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { mail, type Id, type ThreadSummary } from '../mail';
import { count, displayName, longDate, peopleList, shortDate } from '../state/format';
import { PHONE, useMedia } from '../state/media';
import { prefsStore } from '../state/prefs';
import { Avatar, IconButton } from './ui';

export interface RowActions {
  toggleSelect: (id: Id, range: boolean) => void;
  star: (thread: ThreadSummary) => void;
  archive: (id: Id) => void;
  remove: (id: Id) => void;
  open: (thread: ThreadSummary) => void;
}

interface RowProps {
  thread: ThreadSummary;
  index: number;
  total: number;
  top: number;
  height: number;
  link: string;
  selected: boolean;
  selecting: boolean;
  open: boolean;
  current: boolean;
  showRecipients: boolean;
  actions: RowActions;
}

const Row = memo(function Row({ thread, index, total, top, height, link, selected, selecting, open, current, showRecipients, actions }: RowProps) {
  const who = showRecipients || thread.draftId ? (thread.to.length > 0 ? `To: ${peopleList(thread.to)}` : 'No recipient') : displayName(thread.from[0]);
  const subject = thread.subject || 'No subject';
  const tabIndex = current ? 0 : -1;
  return (
    <li
      className="row" style={{ transform: `translateY(${top}px)`, height }} aria-setsize={total} aria-posinset={index + 1}
      data-unread={thread.unread || undefined} data-open={open || undefined} data-selected={selected || undefined} data-selecting={selecting || undefined}
    >
      {mail.readOnly ? (
        <span className="row-select"><Avatar address={showRecipients ? thread.to[0] : thread.from[0]} /></span>
      ) : (
        <label className="row-select">
          <input type="checkbox" checked={selected} tabIndex={tabIndex} aria-label={`Select: ${subject}`} onChange={(event) => actions.toggleSelect(thread.id, (event.nativeEvent as MouseEvent).shiftKey)} />
          <Avatar address={showRecipients || thread.draftId ? thread.to[0] : thread.from[0]} />
        </label>
      )}
      <a
        className="row-link" href={link} data-thread={thread.id} tabIndex={tabIndex} aria-current={open || undefined}
        onClick={(event) => {
          if (!thread.draftId || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          actions.open(thread);
        }}
      >
        <span className="row-who">
          {thread.unread && <span className="visually-hidden">Unread. </span>}
          <span className="row-name">{who}</span>
          {thread.messageCount > 1 && <span className="row-count" aria-label={count(thread.messageCount, 'message')}>{thread.messageCount}</span>}
        </span>
        <span className="row-dot" aria-hidden="true" />
        <span className="row-text">
          <span className="row-subject">
            {thread.sendError && <span className="flag">Not sent</span>}
            {thread.warning === 'phishing' && <span className="flag">Suspicious</span>}
            <span>{subject}</span>
          </span>
          <span className="row-preview">{thread.preview ?? 'Encrypted'}</span>
        </span>
        <span className="row-marks">
          {thread.encrypted && <Lock size={14} role="img" aria-label="Stored encrypted" />}
          {thread.hasAttachment && <Paperclip size={14} role="img" aria-label="Has attachment" />}
          {thread.flagged && <Star size={14} fill="currentColor" role="img" aria-label="Starred" />}
        </span>
        <time className="row-date" dateTime={thread.receivedAt} title={longDate(thread.receivedAt)}>{shortDate(thread.receivedAt)}</time>
      </a>
      {!mail.readOnly && <div className="row-actions">
        <IconButton label={thread.flagged ? 'Remove star' : 'Add star'} aria-pressed={thread.flagged} icon={Star} filled={thread.flagged} tabIndex={tabIndex} onClick={() => actions.star(thread)} />
        {!thread.draftId && (
          <>
            <IconButton label="Archive" icon={Archive} tabIndex={-1} onClick={() => actions.archive(thread.id)} />
            <IconButton label="Delete" icon={Trash} tabIndex={-1} onClick={() => actions.remove(thread.id)} />
          </>
        )}
      </div>}
    </li>
  );
});

interface ThreadListProps {
  label: string;
  threads: ThreadSummary[];
  total: number;
  openId: Id | null;
  cursorId: Id | null;
  selected: ReadonlySet<Id>;
  linkFor: (id: Id) => string;
  showRecipients: boolean;
  actions: RowActions;
  onMove: (step: number) => void;
  onNeed: (rows: number) => void;
}

const OVERSCAN = 6;
/** Row height in rem, so rows grow with the reader's text size. */
const ROW = { comfortable: 3, compact: 2.25 };
/** On a phone the sender, subject and preview are stacked. */
const PHONE_ROW = { comfortable: 4.75, compact: 3.5 };

/** Renders only the rows near the viewport, so thousands of conversations stay smooth. */
export function ThreadList({ label, threads, total, openId, cursorId, selected, linkFor, showRecipients, actions, onMove, onNeed }: ThreadListProps) {
  const { density } = prefsStore.use();
  const phone = useMedia(PHONE);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ first: 0, visible: 14, rem: 16 });
  const height = Math.round((phone ? PHONE_ROW : ROW)[density] * view.rem);
  const start = Math.max(0, view.first - OVERSCAN);
  const end = Math.min(total, view.first + view.visible + OVERSCAN);
  const cursor = Math.max(0, threads.findIndex((thread) => thread.id === (cursorId ?? openId)));
  const need = useEffectEvent(onNeed);

  const measure = () => {
    const element = scroller.current;
    if (!element) return;
    const next = { first: Math.floor(element.scrollTop / height), visible: Math.ceil((element.clientHeight || 900) / height), rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 };
    setView((old) => (old.first === next.first && old.visible === next.visible && old.rem === next.rem ? old : next));
  };
  const remeasure = useEffectEvent(measure);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => remeasure());
    if (scroller.current) observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (end > threads.length && threads.length < total) need(end + 60);
  }, [end, threads.length, total]);

  // Keep the keyboard position in view. The row link takes focus once it is rendered.
  useEffect(() => {
    const element = scroller.current;
    if (!element || !cursorId) return;
    const top = cursor * height;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + height > element.scrollTop + element.clientHeight) element.scrollTop = top + height - element.clientHeight;
    element.querySelector<HTMLElement>(`[data-thread="${CSS.escape(cursorId)}"]`)?.focus({ preventScroll: true });
  }, [cursorId, cursor, height]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    onMove(event.key === 'ArrowDown' ? 1 : -1);
  };

  const indexes = Array.from({ length: Math.max(0, end - start) }, (_, offset) => start + offset);
  // The row that can be reached with Tab is always present, even when scrolled away.
  if (cursor < start || cursor >= end) indexes.push(cursor);

  return (
    // Arrow keys are a shortcut on top of the focusable rows inside.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className="list-scroll" ref={scroller} onScroll={measure} onKeyDown={onKeyDown}>
      <ul className="rows" data-density={density} aria-label={label} style={{ height: total * height }}>
        {indexes.map((index) => {
          const thread = threads[index];
          if (!thread) return <li key={`gap-${index}`} className="row row-gap" aria-hidden="true" style={{ transform: `translateY(${index * height}px)`, height }}><RowSkeleton /></li>;
          return (
            <Row
              key={thread.id} thread={thread} index={index} total={total} top={index * height} height={height} link={linkFor(thread.id)}
              selected={selected.has(thread.id)} selecting={selected.size > 0} open={thread.id === openId} current={index === cursor} showRecipients={showRecipients} actions={actions}
            />
          );
        })}
      </ul>
    </div>
  );
}

function RowSkeleton() {
  return (
    <>
      <span className="skeleton skeleton-avatar" />
      <span className="skeleton skeleton-who" />
      <span className="skeleton skeleton-text" />
    </>
  );
}

export function ThreadListSkeleton() {
  return (
    <div className="list-scroll" role="status">
      <span className="visually-hidden">Loading conversations</span>
      {Array.from({ length: 12 }, (_, index) => <div key={index} className="row-static" aria-hidden="true"><RowSkeleton /></div>)}
    </div>
  );
}
