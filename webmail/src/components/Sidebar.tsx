import {
  Archive, AtSign, ChevronsUpDown, FileText, Folder, FolderPlus, Inbox, LogOut, Moon, Newspaper, PenLine, Send, Settings, ShieldAlert, Sun, Trash2, X, type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { mail, type Account, type Mailbox } from '../mail';
import { newDraft, openComposer } from '../state/composer';
import { prefsStore, setPrefs } from '../state/prefs';
import { toMailError, useResource } from '../state/resource';
import { href, navigate, type Route } from '../state/router';
import { switchAccount } from '../state/session';
import { Mark } from './Mark';
import { Avatar, Button, Dialog, IconButton, Menu } from './ui';

const icons: Record<string, LucideIcon> = { inbox: Inbox, newsletters: Newspaper, drafts: FileText, sent: Send, archive: Archive, junk: ShieldAlert, trash: Trash2 };
const order = ['inbox', 'newsletters', 'drafts', 'sent', 'archive', 'junk', 'trash'];

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');
const subscribeDark = (listener: () => void) => {
  const query = darkQuery();
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};

function ThemeButton() {
  const { theme } = prefsStore.use();
  const deviceDark = useSyncExternalStore(subscribeDark, () => darkQuery().matches);
  const dark = theme === 'dark' || (theme === 'system' && deviceDark);
  return <IconButton label={dark ? 'Use light theme' : 'Use dark theme'} icon={dark ? Sun : Moon} onClick={() => setPrefs({ theme: dark ? 'light' : 'dark' })} />;
}

function QuotaMeter({ account }: { account: Account }) {
  const quota = useResource(`quota/${account.id}`, () => mail.getQuota(account.id));
  if (!quota.data) return <div className="quota" />;
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1).replace('.0', '');
  const ratio = quota.data.used / quota.data.hardLimit;
  const text = `${gb(quota.data.used)} of ${gb(quota.data.hardLimit)} GB used`;
  return (
    <div className="quota" data-full={ratio > 0.9 || undefined} title={text}>
      <meter min={0} max={1} high={0.9} value={ratio} aria-label="Storage">{text}</meter>
      <p>{text}{ratio > 0.9 && '. Nearly full'}</p>
    </div>
  );
}

function NewFolder({ account, onClose }: { account: Account; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const create = async (name: string) => {
    if (!name) return setError('Give the folder a name.');
    try {
      const mailboxId = await mail.createMailbox(account.id, name);
      onClose();
      navigate({ name: 'mailbox', mailboxId, threadId: null });
    } catch (reason) {
      setError(toMailError(reason).message);
    }
  };
  return (
    <Dialog title="New folder" onClose={onClose} className="dialog-small" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="new-folder">Create folder</Button></>}>
      <form id="new-folder" noValidate onSubmit={(event) => { event.preventDefault(); void create(String(new FormData(event.currentTarget).get('name')).trim()); }}>
        <div className="field">
          <label htmlFor="folder-name">Folder name</label>
          <input id="folder-name" name="name" type="text" maxLength={100} autoComplete="off" aria-invalid={error !== null} aria-describedby={error ? 'folder-error' : undefined} />
          {error && <p id="folder-error" role="alert" className="field-error">{error}</p>}
        </div>
      </form>
    </Dialog>
  );
}

interface Props {
  account: Account;
  accounts: Account[];
  mailboxes: Mailbox[];
  route: Route;
  onSignOut: () => void;
  onNavigate?: () => void;
}

export function Sidebar({ account, accounts, mailboxes, route, onSignOut, onNavigate }: Props) {
  const [creating, setCreating] = useState(false);
  const open = route.name === 'mailbox' ? route.mailboxId : route.name === 'senders' ? 'newsletters' : null;
  const system = order.flatMap((id) => mailboxes.find((mailbox) => mailbox.id === id) ?? []);
  const folders = mailboxes.filter((mailbox) => !order.includes(mailbox.id));

  const link = (mailbox: Mailbox, child = false) => {
    const Icon = icons[mailbox.id] ?? Folder;
    const number = mailbox.role === 'drafts' ? mailbox.totalThreads : mailbox.role === 'trash' || mailbox.role === 'sent' ? 0 : mailbox.unreadThreads;
    return (
      <li key={mailbox.id}>
        <a className="nav-item" data-child={child || undefined} href={href({ name: 'mailbox', mailboxId: mailbox.id, threadId: null })} aria-current={open === mailbox.id ? 'page' : undefined} title={mailbox.name} onClick={onNavigate}>
          <Icon size={18} aria-hidden="true" />
          <span className="nav-label">{mailbox.name}</span>
          {number > 0 && <span className="nav-count" data-strong={mailbox.role === 'inbox' || undefined}>{number.toLocaleString('en')}<span className="visually-hidden">{mailbox.role === 'drafts' ? ' drafts' : ' unread'}</span></span>}
        </a>
      </li>
    );
  };

  return (
    <div className="sidebar">
      <div className="sidebar-top">
        <Mark size={30} />
        <Menu
          label="Switch account" className="account-button"
          trigger={<><span className="account-text"><strong>{account.name}</strong><span>{account.email}</span></span><ChevronsUpDown size={16} aria-hidden="true" /></>}
          items={accounts.map((each) => ({
            label: each.name, detail: each.email, checked: each.id === account.id,
            onSelect: () => {
              switchAccount(each.id);
              navigate({ name: 'mailbox', mailboxId: 'inbox', threadId: null });
              onNavigate?.();
            },
          }))}
        />
      </div>
      <button type="button" className="button button-primary compose-button" title="New message (C)" onClick={() => { onNavigate?.(); openComposer(newDraft(account)); }}>
        <PenLine size={17} aria-hidden="true" /><span className="nav-label">New message</span>
      </button>
      <nav aria-label="Mailboxes" className="sidebar-nav">
        <ul>{system.map((mailbox) => link(mailbox))}</ul>
        <div className="nav-folders">
          <div className="nav-heading"><h2>Folders</h2><IconButton label="New folder" icon={FolderPlus} onClick={() => setCreating(true)} /></div>
          <ul>
            {folders.filter((mailbox) => !mailbox.parentId).flatMap((mailbox) => [link(mailbox), ...folders.filter((child) => child.parentId === mailbox.id).map((child) => link(child, true))])}
          </ul>
        </div>
        <div className="nav-heading"><h2>Tools</h2></div>
        <ul>
          <li><a className="nav-item" href={href({ name: 'aliases' })} aria-current={route.name === 'aliases' ? 'page' : undefined} title="Aliases" onClick={onNavigate}><AtSign size={18} aria-hidden="true" /><span className="nav-label">Aliases</span></a></li>
          <li><a className="nav-item" href={href({ name: 'settings', section: null })} aria-current={route.name === 'settings' ? 'page' : undefined} title="Settings" onClick={onNavigate}><Settings size={18} aria-hidden="true" /><span className="nav-label">Settings</span></a></li>
        </ul>
      </nav>
      <QuotaMeter account={account} />
      <div className="sidebar-foot">
        <Avatar address={{ name: account.identities[0]?.name ?? null, email: account.email }} size={30} />
        <span className="nav-label">{account.identities[0]?.name}</span>
        <ThemeButton />
        <IconButton label="Sign out" icon={LogOut} onClick={onSignOut} />
      </div>
      {creating && <NewFolder account={account} onClose={() => setCreating(false)} />}
    </div>
  );
}

/** The sidebar on a phone, as a modal drawer. */
export function Drawer({ onClose, ...props }: Props & { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog ref={ref} className="drawer" aria-label="Menu" onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => event.target === ref.current && onClose()}>
      <IconButton className="drawer-close" label="Close menu" icon={X} onClick={onClose} />
      <Sidebar {...props} onNavigate={onClose} />
    </dialog>
  );
}
