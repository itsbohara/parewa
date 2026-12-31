import { Ban, MailX, Newspaper } from 'lucide-react';
import { Page } from '../components/Page';
import { Avatar, Button, EmptyState, ErrorState, Loading } from '../components/ui';
import { mail, type Account, type Subscription } from '../mail';
import { count, displayName, shortDate } from '../state/format';
import { blockSender, unblockSender } from '../state/newsletters';
import { useResource } from '../state/resource';
import { href } from '../state/router';

export function SenderTabs({ current }: { current: 'issues' | 'active' | 'blocked' }) {
  const tabs = [
    { id: 'issues', label: 'Issues', to: href({ name: 'mailbox', mailboxId: 'newsletters', threadId: null }) },
    { id: 'active', label: 'Senders', to: href({ name: 'senders', tab: 'active' }) },
    { id: 'blocked', label: 'Blocked', to: href({ name: 'senders', tab: 'blocked' }) },
  ];
  return (
    <nav className="tabs" aria-label="Newsletters">
      {tabs.map((tab) => <a key={tab.id} href={tab.to} aria-current={tab.id === current ? 'page' : undefined}>{tab.label}</a>)}
    </nav>
  );
}

const frequency = (perMonth: number) => (perMonth >= 25 ? 'About daily' : perMonth >= 4 ? 'About weekly' : perMonth > 1 ? `About ${perMonth} a month` : 'Monthly');

function SenderRow({ account, item }: { account: Account; item: Subscription }) {
  const name = displayName(item.sender);
  return (
    <li className="sender">
      <Avatar address={item.sender} size={44} />
      <div className="sender-text">
        <h2>{name}</h2>
        <p>{item.description}</p>
        {item.state === 'active' ? (
          <p className="hint">
            {frequency(item.issuesPerMonth)}, {count(item.issueCount, 'issue')} here
            {item.latestThreadId && item.lastReceivedAt && <>. Latest {shortDate(item.lastReceivedAt)}: <a href={href({ name: 'mailbox', mailboxId: 'newsletters', threadId: item.latestThreadId })}>{item.latestSubject}</a></>}
          </p>
        ) : (
          <p className="hint">{item.oneClick ? 'Unsubscribe requested. Anything that still arrives goes to Junk.' : 'No one-click unsubscribe offered. New mail goes to Junk.'}</p>
        )}
      </div>
      {item.state === 'active' ? (
        <Button icon={item.oneClick ? MailX : Ban} aria-label={item.oneClick ? `Unsubscribe and block ${name}` : `Block ${name}`} onClick={() => void blockSender(account.id, item.id, name)}>
          {item.oneClick ? 'Unsubscribe & Block' : 'Block'}
        </Button>
      ) : (
        <Button aria-label={`Unblock ${name}`} onClick={() => void unblockSender(account.id, item.id, name)}>Unblock</Button>
      )}
    </li>
  );
}

export function Senders({ account, tab, onOpenMenu }: { account: Account; tab: 'active' | 'blocked'; onOpenMenu: () => void }) {
  const senders = useResource(`senders/${account.id}`, () => mail.getSubscriptions(account.id));
  const shown = (senders.data ?? []).filter((item) => item.state === tab).sort((a, b) => b.issuesPerMonth - a.issuesPerMonth);
  return (
    <Page title="Newsletters" onOpenMenu={onOpenMenu}>
      <SenderTabs current={tab} />
      <p className="page-intro">
        {tab === 'active'
          ? 'Everyone who sends you newsletters, busiest first. Unsubscribe & Block asks the sender to stop and sends anything that still arrives to Junk.'
          : 'New mail from these senders goes to Junk.'}
      </p>
      {senders.status === 'loading' && <Loading label="Loading senders" rows={6} />}
      {senders.status === 'error' && <ErrorState what="your newsletters" error={senders.error} onRetry={senders.reload} />}
      {senders.status === 'ready' && shown.length === 0 && (
        <EmptyState icon={tab === 'active' ? Newspaper : Ban} title={tab === 'active' ? 'No newsletters' : 'Nobody is blocked'}>
          {tab === 'active' ? 'Senders appear here after their first issue arrives.' : 'Senders you unsubscribe from and block are listed here.'}
        </EmptyState>
      )}
      <ul className="card-list">{shown.map((item) => <SenderRow key={item.id} account={account} item={item} />)}</ul>
    </Page>
  );
}
