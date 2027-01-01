import { X } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { mail, type EmailAddress, type Id } from '../mail';
import { displayName, isValidEmail, typedAddresses } from '../state/format';

interface Props {
  label: string;
  accountId: Id;
  value: EmailAddress[];
  onChange: (value: EmailAddress[]) => void;
  /** Typed and not yet a chip. The message holds it, so no way of sending or closing drops it. */
  text: string;
  onText: (text: string) => void;
  focusFirst?: boolean;
}

/** Address chips with suggestions from earlier mail. */
export function Recipients({ label, accountId, value, onChange, text, onText: setText, focusFirst }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [options, setOptions] = useState<EmailAddress[]>([]);
  const [active, setActive] = useState(-1);

  const type = (next: string) => {
    setText(next);
    setActive(-1);
    mail.suggestAddresses(accountId, next).then(
      (found) => input.current?.value === next && setOptions(found.filter((option) => !value.some((chosen) => chosen.email === option.email))),
      () => setOptions([]),
    );
  };

  const add = (addresses: EmailAddress[]) => {
    const fresh = addresses.filter((address) => address.email && !value.some((chosen) => chosen.email === address.email));
    if (fresh.length > 0) onChange([...value, ...fresh]);
    setText('');
    setOptions([]);
    setActive(-1);
  };
  // Read from the field: a blur can arrive after the message has already taken the text.
  const addText = () => add(typedAddresses(input.current?.value ?? ''));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' && options.length > 0) setActive((active + 1) % options.length);
    else if (event.key === 'ArrowUp' && options.length > 0) setActive((active - 1 + options.length) % options.length);
    // Ctrl+Enter sends: the message takes what is typed, as it is.
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) return;
    else if ((event.key === 'Enter' || event.key === 'Tab') && options[active]) add([options[active]]);
    else if ((event.key === 'Enter' || event.key === ',' || event.key === ';') && text.trim()) addText();
    else if (event.key === 'Backspace' && !text && value.length > 0) return onChange(value.slice(0, -1));
    else if (event.key === 'Escape' && options.length > 0) {
      setOptions([]);
      event.stopPropagation();
    } else return;
    event.preventDefault();
  };

  return (
    <div className="recipients">
      <label htmlFor={id}>{label}</label>
      <div className="chips">
        {value.map((address) => {
          const valid = isValidEmail(address.email);
          return (
            <span key={address.email} className="chip" data-invalid={!valid || undefined} title={address.email}>
              <span>{displayName(address)}</span>
              {!valid && <span className="visually-hidden">, not a valid address</span>}
              <button type="button" aria-label={`Remove ${address.email}`} onClick={() => { onChange(value.filter((other) => other !== address)); input.current?.focus(); }}><X size={12} aria-hidden="true" /></button>
            </span>
          );
        })}
        <input
          ref={input} id={id} type="text" inputMode="email" value={text} autoComplete="off" autoCapitalize="none" spellCheck={false}
          role="combobox" aria-expanded={options.length > 0} aria-controls={`${id}-options`} aria-autocomplete="list" aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          // Opening a message is a request to write one, so focus belongs here.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={focusFirst}
          onChange={(event) => type(event.target.value)} onKeyDown={onKeyDown} onBlur={addText}
        />
      </div>
      <ul id={`${id}-options`} role="listbox" aria-label={`Suggestions for ${label}`} className="suggestions" hidden={options.length === 0}>
        {options.map((option, index) => (
          // Keyboard selection happens in the input through aria-activedescendant.
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events
          <li key={option.email} id={`${id}-${index}`} role="option" aria-selected={index === active} onPointerDown={(event) => event.preventDefault()} onClick={() => add([option])}>
            <strong>{displayName(option)}</strong> <span>{option.email}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
