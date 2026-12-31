import { Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton } from './ui';

/** Full-width screen next to the sidebar: newsletters senders, aliases and settings. */
export function Page({ title, onOpenMenu, action, children }: { title: string; onOpenMenu: () => void; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="page">
      <header className="page-header">
        <IconButton className="open-menu" label="Open menu" icon={Menu} onClick={onOpenMenu} />
        <h1>{title}</h1>
        {action}
      </header>
      <div className="page-content">{children}</div>
    </div>
  );
}
