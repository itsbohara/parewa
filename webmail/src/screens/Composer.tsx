import { ChevronDown, Maximize2, Minimize2, Minus, Paperclip, RotateCw, Trash, X } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { FileIcon } from '../components/Attachments';
import { Recipients } from '../components/Recipients';
import { Button, IconButton, Notice } from '../components/ui';
import { mail, SendError, type Account, type Draft, type Id } from '../mail';
import { closeComposer, composerStore, guardComposer, openComposer, resizeComposer, sendDraft, type ComposerState } from '../state/composer';
import { fileSize, identityLabel, isValidEmail, typedAddresses } from '../state/format';
import { toMailError, useOnline } from '../state/resource';
import { attempt } from '../state/threadActions';
import { showToast } from '../state/toasts';

interface Upload {
  key: number;
  file: File;
  progress: number;
  error: string | null;
}

export function Composer({ accounts }: { accounts: Account[] }) {
  const state = composerStore.use();
  return state && <ComposerWindow key={state.key} state={state} accounts={accounts} />;
}

const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

type Field = 'to' | 'cc' | 'bcc';
const nothingTyped: Record<Field, string> = { to: '', cc: '', bcc: '' };

function ComposerWindow({ state, accounts }: { state: ComposerState; accounts: Account[] }) {
  const id = useId();
  const online = useOnline();
  const [draft, setDraft] = useState<Draft>(state.draft);
  const [typed, setTyped] = useState(nothingTyped);
  const [showCopies, setShowCopies] = useState(draft.cc.length + draft.bcc.length > 0);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [edits, setEdits] = useState(state.unsaved ? 1 : 0);
  const [status, setStatus] = useState<string>(draft.id ? 'Saved in Drafts' : '');
  const [problem, setProblem] = useState<string | null>(null);
  const [noSubject, setNoSubject] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  /** The message and typed text as of now, ahead of the next render. */
  const latest = useRef(state.draft);
  const pending = useRef(nothingTyped);
  const edited = useRef(state.unsaved ? 1 : 0);
  const savedId = useRef<Id | null>(state.draft.id);
  const savedEdits = useRef(0);
  /** Goes up when the draft turns out to have been changed, sent or deleted elsewhere. */
  const elsewhere = useRef(0);
  const finished = useRef(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextUpload = useRef(0);
  const text = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const minimized = state.size === 'minimized';

  const update = (patch: (current: Draft) => Partial<Draft>) => {
    latest.current = { ...latest.current, ...patch(latest.current) };
    edited.current += 1;
    setDraft(latest.current);
    setEdits(edited.current);
  };
  const change = (patch: Partial<Draft>) => {
    update(() => patch);
    setProblem(null);
    setNoSubject(false);
  };
  const type = (field: Field, value: string) => {
    pending.current = { ...pending.current, [field]: value };
    setTyped(pending.current);
  };
  /** Makes chips of what is still only typed, so it is saved and sent, or stops the send. */
  const takeTyped = () => {
    for (const field of ['to', 'cc', 'bcc'] as const) {
      const added = typedAddresses(pending.current[field]).filter((address) => !latest.current[field].some((each) => each.email === address.email));
      if (added.length > 0) change({ [field]: [...latest.current[field], ...added] });
    }
    pending.current = nothingTyped;
    setTyped(nothingTyped);
  };

  /** Saves run one after another, so a first save never creates two drafts. */
  const save = (): Promise<Id> => {
    const run = queue.current.catch(() => {}).then(async () => {
      const wanted = edited.current;
      const value = latest.current;
      try {
        savedId.current = await mail.saveDraft({ ...value, id: savedId.current });
      } catch (error) {
        if (toMailError(error).code === 'conflict') {
          // Sent elsewhere. What is here is kept apart, and goes only if Send is pressed again.
          elsewhere.current += 1;
          savedId.current = null;
          latest.current = { ...latest.current, id: null, key: crypto.randomUUID() };
          setDraft(latest.current);
          setNotice(`${toMailError(error).message} Your text is still here. Press Send only if you want to send it as a new message.`);
        }
        throw error;
      }
      savedEdits.current = wanted;
      const said = value.key ? mail.draftNotice?.(value.key) : null;
      if (said) {
        elsewhere.current += 1;
        setNotice(said);
      }
      return savedId.current;
    });
    queue.current = run;
    return run;
  };

  const autosave = useEffectEvent(() => {
    if (finished.current || inFlight.current || edits === savedEdits.current) return;
    save().then(
      () => setStatus(`Saved in Drafts at ${clock()}`),
      (error: unknown) => {
        const failed = toMailError(error);
        setStatus('Not saved yet');
        // Offline is said above, and a conflict in its own note. Anything else will not fix itself.
        if (failed.code !== 'offline' && failed.code !== 'conflict') setProblem(failed.message);
      },
    );
  });
  useEffect(() => {
    if (edits === 0) return;
    const timer = setTimeout(() => autosave(), 900);
    return () => clearTimeout(timer);
  }, [edits, online]);

  /**
   * Closes once the words are saved. If they can't be, the window stays: only Discard
   * throws them away. A send under way carries on by itself.
   */
  const leave = (): boolean | Promise<boolean> => {
    if (finished.current || inFlight.current) return true;
    takeTyped();
    if (edited.current === savedEdits.current) return true;
    return save().then(
      () => true,
      (error: unknown) => {
        setStatus('Not saved yet');
        setProblem(`This message couldn’t be saved, so the window stays open. ${toMailError(error).message} To throw it away, use Discard draft.`);
        resizeComposer('open');
        return false;
      },
    );
  };
  const close = () => {
    const may = leave();
    if (may === true) closeComposer(state.key);
    else void Promise.resolve(may).then((left) => left && closeComposer(state.key));
  };
  const guard = useEffectEvent(leave);
  useEffect(() => guardComposer(() => guard()), []);

  // Signing out, or anything else that takes the window away, still tries to keep the words.
  const flush = useEffectEvent(() => {
    if (finished.current || inFlight.current || edits === savedEdits.current) return;
    void attempt('save the draft', save);
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flush();
    };
  }, []);

  // Leaving the page now would lose the last words typed: the browser asks first.
  useEffect(() => {
    const leavingPage = (event: BeforeUnloadEvent) => {
      if (!finished.current && (edits !== savedEdits.current || Object.values(pending.current).some(Boolean))) event.preventDefault();
    };
    window.addEventListener('beforeunload', leavingPage);
    return () => window.removeEventListener('beforeunload', leavingPage);
  }, [edits]);

  // A reply starts with the cursor above the quoted text.
  useEffect(() => {
    if (state.draft.to.length > 0) {
      text.current?.focus();
      text.current?.setSelectionRange(0, 0);
      text.current?.scrollTo({ top: 0 });
    }
  }, [state.draft]);

  const upload = async (entry: Upload) => {
    const patch = (next: Partial<Upload>) => setUploads((list) => list.map((item) => (item.key === entry.key ? { ...item, ...next } : item)));
    patch({ error: null, progress: 0 });
    try {
      const attachment = await mail.uploadBlob(draft.accountId, entry.file, (progress) => patch({ progress }));
      setUploads((list) => list.filter((item) => item.key !== entry.key));
      update((current) => ({ attachments: [...current.attachments, attachment] }));
    } catch (error) {
      patch({ error: toMailError(error).message });
    }
  };
  const addFiles = (list: FileList | null) => {
    const added = [...(list ?? [])].map((file) => ({ key: nextUpload.current++, file, progress: 0, error: null }));
    setUploads((current) => [...current, ...added]);
    added.forEach((entry) => void upload(entry));
  };

  /** After the window is gone, a failure is said in a note that stays, with a way back. */
  const fail = (message: string) => {
    if (mounted.current) {
      setSending(false);
      setProblem(message);
    } else {
      const kept = { ...latest.current, id: savedId.current };
      const unsaved = edited.current !== savedEdits.current;
      showToast({ message, tone: 'error', action: { label: 'Open draft', run: () => openComposer(kept, unsaved) } });
    }
  };

  const send = async (withoutSubject = false) => {
    // A second Ctrl+Enter or click while the first is on its way does nothing.
    if (inFlight.current) return;
    takeTyped();
    const value = latest.current;
    const everyone = [...value.to, ...value.cc, ...value.bcc];
    const invalid = everyone.find((address) => !isValidEmail(address.email));
    if (everyone.length === 0) return setProblem('Add at least one recipient.');
    if (invalid) return setProblem(`“${invalid.email}” is not a complete email address.`);
    if (uploads.length > 0) return setProblem(uploads.some((entry) => entry.error) ? 'An attachment didn’t upload. Try it again or remove it.' : 'Wait until the attachments are uploaded.');
    if (!value.subject.trim() && !withoutSubject) return setNoSubject(true);
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    setNoSubject(false);
    const seen = elsewhere.current;
    try {
      const draftId = await save();
      // Changed or deleted elsewhere: say so, and send only when asked again.
      if (elsewhere.current !== seen) fail('Not sent. This draft was changed somewhere else. Check it, then press Send again.');
      else {
        await sendDraft(value.accountId, draftId);
        finished.current = true;
        closeComposer(state.key);
      }
    } catch (error) {
      const failed = toMailError(error);
      // Only what is known: an unconfirmed send is not called "not sent".
      if (failed.code === 'conflict') fail(`Not sent. ${failed.message}`);
      else if (error instanceof SendError && error.outcome !== 'notSent') fail(failed.message);
      else fail(`Not sent. ${failed.message}${online ? '' : ' Your text stays here. Send it when you’re back online.'}`);
    } finally {
      inFlight.current = false;
    }
  };

  const discard = async () => {
    if (inFlight.current) return;
    finished.current = true;
    closeComposer(state.key);
    await queue.current.catch(() => {});
    const saved = savedId.current;
    if (!saved || (await attempt('discard the draft', () => mail.discardDraft(latest.current.accountId, saved)))) showToast({ message: 'Draft discarded' });
  };

  // A real draft and its files belong to one account, so only its addresses are offered.
  const from = accounts.filter((account) => mail.isSample || account.id === draft.accountId).flatMap((account) => account.identities.map((identity) => ({ account, identity })));
  const title = draft.subject || (draft.inReplyTo ? 'Reply' : 'New message');

  return (
    // The shortcut is an extra; the Send and Close buttons do the same.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      className="composer" data-size={state.size} role="dialog" aria-label={title} data-dropping={dropping || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void send();
        } else if (event.key === 'Escape') close();
      }}
      onDragOver={(event) => { event.preventDefault(); setDropping(true); }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => { event.preventDefault(); setDropping(false); addFiles(event.dataTransfer.files); }}
    >
      <header className="composer-header">
        <button type="button" className="composer-title" onClick={() => resizeComposer(minimized ? 'open' : 'minimized')} aria-expanded={!minimized}>{title}</button>
        <IconButton className="composer-size" label={minimized ? 'Restore' : 'Minimize'} icon={minimized ? Maximize2 : Minus} onClick={() => resizeComposer(minimized ? 'open' : 'minimized')} />
        {!minimized && <IconButton className="composer-size" label={state.size === 'large' ? 'Smaller window' : 'Larger window'} icon={state.size === 'large' ? Minimize2 : Maximize2} onClick={() => resizeComposer(state.size === 'large' ? 'open' : 'large')} />}
        <IconButton label="Save and close" icon={X} onClick={close} />
      </header>
      <form className="composer-form" hidden={minimized} noValidate onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <div className="composer-notices" aria-live="polite">
          {!online && <Notice><p>You’re offline. Keep this window open; the draft saves when you’re back.</p></Notice>}
          {draft.sendError && !problem && <Notice tone="danger" title="This message was not sent"><p>{draft.sendError}</p></Notice>}
          {problem && <Notice tone="danger"><p>{problem}</p></Notice>}
          {notice && <Notice><p>{notice}</p></Notice>}
          {noSubject && <Notice actions={<Button onClick={() => void send(true)}>Send without subject</Button>}><p>This message has no subject.</p></Notice>}
        </div>
        {/* Nothing typed during a send would go with it, so nothing can be. */}
        <div className="composer-fields" inert={sending}>
          <div className="composer-line">
            <label htmlFor={`${id}-from`}>From</label>
            <select
              id={`${id}-from`} value={draft.identityId}
              onChange={(event) => {
                const next = from.find((option) => option.identity.id === event.target.value);
                const before = from.find((option) => option.identity.id === draft.identityId);
                if (next) change({ identityId: next.identity.id, accountId: next.account.id, text: before ? draft.text.replace(`\n\n${before.identity.signature}`, `\n\n${next.identity.signature}`) : draft.text });
              }}
            >
              {from.map(({ identity }) => <option key={identity.id} value={identity.id}>{identityLabel(identity)}</option>)}
            </select>
            <ChevronDown className="select-arrow" size={14} aria-hidden="true" />
          </div>
          <div className="composer-line">
            <Recipients label="To" accountId={draft.accountId} value={draft.to} onChange={(to) => change({ to })} text={typed.to} onText={(value) => type('to', value)} focusFirst={state.draft.to.length === 0} />
            {!showCopies && <button type="button" className="text-button copies" onClick={() => setShowCopies(true)}>Cc, Bcc</button>}
          </div>
          {showCopies && (
            <>
              <div className="composer-line"><Recipients label="Cc" accountId={draft.accountId} value={draft.cc} onChange={(cc) => change({ cc })} text={typed.cc} onText={(value) => type('cc', value)} /></div>
              <div className="composer-line"><Recipients label="Bcc" accountId={draft.accountId} value={draft.bcc} onChange={(bcc) => change({ bcc })} text={typed.bcc} onText={(value) => type('bcc', value)} /></div>
            </>
          )}
          <div className="composer-line">
            <label className="visually-hidden" htmlFor={`${id}-subject`}>Subject</label>
            <input id={`${id}-subject`} type="text" placeholder="Subject" value={draft.subject} autoComplete="off" onChange={(event) => change({ subject: event.target.value })} />
          </div>
        </div>
        <textarea ref={text} className="composer-text" aria-label="Message" value={draft.text} dir="auto" readOnly={sending} onChange={(event) => change({ text: event.target.value })} />
        {(draft.attachments.length > 0 || uploads.length > 0) && (
          <ul className="composer-files" aria-label="Attachments">
            {draft.attachments.map((attachment, index) => (
              <li key={`${index}-${attachment.blobId}`}>
                <FileIcon attachment={attachment} size={16} /><span className="composer-file-name">{attachment.name}</span><span className="hint">{fileSize(attachment.size)}</span>
                <IconButton label={`Remove ${attachment.name}`} icon={X} onClick={() => change({ attachments: draft.attachments.filter((item) => item !== attachment) })} />
              </li>
            ))}
            {uploads.map((entry) => (
              <li key={entry.key} data-failed={entry.error !== null || undefined}>
                <Paperclip size={16} aria-hidden="true" /><span className="composer-file-name">{entry.file.name}</span>
                {entry.error ? (
                  <><span className="field-error" role="alert">{entry.error}</span><IconButton label={`Retry ${entry.file.name}`} icon={RotateCw} onClick={() => void upload(entry)} /></>
                ) : (
                  <progress value={entry.progress} aria-label={`Uploading ${entry.file.name}`} />
                )}
                <IconButton label={`Remove ${entry.file.name}`} icon={X} onClick={() => setUploads((list) => list.filter((item) => item !== entry))} />
              </li>
            ))}
          </ul>
        )}
        <footer className="composer-footer">
          <Button variant="primary" type="submit" disabled={sending} title="Ctrl+Enter">Send</Button>
          <IconButton label="Attach files" icon={Paperclip} onClick={() => files.current?.click()} />
          <input ref={files} type="file" multiple hidden aria-label="Attach files" onChange={(event) => { addFiles(event.target.files); event.target.value = ''; }} />
          <span className="hint composer-status" role="status">{status}</span>
          <IconButton label="Discard draft" icon={Trash} disabled={sending} onClick={() => void discard()} />
        </footer>
      </form>
    </section>
  );
}
