import { AtSign, Copy, Plus, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Page } from '../components/Page';
import { Button, ConfirmDialog, Dialog, EmptyState, ErrorState, IconButton, Loading, Switch } from '../components/ui';
import { mail, type Account, type Alias } from '../mail';
import { count, shortDate } from '../state/format';
import { toMailError, useResource } from '../state/resource';
import { href } from '../state/router';
import { attempt } from '../state/threadActions';
import { showToast } from '../state/toasts';

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast({ message: `Copied ${text}` });
  } catch {
    showToast({ message: `Your browser blocked copying. The address is ${text}`, tone: 'error' });
  }
}

function CreateDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const create = async (label: string) => {
    if (!label) {
      setError('Say where you’ll use it, so you can recognise it later.');
      return;
    }
    try {
      const alias = await mail.createAlias(account.id, label);
      onClose();
      showToast({ message: `Created ${alias.email}`, action: { label: 'Copy', run: () => void copy(alias.email) } });
    } catch (reason) {
      setError(toMailError(reason).message);
    }
  };
  return (
    <Dialog title="New alias" onClose={onClose} className="dialog-small" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="new-alias">Create alias</Button></>}>
      <form id="new-alias" noValidate onSubmit={(event) => { event.preventDefault(); void create(String(new FormData(event.currentTarget).get('label')).trim()); }}>
        <div className="field">
          <label htmlFor="alias-label">Where will you use it?</label>
          <input id="alias-label" name="label" type="text" maxLength={80} placeholder="Shop, event or website" aria-invalid={error !== null} aria-describedby={error ? 'alias-error' : 'alias-hint'} autoComplete="off" />
          {error ? <p id="alias-error" role="alert" className="field-error">{error}</p> : <p id="alias-hint" className="hint">You get a random address that delivers to {account.email}.</p>}
        </div>
      </form>
    </Dialog>
  );
}

function AliasRow({ account, alias, onDelete }: { account: Account; alias: Alias; onDelete: () => void }) {
  return (
    <li className="alias" data-off={!alias.enabled || undefined}>
      <div className="alias-main">
        <h2>{alias.label}</h2>
        <p className="alias-address"><span>{alias.email}</span><IconButton label={`Copy ${alias.email}`} icon={Copy} onClick={() => void copy(alias.email)} /></p>
        <p className="hint">{alias.lastMessageAt ? `${count(alias.received, 'message')} received, latest ${shortDate(alias.lastMessageAt)}` : 'No mail yet'}. Created {shortDate(alias.createdAt)}.</p>
      </div>
      <div className="alias-actions">
        <Switch label={alias.enabled ? 'Receiving' : 'Off'} checked={alias.enabled} onChange={(on) => void attempt('change this alias', () => mail.setAliasEnabled(account.id, alias.id, on))} />
        <a className="icon-button" href={href({ name: 'search', query: `to:${alias.email}`, threadId: null })} aria-label={`Find mail sent to ${alias.email}`} title="Find its mail"><Search size={18} aria-hidden="true" /></a>
        <IconButton label={`Delete ${alias.email}`} icon={Trash2} onClick={onDelete} />
      </div>
    </li>
  );
}

export function Aliases({ account, onOpenMenu }: { account: Account; onOpenMenu: () => void }) {
  const list = useResource(`aliases/${account.id}`, () => mail.getAliases(account.id));
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Alias | null>(null);
  const aliases = list.data?.aliases ?? [];
  const limit = list.data?.limit ?? 0;
  const full = list.status === 'ready' && aliases.length >= limit;
  return (
    <Page title="Aliases" onOpenMenu={onOpenMenu} action={<Button variant="primary" icon={Plus} disabled={list.status !== 'ready' || full} onClick={() => setCreating(true)}>New alias</Button>}>
      <p className="page-intro">Give a different address to each shop or website. If one starts getting unwanted mail, turn it off. Aliases only receive: when you reply, the other person sees {account.email}.</p>
      {list.status === 'loading' && <Loading label="Loading aliases" rows={6} />}
      {list.status === 'error' && <ErrorState what="your aliases" error={list.error} onRetry={list.reload} />}
      {list.status === 'ready' && (
        <>
          <p className="alias-count">{aliases.length} of {limit} used{full && '. Delete one to make room, or ask your admin to raise the limit.'}</p>
          {aliases.length === 0 && <EmptyState icon={AtSign} title="No aliases yet" action={<Button icon={Plus} onClick={() => setCreating(true)}>Create one</Button>}>Create one the next time a website asks for your address.</EmptyState>}
          <ul className="card-list">{aliases.map((alias) => <AliasRow key={alias.id} account={account} alias={alias} onDelete={() => setDeleting(alias)} />)}</ul>
        </>
      )}
      {creating && <CreateDialog account={account} onClose={() => setCreating(false)} />}
      {deleting && (
        <ConfirmDialog title="Delete this alias?" action="Delete alias" onClose={() => setDeleting(null)} onConfirm={() => void attempt('delete this alias', () => mail.deleteAlias(account.id, deleting.id))}>
          <p>Mail sent to <strong className="break">{deleting.email}</strong> will be refused. Mail you already received stays. To stop mail for a while, turn the alias off instead.</p>
        </ConfirmDialog>
      )}
    </Page>
  );
}
