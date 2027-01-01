import { Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton } from './ui';

/** Full-width screen next to the sidebar: newsletter senders, aliases and settings. */
export function Page({ title, onOpenMenu, action, tabs, children }: { title: string; onOpenMenu: () => void; action?: ReactNode; tabs?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="bar">
        <IconButton className="open-menu" label="Open menu" icon={Menu} onClick={onOpenMenu} />
        <h1>{title}</h1>
        <span className="gap" />
        {action}
      </header>
      {tabs}
      <div className="page-content">{children}</div>
    </div>
  );
}
