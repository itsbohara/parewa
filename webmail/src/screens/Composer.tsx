import { ChevronDown, Maximize2, Minimize2, Minus, Paperclip, RotateCw, Trash, X } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { FileIcon } from '../components/Attachments';
import { Recipients } from '../components/Recipients';
import { Button, IconButton, Notice } from '../components/ui';
import { mail, SendError, type Account, type Draft, type Id } from '../mail';
import { closeComposer, composerStore, resizeComposer, sendDraft, type ComposerState } from '../state/composer';
import { fileSize, identityLabel, isValidEmail } from '../state/format';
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

function ComposerWindow({ state, accounts }: { state: ComposerState; accounts: Account[] }) {
  const id = useId();
  const online = useOnline();
  const [draft, setDraft] = useState<Draft>(state.draft);
  const [showCopies, setShowCopies] = useState(draft.cc.length + draft.bcc.length > 0);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [edits, setEdits] = useState(0);
  const [status, setStatus] = useState<string>(draft.id ? 'Saved in Drafts' : '');
  const [problem, setProblem] = useState<string | null>(null);
  const [noSubject, setNoSubject] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const savedId = useRef<Id | null>(state.draft.id);
  const savedEdits = useRef(0);
  const finished = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextUpload = useRef(0);
  const text = useRef<HTMLTextAreaElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const minimized = state.size === 'minimized';

  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setEdits((count) => count + 1);
    setProblem(null);
    setNoSubject(false);
  };

  /** Saves run one after another, so a first save never creates two drafts. */
  const save = (): Promise<Id> => {
    const wanted = edits;
    const run = queue.current.catch(() => {}).then(async () => {
      savedId.current = await mail.saveDraft({ ...draft, id: savedId.current });
      savedEdits.current = wanted;
      const said = draft.key ? mail.draftNotice?.(draft.key) : null;
      if (said) setNotice(said);
      return savedId.current;
    });
    queue.current = run;
    return run;
  };

  const autosave = useEffectEvent(() => {
    if (finished.current || edits === savedEdits.current) return;
    save().then(
      () => setStatus(`Saved in Drafts at ${clock()}`),
      (error: unknown) => {
        const failed = toMailError(error);
        setStatus('Not saved yet');
        // Offline is said above. Anything else will not fix itself.
        if (failed.code !== 'offline') setProblem(failed.message);
      },
    );
  });
  useEffect(() => {
    if (edits === 0) return;
    const timer = setTimeout(() => autosave(), 900);
    return () => clearTimeout(timer);
  }, [edits, online]);

  // Closing or replacing the window keeps the last words typed.
  const flush = useEffectEvent(() => {
    if (finished.current || edits === savedEdits.current) return;
    void attempt('save the draft', save);
  });
  useEffect(() => () => flush(), []);

  // Leaving the page now would lose the last words typed: the browser asks first.
  useEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      if (!finished.current && edits !== savedEdits.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', leaving);
    return () => window.removeEventListener('beforeunload', leaving);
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
      setDraft((current) => ({ ...current, attachments: [...current.attachments, attachment] }));
      setEdits((count) => count + 1);
    } catch (error) {
      patch({ error: toMailError(error).message });
    }
  };
  const addFiles = (list: FileList | null) => {
    const added = [...(list ?? [])].map((file) => ({ key: nextUpload.current++, file, progress: 0, error: null }));
    setUploads((current) => [...current, ...added]);
    added.forEach((entry) => void upload(entry));
  };

  const send = async (withoutSubject = false) => {
    const everyone = [...draft.to, ...draft.cc, ...draft.bcc];
    const invalid = everyone.find((address) => !isValidEmail(address.email));
    if (everyone.length === 0) return setProblem('Add at least one recipient.');
    if (invalid) return setProblem(`“${invalid.email}” is not a complete email address.`);
    if (uploads.length > 0) return setProblem(uploads.some((entry) => entry.error) ? 'An attachment didn’t upload. Try it again or remove it.' : 'Wait until the attachments are uploaded.');
    if (!draft.subject.trim() && !withoutSubject) return setNoSubject(true);
    setSending(true);
    setProblem(null);
    try {
      const draftId = await save();
      await sendDraft(draft.accountId, draftId);
      finished.current = true;
      closeComposer();
    } catch (error) {
      setSending(false);
      const failed = toMailError(error);
      // Only what is known: an unconfirmed send is not called "not sent".
      if (failed.code === 'conflict' || (error instanceof SendError && error.outcome !== 'notSent')) setProblem(failed.message);
      else setProblem(`Not sent. ${failed.message} ${online ? '' : 'Your text stays here. Send it when you’re back online.'}`);
    }
  };

  const discard = async () => {
    finished.current = true;
    closeComposer();
    await queue.current.catch(() => {});
    const saved = savedId.current;
    if (!saved || (await attempt('discard the draft', () => mail.discardDraft(draft.accountId, saved)))) showToast({ message: 'Draft discarded' });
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
        } else if (event.key === 'Escape') closeComposer();
      }}
      onDragOver={(event) => { event.preventDefault(); setDropping(true); }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => { event.preventDefault(); setDropping(false); addFiles(event.dataTransfer.files); }}
    >
      <header className="composer-header">
        <button type="button" className="composer-title" onClick={() => resizeComposer(minimized ? 'open' : 'minimized')} aria-expanded={!minimized}>{title}</button>
        <IconButton className="composer-size" label={minimized ? 'Restore' : 'Minimize'} icon={minimized ? Maximize2 : Minus} onClick={() => resizeComposer(minimized ? 'open' : 'minimized')} />
        {!minimized && <IconButton className="composer-size" label={state.size === 'large' ? 'Smaller window' : 'Larger window'} icon={state.size === 'large' ? Minimize2 : Maximize2} onClick={() => resizeComposer(state.size === 'large' ? 'open' : 'large')} />}
        <IconButton label="Save and close" icon={X} onClick={closeComposer} />
      </header>
      <form className="composer-form" hidden={minimized} noValidate onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <div className="composer-notices" aria-live="polite">
          {!online && <Notice><p>You’re offline. Keep this window open; the draft saves when you’re back.</p></Notice>}
          {draft.sendError && !problem && <Notice tone="danger" title="This message was not sent"><p>{draft.sendError}</p></Notice>}
          {problem && <Notice tone="danger"><p>{problem}</p></Notice>}
          {notice && <Notice><p>{notice}</p></Notice>}
          {noSubject && <Notice actions={<Button onClick={() => void send(true)}>Send without subject</Button>}><p>This message has no subject.</p></Notice>}
        </div>
        <div className="composer-fields">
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
            <Recipients label="To" accountId={draft.accountId} value={draft.to} onChange={(to) => change({ to })} focusFirst={state.draft.to.length === 0} />
            {!showCopies && <button type="button" className="text-button copies" onClick={() => setShowCopies(true)}>Cc, Bcc</button>}
          </div>
          {showCopies && (
            <>
              <div className="composer-line"><Recipients label="Cc" accountId={draft.accountId} value={draft.cc} onChange={(cc) => change({ cc })} /></div>
              <div className="composer-line"><Recipients label="Bcc" accountId={draft.accountId} value={draft.bcc} onChange={(bcc) => change({ bcc })} /></div>
            </>
          )}
          <div className="composer-line">
            <label className="visually-hidden" htmlFor={`${id}-subject`}>Subject</label>
            <input id={`${id}-subject`} type="text" placeholder="Subject" value={draft.subject} autoComplete="off" onChange={(event) => change({ subject: event.target.value })} />
          </div>
        </div>
        <textarea ref={text} className="composer-text" aria-label="Message" value={draft.text} dir="auto" onChange={(event) => change({ text: event.target.value })} />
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
          <IconButton label="Discard draft" icon={Trash} onClick={() => void discard()} />
        </footer>
      </form>
    </section>
  );
}
