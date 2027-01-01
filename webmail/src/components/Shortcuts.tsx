import { mail } from '../mail';
import { Dialog } from './ui';

const groups: { title: string; keys: [string, string][] }[] = [
  { title: 'Move around', keys: [['J', 'Next conversation'], ['K', 'Previous conversation'], ['Enter', 'Open'], ['Esc', 'Back to the list'], ['/', 'Search and commands'], ['?', 'Show this list']] },
  { title: 'Act on mail', keys: [['X', 'Select'], ['E', 'Archive'], ['#', 'Delete'], ['!', 'Move to Junk'], ['S', 'Star'], ['U', 'Mark read or unread'], ['Z', 'Undo the last action']] },
  { title: 'Write', keys: [['C', 'Compose'], ['R', 'Reply'], ['A', 'Reply all'], ['F', 'Forward'], ['Ctrl Enter', 'Send']] },
];

export function ShortcutTable() {
  return (
    <div className="shortcuts">
      {groups.slice(0, mail.readOnly ? 1 : groups.length).map((group) => (
        <section key={group.title}>
          <h3>{group.title}</h3>
          <dl>{group.keys.map(([key, does]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{does}</dd></div>)}</dl>
        </section>
      ))}
    </div>
  );
}

export const ShortcutsDialog = ({ onClose }: { onClose: () => void }) => <Dialog title="Keyboard shortcuts" className="dialog-wide" onClose={onClose}><ShortcutTable /></Dialog>;
