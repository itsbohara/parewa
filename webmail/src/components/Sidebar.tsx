import { AtSign, ChevronDown, Folder, LogOut, Plus, Search, Settings, SquarePen, SunMoon, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { mail, type Account, type Mailbox } from '../mail';
import { newDraft, openComposer } from '../state/composer';
import { useDark } from '../state/media';
import { openPalette } from '../state/palette';
import { setPrefs } from '../state/prefs';
import { toMailError, useResource } from '../state/resource';
import { href, navigate, type Route } from '../state/router';
import { switchAccount } from '../state/session';
import { Mark } from './Mark';
import { mailboxIcons } from './Palette';
import { Button, Dialog, IconButton, Menu } from './ui';

const order = ['inbox', 'newsletters', 'drafts', 'sent', 'archive', 'junk', 'trash'];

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
  const dark = useDark();
  const open = route.name === 'mailbox' ? route.mailboxId : route.name === 'senders' ? 'newsletters' : null;
  const system = order.flatMap((id) => mailboxes.find((mailbox) => mailbox.id === id) ?? []);
  const folders = mailboxes.filter((mailbox) => !order.includes(mailbox.id));

  const item = (key: string, to: Route, current: boolean, icon: ReactNode, name: string, count?: ReactNode, child = false) => (
    <li key={key}>
      <a className="nav-item" data-child={child || undefined} href={href(to)} aria-current={current ? 'page' : undefined} onClick={onNavigate}>
        {icon}<span className="nav-label" title={name}>{name}</span>{count}
      </a>
    </li>
  );
  const link = (mailbox: Mailbox, child = false) => {
    const Icon = mailboxIcons[mailbox.id] ?? Folder;
    const number = mailbox.role === 'drafts' ? mailbox.totalThreads : mailbox.role === 'trash' || mailbox.role === 'sent' || mailbox.role === 'junk' ? 0 : mailbox.unreadThreads;
    const count = number > 0 && <span className="nav-count">{number.toLocaleString('en')}<span className="visually-hidden">{mailbox.role === 'drafts' ? ' drafts' : ' unread'}</span></span>;
    return item(mailbox.id, { name: 'mailbox', mailboxId: mailbox.id, threadId: null }, open === mailbox.id, <Icon size={16} aria-hidden="true" />, mailbox.name, count, child);
  };

  return (
    <div className="sidebar">
      <Menu
        label="Account menu" className="account-button"
        trigger={<><Mark /><span className="account-text"><strong>Parewa Mail</strong><span>{account.email}</span></span><ChevronDown size={14} aria-hidden="true" /></>}
        items={[
          ...accounts.map((each) => ({
            label: each.name, detail: each.email, checked: each.id === account.id,
            onSelect: () => {
              switchAccount(each.id);
              navigate({ name: 'mailbox', mailboxId: 'inbox', threadId: null });
              onNavigate?.();
            },
          })),
          { label: dark ? 'Use light theme' : 'Use dark theme', icon: SunMoon, separated: true, onSelect: () => setPrefs({ theme: dark ? 'light' : 'dark' }) },
          { label: 'Sign out', icon: LogOut, onSelect: onSignOut },
        ]}
      />
      <div className="sidebar-actions">
        {!mail.readOnly && <button type="button" className="nav-item compose-button" title="Compose (C)" onClick={() => { onNavigate?.(); openComposer(newDraft(account)); }}><SquarePen size={16} aria-hidden="true" />Compose</button>}
        <button type="button" className="nav-item" title="Search (/ or Ctrl+K)" onClick={() => { onNavigate?.(); openPalette(); }}><Search size={16} aria-hidden="true" />Search</button>
        <a className="nav-item" href={href({ name: 'settings', section: null })} aria-current={route.name === 'settings' ? 'page' : undefined} onClick={onNavigate}><Settings size={16} aria-hidden="true" />Settings</a>
      </div>
      <nav aria-label="Mailboxes" className="sidebar-nav">
        <h2 className="nav-heading">Mail</h2>
        <ul>
          {system.map((mailbox) => link(mailbox))}
          {!mail.readOnly && item('aliases', { name: 'aliases' }, route.name === 'aliases', <AtSign size={16} aria-hidden="true" />, 'Aliases')}
        </ul>
        {(!mail.readOnly || folders.length > 0) && <div className="nav-heading"><h2>Folders</h2>{!mail.readOnly && <IconButton label="New folder" icon={Plus} onClick={() => setCreating(true)} />}</div>}
        <ul>
          {folders.filter((mailbox) => !mailbox.parentId).flatMap((mailbox) => [link(mailbox), ...folders.filter((child) => child.parentId === mailbox.id).map((child) => link(child, true))])}
        </ul>
      </nav>
      <QuotaMeter account={account} />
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
