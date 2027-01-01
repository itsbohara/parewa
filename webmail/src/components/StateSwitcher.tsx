import { X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { mail } from '../mail';
import { mockControls } from '../mail/mock/active';
import { defaultScenario, formatScenario, type EncryptionScenario, type ListState, type Scenario } from '../mail/mock/scenario';
import { newDraft, openComposer } from '../state/composer';
import { navigate, type Route } from '../state/router';
import { endSession, sessionStore } from '../state/session';
import { Button, Choice, IconButton, Switch } from './ui';

const lists: { value: ListState; label: string }[] = [
  { value: 'normal', label: 'Normal' }, { value: 'loading', label: 'Loading' }, { value: 'empty', label: 'Empty' }, { value: 'error', label: 'Error' }, { value: 'large', label: '5,000 messages' },
];
const locks: { value: EncryptionScenario; label: string }[] = [
  { value: 'off', label: 'Off' }, { value: 'locked', label: 'Locked' }, { value: 'unlocked', label: 'Unlocked' },
];
type Flag = { [K in keyof Scenario]: Scenario[K] extends boolean ? K : never }[keyof Scenario];
const flags: { key: Flag; label: string; hint: string }[] = [
  { key: 'offline', label: 'Offline', hint: 'Reads what was loaded, refuses changes' },
  { key: 'sendFails', label: 'Sending fails', hint: 'The relay refuses after the undo time' },
  { key: 'wrongPassword', label: 'Wrong password', hint: 'For sign-in and unlocking' },
  { key: 'attachmentErrors', label: 'Attachment errors', hint: 'Uploads and downloads stop halfway' },
  { key: 'quotaNearlyFull', label: 'Storage nearly full', hint: '9.6 of 10 GB' },
  { key: 'longContent', label: 'Long names and subjects', hint: 'Adds two messages and a folder' },
];

const open = (mailboxId: string, threadId: string | null = null): Route => ({ name: 'mailbox', mailboxId, threadId });
const places: { label: string; route: Route }[] = [
  { label: 'Suspected phishing', route: open('inbox', 't-phish') },
  { label: 'Suspected spam', route: open('junk', 't-j-prize') },
  { label: 'Blocked remote images', route: open('inbox', 't-trek') },
  { label: 'Attachments', route: open('inbox', 'tihar') },
  { label: 'Newsletter senders', route: { name: 'senders', tab: 'active' } },
  { label: 'Aliases', route: { name: 'aliases' } },
  { label: 'Encryption', route: { name: 'settings', section: 'encryption' } },
  { label: 'Accounts and domains', route: { name: 'settings', section: 'accounts' } },
];

/** For development, or when the address asks for a state. A plain build shows nothing. */
const enabled = import.meta.env.DEV || import.meta.env.VITE_MOCK_STATES === '1' || new URLSearchParams(window.location.search).has('state');

export const StateSwitcher = () => (enabled ? <Switcher /> : null);

/** Small corner button, also Ctrl+Shift+Period, that opens the list of mock conditions. */
function Switcher() {
  const [shown, setShown] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const scenario = useSyncExternalStore(mail.subscribe, mockControls.getScenario);
  const { signedIn } = sessionStore.use();
  const active = formatScenario(scenario).split(',').filter(Boolean).length;

  useEffect(() => {
    if (shown) panel.current?.focus();
  }, [shown]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey || event.code !== 'Period') return;
      event.preventDefault();
      setShown((open) => !open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const close = () => {
    setShown(false);
    button.current?.focus();
  };
  const apply = (run: () => void) => {
    run();
    const state = formatScenario(mockControls.getScenario());
    const url = new URL(window.location.href);
    if (state) url.searchParams.set('state', state);
    else url.searchParams.delete('state');
    window.history.replaceState(null, '', url.href.replace(/%2C/g, ','));
  };
  const set = (patch: Partial<Scenario>) => apply(() => mockControls.setScenario(patch));
  const visit = (route: Route) => {
    if (!signedIn) sessionStore.set({ signedIn: true, accountId: 'family' });
    else sessionStore.set((session) => ({ ...session, accountId: 'family' }));
    navigate(route);
    if (window.matchMedia('(max-width: 699px)').matches) setShown(false);
  };

  return (
    <>
      <button ref={button} type="button" className="states-button" aria-expanded={shown} title="Mock states (Ctrl+Shift+.)" onClick={() => (shown ? close() : setShown(true))}>
        Mock{active > 0 && ` ${active}`}<span className="visually-hidden"> states{active > 0 && ' on'}</span>
      </button>
      {shown && (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div ref={panel} tabIndex={-1} role="dialog" aria-label="Mock states" className="states-panel" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
          <header><h2>Mock states</h2><IconButton label="Close states" icon={X} onClick={close} /></header>
          <Choice legend="Mail lists" value={scenario.list} options={lists} onChange={(list) => set({ list })} />
          <Choice legend="Encrypted mailbox (mock)" value={scenario.encryption} options={locks} onChange={(encryption) => set({ encryption })} />
          <div>{flags.map(({ key, label, hint }) => <Switch key={key} label={label} hint={hint} checked={scenario[key]} onChange={(on) => set({ [key]: on })} />)}</div>
          <section>
            <h3>Go to</h3>
            <div className="states-places">
              <button type="button" className="button button-secondary" onClick={endSession}>Sign-in</button>
              {places.map(({ label, route }) => <button key={label} type="button" className="button button-secondary" onClick={() => visit(route)}>{label}</button>)}
              <button
                type="button" className="button button-secondary"
                onClick={() => {
                  visit(open('inbox'));
                  void mail.getAccounts().then(([account]) => {
                    if (!account) return;
                    const draft = newDraft(account, { to: [{ name: 'Sam Okafor', email: 'sam@okafor.example' }], subject: 'Thank you' });
                    openComposer({ ...draft, text: `Hi Sam,\n\nThe bicycle runs like new. I’ll bring tea when I collect it on Sunday.${draft.text}` });
                  });
                }}
              >
                Message ready to send
              </button>
            </div>
          </section>
          <Button onClick={() => apply(() => mockControls.reset(defaultScenario))}>Reset sample data and states</Button>
        </div>
      )}
    </>
  );
}
