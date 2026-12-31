import {
  Archive, Inbox, ListFilter, Mail, MailOpen, FolderInput, Menu as MenuIcon, Newspaper, Search, SearchX, ShieldAlert, Star, Trash2, X, FileText, Send,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ThreadList, ThreadListSkeleton, type RowActions } from '../components/ThreadList';
import { Button, ConfirmDialog, EmptyState, ErrorState, IconButton, Menu } from '../components/ui';
import { mail, type Account, type EmailFilter, type Id, type Mailbox, type ThreadSummary } from '../mail';
import { openDraft } from '../state/composer';
import { count } from '../state/format';
import { useHotkeys } from '../state/hotkeys';
import { useResource } from '../state/resource';
import { href, navigate, type Route } from '../state/router';
import { parseSearch, toggleOperator } from '../state/search';
import { attempt, moveWithUndo, type ThreadActions } from '../state/threadActions';
import { showToast } from '../state/toasts';
import { Mark } from '../components/Mark';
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
      <Search size={17} aria-hidden="true" />
      {/* The key puts the current query back after moving between screens. */}
      <input key={query} ref={input} type="search" name="q" defaultValue={query} placeholder="Search mail" aria-label="Search mail" autoComplete="off" enterKeyHint="search" />
      {query ? <a className="icon-button" href={href({ name: 'mailbox', mailboxId: scope, threadId: null })} aria-label="Clear search" title="Clear search"><X size={16} aria-hidden="true" /></a> : <kbd aria-hidden="true">/</kbd>}
    </form>
  );
}

const operators = [
  { operator: 'is:unread', label: 'Unread' },
  { operator: 'is:starred', label: 'Starred' },
  { operator: 'has:attachment', label: 'Has attachment' },
];

function emptyMessage(route: MailRoute, mailbox: Mailbox | undefined, unreadOnly: boolean): { icon: typeof Inbox; title: string; text: string } {
  if (route.name === 'search') return { icon: SearchX, title: 'No matches', text: 'Try fewer words, or search by person with from:asha.' };
  if (unreadOnly) return { icon: MailOpen, title: 'Nothing unread', text: 'You’ve read everything here.' };
  switch (mailbox?.role ?? mailbox?.id) {
    case 'inbox': return { icon: Inbox, title: 'Your inbox is empty', text: 'New mail lands here.' };
    case 'sent': return { icon: Send, title: 'Nothing sent yet', text: 'Messages you send are kept here.' };
    case 'drafts': return { icon: FileText, title: 'No drafts', text: 'Messages you start are saved here while you write.' };
    case 'junk': return { icon: ShieldAlert, title: 'No junk', text: 'Suspicious mail and mail from blocked senders goes here.' };
    case 'trash': return { icon: Trash2, title: 'Trash is empty', text: 'Deleted conversations stay here until you empty it.' };
    case 'newsletters': return { icon: Newspaper, title: 'No newsletters', text: 'Mail from lists you subscribe to is collected here, away from your inbox.' };
    default: return { icon: FolderInput, title: 'This folder is empty', text: 'Use Move to in any conversation to file it here.' };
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
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [limit, setLimit] = useState(100);
  const [selected, setSelected] = useState<ReadonlySet<Id>>(nothing);
  const [anchor, setAnchor] = useState<Id | null>(null);
  const [cursorId, setCursorId] = useState<Id | null>(null);
  const [confirming, setConfirming] = useState<Id[] | 'all' | null>(null);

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

  /** After the open conversation leaves the list, show its neighbour, or the list on a phone. */
  const leave = (ids: Id[]) => {
    setSelected(nothing);
    setCursorId(null);
    if (!openId || !ids.includes(openId)) return;
    const index = threads.findIndex((thread) => thread.id === openId);
    const rest = (thread: ThreadSummary) => !ids.includes(thread.id) && !thread.draftId;
    const next = threads.slice(index + 1).find(rest) ?? threads.slice(0, Math.max(0, index)).findLast(rest);
    go(window.matchMedia('(min-width: 700px)').matches ? (next?.id ?? null) : null, true);
  };

  const actions: ThreadActions = {
    move: (ids, to) => {
      if (ids.length === 0) return;
      void moveWithUndo(account.id, ids, mailboxId, to, nameOf(to)).then((moved) => moved && leave(ids));
    },
    remove: (ids) => {
      if (ids.length === 0) return;
      if (inTrash) setConfirming(ids);
      else actions.move(ids, 'trash');
    },
    star: (ids, on) => void attempt(on ? 'add the star' : 'remove the star', () => mail.setKeyword(account.id, ids, '$flagged', on)),
    markRead: (ids) => void attempt('mark as read', () => mail.setKeyword(account.id, ids, '$seen', true)).then(() => setSelected(nothing)),
    markUnread: (ids) =>
      void attempt('mark as unread', () => mail.setKeyword(account.id, ids, '$seen', false)).then((done) => {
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
  useHotkeys({
    j: () => step(1),
    k: () => step(-1),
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
  });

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
    body = <EmptyState icon={empty.icon} title={empty.title} action={unreadOnly ? <Button onClick={() => setUnreadOnly(false)}>Show all</Button> : undefined}>{empty.text}</EmptyState>;
  } else {
    body = (
      <ThreadList
        label={title} threads={threads} total={total} openId={openId} cursorId={cursorId} selected={selected} actions={rowActions}
        showRecipients={mailbox?.role === 'sent'} linkFor={(threadId) => href({ ...route, threadId })} onMove={step} onNeed={setLimit}
      />
    );
  }

  return (
    <div className="panes" data-reading={openId ? '' : undefined}>
      <section className="list-pane" aria-label={title}>
        <div className="list-top">
          <IconButton className="open-menu" label="Open menu" icon={MenuIcon} onClick={onOpenMenu} />
          <SearchField query={query} scope="inbox" />
        </div>
        {selected.size > 0 ? (
          <div className="list-header list-bulk" role="toolbar" aria-label="Selected conversations">
            <label className="bulk-check">
              <input ref={checkbox} type="checkbox" checked={allLoaded} aria-label="Select all shown" onChange={() => setSelected(allLoaded ? nothing : new Set(threads.map((thread) => thread.id)))} />
            </label>
            <strong aria-live="polite">{selected.size.toLocaleString('en')}<span className="visually-hidden"> selected</span></strong>
            {!isDrafts && !inTrash && <IconButton label="Archive" shortcut="E" icon={Archive} onClick={() => actions.move(selectedIds, 'archive')} />}
            <IconButton label={inTrash ? 'Delete forever' : 'Delete'} shortcut="#" icon={Trash2} onClick={() => actions.remove(selectedIds)} />
            <IconButton label="Mark as read or unread" shortcut="U" icon={MailOpen} onClick={toggleSeen} />
            <IconButton className="star" label={allStarred ? 'Remove star' : 'Add star'} shortcut="S" icon={Star} onClick={() => actions.star(selectedIds, !allStarred)} />
            <Menu
              label="Move to" icon={FolderInput} align="end"
              items={mailboxes.filter((candidate) => candidate.id !== mailboxId && candidate.role !== 'sent' && candidate.role !== 'drafts').map((candidate) => ({ label: candidate.name, onSelect: () => actions.move(selectedIds, candidate.id) }))}
            />
            <IconButton label="Clear selection" icon={X} onClick={() => setSelected(nothing)} />
          </div>
        ) : (
          <div className="list-header">
            <h1 title={title}>{title}</h1>
            {list.status === 'ready' && total > 0 && <span className="hint">{total.toLocaleString('en')}</span>}
            <span className="toolbar-gap" />
            {inTrash && total > 0 && <Button variant="quiet" onClick={() => setConfirming('all')}>Empty trash</Button>}
            {total > 0 && <button type="button" className="text-button" onClick={() => setSelected(new Set(threads.map((thread) => thread.id)))}>Select</button>}
            {route.name === 'mailbox' && !isDrafts && (
              <button type="button" className="filter-toggle" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)}>
                <ListFilter size={15} aria-hidden="true" />Unread
              </button>
            )}
          </div>
        )}
        {allLoaded && selected.size < total && (
          <p className="select-all">{count(selected.size, 'conversation')} selected. <button type="button" className="text-button" onClick={selectAll}>Select all {total.toLocaleString('en')}</button></p>
        )}
        {mailboxId === 'newsletters' && <SenderTabs current="issues" />}
        {route.name === 'search' && (
          <div className="search-filters" role="group" aria-label="Filter results">
            {operators.map(({ operator, label }) => (
              <button
                key={operator} type="button" className="filter-toggle" aria-pressed={query.split(/\s+/).includes(operator)}
                onClick={() => {
                  const next = toggleOperator(query, operator);
                  if (next) navigate({ name: 'search', query: next, threadId: null }, { replace: true });
                  else navigate({ name: 'mailbox', mailboxId: 'inbox', threadId: null });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {body}
      </section>
      <div className="reader-pane">
        {openId ? (
          <Reader account={account} threadId={openId} mailboxes={mailboxes} actions={actions} onBack={() => { setCursorId(openId); go(null); }} />
        ) : (
          <div className="reader-idle"><Mark size={72} /><p><Mail size={16} aria-hidden="true" />Choose a conversation to read</p></div>
        )}
      </div>
      {confirming && (
        <ConfirmDialog
          title={confirming === 'all' ? 'Empty trash?' : 'Delete forever?'} action={confirming === 'all' ? 'Empty trash' : 'Delete forever'} onClose={() => setConfirming(null)}
          onConfirm={() => {
            const run = confirming === 'all' ? () => mail.emptyMailbox(account.id, 'trash') : () => mail.destroyThreads(account.id, confirming);
            const ids = confirming === 'all' ? threads.map((thread) => thread.id) : confirming;
            void attempt('delete', run).then((done) => {
              if (!done) return;
              leave(ids);
              showToast({ message: confirming === 'all' ? 'Trash emptied' : 'Deleted forever' });
            });
          }}
        >
          <p>{confirming === 'all' ? `This deletes ${count(total, 'conversation')}.` : `This deletes ${count(confirming.length, 'conversation')}.`} You can’t undo it. Copies in your server’s backups stay until those backups are removed.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
