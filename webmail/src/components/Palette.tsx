import { Archive, AtSign, CircleHelp, File, Folder, Inbox, LogOut, Newspaper, OctagonAlert, Search, Send, Settings, SquarePen, SunMoon, Trash, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { mail, type Mailbox } from '../mail';
import { useDark } from '../state/media';
import { closePalette } from '../state/palette';
import { setPrefs } from '../state/prefs';
import { navigate, type SettingsSection } from '../state/router';

export const mailboxIcons: Record<string, LucideIcon> = { inbox: Inbox, newsletters: Newspaper, drafts: File, sent: Send, archive: Archive, junk: OctagonAlert, trash: Trash };

interface Command {
  label: string;
  icon: LucideIcon;
  shortcut?: string;
  /** Found only by typing, so the first list stays short. */
  hidden?: boolean;
  run: () => void;
}

interface Props {
  mailboxes: Mailbox[];
  onCompose: () => void;
  onShortcuts: () => void;
  onSignOut: () => void;
}

const settings: [SettingsSection, string][] = [
  ['accounts', 'Accounts and domains'], ['appearance', 'Appearance'], ['writing', 'Writing and sending'], ['privacy', 'Privacy'], ['encryption', 'Encryption'],
];

/** Search and commands in one field. Arrow keys choose, Enter runs, Escape closes. */
export function Palette({ mailboxes, onCompose, onShortcuts, onSignOut }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const dark = useDark();
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const query = text.trim();
  const commands: Command[] = [
    ...(mail.readOnly ? [] : [{ label: 'Compose', icon: SquarePen, shortcut: 'C', run: onCompose }]),
    ...mailboxes.map((mailbox): Command => ({
      label: `Go to ${mailbox.name}`, icon: mailboxIcons[mailbox.id] ?? Folder, hidden: mailbox.role !== 'inbox' && mailbox.role !== 'drafts' && mailbox.role !== 'sent',
      run: () => navigate({ name: 'mailbox', mailboxId: mailbox.id, threadId: null }),
    })),
    ...(mail.readOnly ? [] : [
      { label: 'Go to Newsletter senders', icon: Newspaper, hidden: true, run: () => navigate({ name: 'senders', tab: 'active' }) },
      { label: 'Go to Aliases', icon: AtSign, hidden: true, run: () => navigate({ name: 'aliases' }) },
    ]),
    { label: 'Settings', icon: Settings, run: () => navigate({ name: 'settings', section: null }) },
    ...settings.filter(([section]) => !mail.readOnly || (section !== 'writing' && section !== 'encryption')).map(([section, name]): Command => ({ label: `Settings: ${name}`, icon: Settings, hidden: true, run: () => navigate({ name: 'settings', section }) })),
    { label: dark ? 'Use light theme' : 'Use dark theme', icon: SunMoon, run: () => setPrefs({ theme: dark ? 'light' : 'dark' }) },
    { label: 'Keyboard shortcuts', icon: CircleHelp, shortcut: '?', run: onShortcuts },
    { label: 'Sign out', icon: LogOut, hidden: true, run: onSignOut },
  ];
  const words = query.toLowerCase().split(/\s+/);
  const shown = query
    ? [
        { label: `Search mail for “${query}”`, icon: Search, run: () => navigate({ name: 'search', query, threadId: null }) },
        ...commands.filter((command) => words.every((word) => command.label.toLowerCase().includes(word))),
      ]
    : commands.filter((command) => !command.hidden);

  const choose = (command: Command | undefined) => {
    if (!command) return;
    closePalette();
    command.run();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') setActive((active + 1) % shown.length);
    else if (event.key === 'ArrowUp') setActive((active - 1 + shown.length) % shown.length);
    else if (event.key === 'Enter') choose(shown[active]);
    else return;
    event.preventDefault();
  };

  useEffect(() => {
    ref.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  return (
    // The click only catches the backdrop; the keyboard way out is Escape.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog ref={ref} className="palette" aria-label="Search and commands" onCancel={(event) => { event.preventDefault(); closePalette(); }} onClick={(event) => event.target === ref.current && closePalette()}>
      <div className="palette-body">
        <input
          type="text" value={text} placeholder="Search mail or type a command" aria-label="Search mail or type a command" autoComplete="off" spellCheck={false} enterKeyHint="search"
          role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" aria-activedescendant={`palette-${active}`}
          onChange={(event) => { setText(event.target.value); setActive(0); }} onKeyDown={onKeyDown}
        />
        <ul id="palette-list" role="listbox" aria-label="Commands">
          {shown.map((command, index) => (
            // Keyboard selection happens in the input through aria-activedescendant.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li key={command.label} id={`palette-${index}`} role="option" aria-selected={index === active} onPointerMove={() => index !== active && setActive(index)} onClick={() => choose(command)}>
              <command.icon size={16} aria-hidden="true" />
              <span>{command.label}</span>
              {command.shortcut && <kbd>{command.shortcut}</kbd>}
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
