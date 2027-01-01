import { Archive, FolderInput, Mail, Menu as MenuIcon, Search, Star, Trash, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Divider } from '../components/Divider';
import { ThreadList, ThreadListSkeleton, type RowActions } from '../components/ThreadList';
import { Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Menu } from '../components/ui';
import { mail, type Account, type EmailFilter, type Id, type Mailbox, type ThreadSummary, type TrashContents } from '../mail';
import { openDraft } from '../state/composer';
import { count } from '../state/format';
import { useHotkeys } from '../state/hotkeys';
import { SPLIT } from '../state/media';
import { openPalette } from '../state/palette';
import { paneStyle } from '../state/panes';
import { prefsStore } from '../state/prefs';
import { useResource } from '../state/resource';
import { href, navigate, type Route } from '../state/router';
import { parseSearch, toggleOperator } from '../state/search';
import { attempt, moveWithUndo, type ThreadActions } from '../state/threadActions';
import { showToast } from '../state/toasts';
import { Reader } from './Reader';
import { SenderTabs } from './Senders';

export type MailRoute = Extract<Route, { name: 'mailbox' | 'search' }>;

interface Props {
  account: Account;
  mailboxes: Mailbox[];
  route: MailRoute;
  onOpenMenu: () => void;
}

const nothing: ReadonlySet<Id> = new Set();

export function SearchField({ query, scope }: { query: string; scope: string }) {
  const input = useRef<HTMLInputElement>(null);
  useHotkeys({ '/': () => input.current?.focus() });
  return (
    <form
      role="search" className="search"
      onSubmit={(event) => {
        event.preventDefault();
        const text = input.current?.value.trim() ?? '';
        if (text) navigate({ name: 'search', query: text, threadId: null });
      }}
    >
      <Search size={16} aria-hidden="true" />
      {/* The key puts the current query back after moving between screens. */}
      <input key={query} ref={input} type="search" name="q" defaultValue={query} placeholder="Search mail" aria-label="Search mail" autoComplete="off" enterKeyHint="search" />
      {query ? <a className="icon-button" href={href({ name: 'mailbox', mailboxId: scope, threadId: null })} aria-label="Clear search" title="Clear search"><X size={14} aria-hidden="true" /></a> : null}
    </form>
  );
}

const operators = [
  { operator: 'is:unread', label: 'Unread' },
  { operator: 'is:starred', label: 'Starred' },
  { operator: 'has:attachment', label: 'Has attachment' },
];

function emptyMessage(route: MailRoute, mailbox: Mailbox | undefined, unreadOnly: boolean): { title: string; text: string } {
  if (route.name === 'search') return { title: 'No matches', text: 'Try fewer words, or a person: from:asha' };
  if (unreadOnly) return { title: 'Nothing unread', text: '' };
  switch (mailbox?.role ?? mailbox?.id) {
    case 'inbox': return { title: 'Inbox is empty', text: 'New mail arrives here.' };
    case 'sent': return { title: 'Nothing sent yet', text: '' };
    case 'drafts': return { title: 'No drafts', text: '' };
    case 'junk': return { title: 'No junk', text: '' };
    case 'trash': return { title: 'Trash is empty', text: '' };
    case 'newsletters': return { title: 'No newsletters', text: 'Mail from lists you subscribe to is collected here.' };
    default: return { title: 'This folder is empty', text: '' };
  }
}

export function MailScreen({ account, mailboxes, route, onOpenMenu }: Props) {
  // A new view starts with nothing selected and the first page.
  const viewKey = `${account.id}|${route.name === 'search' ? `search:${route.query}` : route.mailboxId}`;
  return <MailView key={viewKey} account={account} mailboxes={mailboxes} route={route} onOpenMenu={onOpenMenu} />;
}

function MailView({ account, mailboxes, route, onOpenMenu }: Props) {
  const mailbox = route.name === 'mailbox' ? mailboxes.find((candidate) => candidate.id === route.mailboxId) : undefined;
  const mailboxId = route.name === 'mailbox' ? route.mailboxId : null;
  const { listWidth } = prefsStore.use();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [limit, setLimit] = useState(100);
  const [selected, setSelected] = useState<ReadonlySet<Id>>(nothing);
  const [anchor, setAnchor] = useState<Id | null>(null);
  const [cursorId, setCursorId] = useState<Id | null>(null);
  /** Counted when the dialog opens, and exactly that is deleted. */
  const [confirming, setConfirming] = useState<(TrashContents & { all: boolean }) | null>(null);

  const query = route.name === 'search' ? route.query : '';
  const filter = useMemo<EmailFilter>(
    () => ({ ...(mailboxId ? { inMailbox: mailboxId } : parseSearch(query)), ...(unreadOnly ? { unread: true } : {}) }),
    [mailboxId, query, unreadOnly],
  );
  const list = useResource(`${account.id}/${JSON.stringify(filter)}`, () => mail.queryThreads(account.id, filter, limit), limit);
  const threads = useMemo(() => list.data?.threads ?? [], [list.data]);
  const total = list.data?.total ?? 0;
  const openId = route.threadId;
  const inTrash = mailbox?.role === 'trash';
  const title = route.name === 'search' ? 'Search results' : (mailbox?.name ?? 'Folder');

  const go = (threadId: Id | null, replace = false) => navigate({ ...route, threadId }, { replace });
  const nameOf = (id: Id) => mailboxes.find((candidate) => candidate.id === id)?.name ?? 'folder';

  /** After the open conversation leaves the list, show its neighbour, or the list when only one fits. */
  const leave = (ids: Id[]) => {
    setSelected(nothing);
    setCursorId(null);
    if (!openId || !ids.includes(openId)) return;
    const index = threads.findIndex((thread) => thread.id === openId);
    const rest = (thread: ThreadSummary) => !ids.includes(thread.id) && !thread.draftId;
    const next = threads.slice(index + 1).find(rest) ?? threads.slice(0, Math.max(0, index)).findLast(rest);
    go(window.matchMedia(SPLIT).matches ? (next?.id ?? null) : null, true);
  };

  const confirmDelete = (ids: Id[] | null) =>
    void attempt('delete', async () => {
      const found = await mail.trashContents(account.id, ids);
      if (found.emailIds.length > 0) setConfirming({ ...found, all: ids === null });
      else showToast({ message: 'There is nothing left in Trash to delete.' });
    });
  /** A selection made under one filter must not carry into another, where part of it is hidden. */
  const showOnly = (unread: boolean) => {
    setUnreadOnly(unread);
    setSelected(nothing);
  };

  const actions: ThreadActions = {
    move: (ids, to) => {
      if (ids.length === 0) return;
      void moveWithUndo(account.id, ids, mailboxId, to, nameOf(to)).then((moved) => moved && leave(ids));
    },
    remove: (ids) => {
      if (ids.length === 0) return;
      if (inTrash) confirmDelete(ids);
      else actions.move(ids, 'trash');
    },
    star: (ids, on) => void attempt(on ? 'add the star' : 'remove the star', () => mail.setKeyword(account.id, ids, '$flagged', on, mailboxId)),
    markRead: (ids) => void attempt('mark as read', () => mail.setKeyword(account.id, ids, '$seen', true, mailboxId)).then(() => setSelected(nothing)),
    markUnread: (ids) =>
      void attempt('mark as unread', () => mail.setKeyword(account.id, ids, '$seen', false, mailboxId)).then((done) => {
        if (!done) return;
        setSelected(nothing);
        if (openId && ids.includes(openId)) go(null);
      }),
  };

  const rowActions: RowActions = {
    toggleSelect: (id, range) => {
      setSelected((current) => {
        const next = new Set(current);
        const on = !next.has(id);
        const from = threads.findIndex((thread) => thread.id === anchor);
        const to = threads.findIndex((thread) => thread.id === id);
        const ids = range && from >= 0 ? threads.slice(Math.min(from, to), Math.max(from, to) + 1).map((thread) => thread.id) : [id];
        ids.forEach((each) => (on ? next.add(each) : next.delete(each)));
        return next;
      });
      setAnchor(id);
    },
    star: (thread) => actions.star([thread.id], !thread.flagged),
    archive: (id) => actions.move([id], 'archive'),
    remove: (id) => actions.remove([id]),
    open: (thread) => {
      if (thread.draftId) void openDraft(account.id, thread.draftId);
      else go(thread.id);
    },
  };

  const targets = () => (selected.size > 0 ? [...selected] : openId ? [openId] : cursorId ? [cursorId] : []);
  const step = (by: number) => {
    const at = threads.findIndex((thread) => thread.id === (openId ?? cursorId));
    const next = threads[Math.min(threads.length - 1, Math.max(0, at + by))];
    if (!next) return;
    if (openId && !next.draftId) go(next.id, true);
    setCursorId(next.id);
  };
  const toggleSeen = () => {
    const ids = targets();
    const anyUnread = threads.some((thread) => ids.includes(thread.id) && thread.unread);
    if (anyUnread) actions.markRead(ids);
    else if (ids.length > 0) actions.markUnread(ids);
  };
  const editing: Record<string, () => void> = {
    x: () => {
      const id = cursorId ?? openId;
      if (id) rowActions.toggleSelect(id, false);
    },
    e: () => actions.move(targets(), 'archive'),
    '#': () => actions.remove(targets()),
    '!': () => actions.move(targets(), 'junk'),
    s: () => {
      const ids = targets();
      if (ids.length > 0) actions.star(ids, !threads.some((thread) => ids.includes(thread.id) && thread.flagged));
    },
    u: toggleSeen,
  };
  useHotkeys({ j: () => step(1), k: () => step(-1), ...editing });

  const loadedSelected = threads.filter((thread) => selected.has(thread.id)).length;
  const allLoaded = threads.length > 0 && loadedSelected === threads.length;
  const partly = selected.size > 0 && !allLoaded;
  const checkbox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (checkbox.current) checkbox.current.indeterminate = partly;
  });

  const selectAll = () => void attempt('select everything', async () => setSelected(new Set(await mail.queryThreadIds(account.id, filter))));
  const selectedIds = [...selected];
  const allStarred = selected.size > 0 && threads.filter((thread) => selected.has(thread.id)).every((thread) => thread.flagged);
  const isDrafts = mailbox?.role === 'drafts';

  let body: ReactNode;
  if (list.status === 'loading') body = <ThreadListSkeleton />;
  else if (list.status === 'error') body = <ErrorState what="your mail" error={list.error} onRetry={list.reload} />;
  else if (total === 0) {
    const empty = emptyMessage(route, mailbox, unreadOnly);
    body = <EmptyState title={empty.title} action={unreadOnly ? <Button onClick={() => showOnly(false)}>Show all</Button> : undefined}>{empty.text}</EmptyState>;
  } else {
    body = (
      <ThreadList
        label={title} threads={threads} total={total} openId={openId} cursorId={cursorId} selected={selected} actions={rowActions}
        showRecipients={mailbox?.role === 'sent'} linkFor={(threadId) => href({ ...route, threadId })} onMove={step} onNeed={setLimit}
      />
    );
  }

  const canFilter = route.name === 'mailbox' && !isDrafts;
  const unread = mailbox?.role === 'sent' || mailbox?.role === 'trash' || isDrafts ? 0 : (mailbox?.unreadThreads ?? 0);
  const at = openId ? threads.findIndex((thread) => thread.id === openId) : -1;

  return (
    <div className="panes" data-reading={openId ? '' : undefined} style={paneStyle('list', listWidth)}>
      <section className="list-pane" aria-label={title}>
        <div className="bar list-bar" role={selected.size > 0 ? 'toolbar' : undefined} aria-label={selected.size > 0 ? 'Selected conversations' : undefined} data-bulk={selected.size > 0 || undefined}>
          <IconButton className="open-menu" label="Open menu" icon={MenuIcon} onClick={onOpenMenu} />
          <label className="bar-check">
            <input ref={checkbox} type="checkbox" checked={allLoaded} disabled={threads.length === 0} aria-label="Select all shown" onChange={() => setSelected(allLoaded ? nothing : new Set(threads.map((thread) => thread.id)))} />
          </label>
          {selected.size > 0 ? (
            <>
              <strong className="bulk-count" aria-live="polite">{selected.size.toLocaleString('en')} selected</strong>
              {!isDrafts && !inTrash && <IconButton label="Archive" shortcut="E" icon={Archive} onClick={() => actions.move(selectedIds, 'archive')} />}
              <IconButton label={inTrash ? 'Delete forever' : 'Delete'} shortcut="#" icon={Trash} onClick={() => actions.remove(selectedIds)} />
              <Menu
                label="Move to" icon={FolderInput} align="end"
                items={mailboxes.filter((candidate) => candidate.id !== mailboxId && candidate.role !== 'sent' && candidate.role !== 'drafts').map((candidate) => ({ label: candidate.name, onSelect: () => actions.move(selectedIds, candidate.id) }))}
              />
              <IconButton label="Mark as read or unread" shortcut="U" icon={Mail} onClick={toggleSeen} />
              <IconButton label={allStarred ? 'Remove star' : 'Add star'} shortcut="S" icon={Star} filled={allStarred} onClick={() => actions.star(selectedIds, !allStarred)} />
              <span className="gap" />
              <IconButton label="Clear selection" icon={X} onClick={() => setSelected(nothing)} />
            </>
          ) : (
            <>
              <h1 className={route.name === 'search' ? 'visually-hidden' : undefined} title={title}>{title}</h1>
              {route.name === 'search' && <SearchField query={query} scope="inbox" />}
              {unread > 0 && <span className="bar-count">{unread.toLocaleString('en')}<span className="visually-hidden"> unread</span></span>}
              <span className="gap" />
              {inTrash && (mailbox?.totalThreads ?? total) > 0 && <Button onClick={() => confirmDelete(null)}>Empty trash</Button>}
              {route.name === 'mailbox' && <IconButton className="bar-search" label="Search" icon={Search} onClick={openPalette} />}
              {canFilter && (
                <div className="segments" role="group" aria-label="Show">
                  <button type="button" aria-pressed={!unreadOnly} onClick={() => showOnly(false)}>All</button>
                  <button type="button" aria-pressed={unreadOnly} onClick={() => showOnly(true)}>Unread</button>
                </div>
              )}
            </>
          )}
        </div>
        {allLoaded && selected.size < total && (
          <p className="select-all">All {selected.size.toLocaleString('en')} shown are selected. <button type="button" className="text-button" onClick={selectAll}>Select all {total.toLocaleString('en')}</button></p>
        )}
        {mailboxId === 'newsletters' && <SenderTabs current="issues" />}
        {route.name === 'search' && (
          <div className="search-filters" role="group" aria-label="Filter results">
            {operators.map(({ operator, label }) => (
              <button
                key={operator} type="button" className="toggle" aria-pressed={query.split(/\s+/).includes(operator)}
                onClick={() => {
                  const next = toggleOperator(query, operator);
                  if (next) navigate({ name: 'search', query: next, threadId: null }, { replace: true });
                  else navigate({ name: 'mailbox', mailboxId: 'inbox', threadId: null });
                }}
              >
                {label}
              </button>
            ))}
            {list.status === 'ready' && <span className="hint">{count(total, 'result')}</span>}
          </div>
        )}
        {body}
      </section>
      {openId && <Divider pane="list" label="Resize message list" />}
      {openId && (
        <div className="reader-pane">
          <Reader
            account={account} threadId={openId} mailboxes={mailboxes} actions={actions} inSearch={route.name === 'search'} view={mailboxId} onBack={() => { setCursorId(openId); go(null); }}
            onPrevious={at > 0 ? () => step(-1) : null} onNext={at >= 0 && at < threads.length - 1 ? () => step(1) : null}
          />
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          title={confirming.all ? 'Empty trash?' : 'Delete forever?'} action={confirming.all ? 'Empty trash' : 'Delete forever'} onClose={() => setConfirming(null)}
          onConfirm={() => {
            const { emailIds, threadIds, all } = confirming;
            void attempt('delete', () => mail.destroyEmails(account.id, emailIds)).then((done) => {
              if (!done) return;
              leave(threadIds);
              showToast({ message: all ? 'Trash emptied' : 'Deleted forever' });
            });
          }}
        >
          <p>
            This deletes {confirming.all ? 'everything now in Trash: ' : ''}{count(confirming.threadIds.length, 'conversation')} ({count(confirming.emailIds.length, 'message')}).
            {unreadOnly ? ' The Unread filter doesn’t limit this: read messages are included.' : ''}
          </p>
          <p>Mail that reaches Trash from now on is kept. You can’t undo this. Copies in your server’s backups stay until those backups are removed.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
