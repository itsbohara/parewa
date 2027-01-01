import { AlertTriangle, CalendarDays, Download, File, FileSpreadsheet, FileText, Image, RotateCw, type LucideIcon } from 'lucide-react';
import { backend } from '#backend';
import { createElement, useState } from 'react';
import { mail, type Attachment, type Id } from '../mail';
import { count, fileSize, riskOf } from '../state/format';
import { toMailError } from '../state/resource';
import { showToast } from '../state/toasts';
import { ConfirmDialog } from './ui';

function iconFor(attachment: Attachment): LucideIcon {
  if (riskOf(attachment)) return AlertTriangle;
  if (attachment.type.startsWith('image/')) return Image;
  if (attachment.type === 'application/pdf') return FileText;
  if (attachment.type === 'text/calendar') return CalendarDays;
  if (/excel|sheet/.test(attachment.type)) return FileSpreadsheet;
  return File;
}

export const FileIcon = ({ attachment, size }: { attachment: Attachment; size: number }) =>
  createElement(iconFor(attachment), { size, 'aria-hidden': true });

function AttachmentItem({ accountId, attachment }: { accountId: Id; attachment: Attachment }) {
  const [state, setState] = useState<{ status: 'idle' | 'busy' } | { status: 'failed'; reason: string }>({ status: 'idle' });
  const [asking, setAsking] = useState(false);
  const risk = riskOf(attachment);
  const risky = risk !== null;

  const download = async () => {
    setState({ status: 'busy' });
    try {
      await mail.downloadBlob(accountId, attachment);
      setState({ status: 'idle' });
      if (backend.parts) showToast({ message: backend.parts.notes.downloaded(attachment.name) });
    } catch (error) {
      setState({ status: 'failed', reason: toMailError(error).message });
    }
  };

  const failed = state.status === 'failed';
  return (
    <li>
      <button
        type="button" className="attachment" data-risky={risky || undefined} data-failed={failed || undefined} aria-busy={state.status === 'busy'}
        aria-label={`${failed ? 'Retry download' : 'Download'} ${attachment.name}, ${fileSize(attachment.size)}`}
        onClick={() => { if (state.status !== 'busy') { if (risky) setAsking(true); else void download(); } }}
      >
        <FileIcon attachment={attachment} size={16} />
        <span className="attachment-text">
          <span className="attachment-name" title={attachment.name}>{attachment.name}</span>
          <span className="attachment-meta" role={failed ? 'alert' : undefined}>
            {failed ? `${state.reason} Try again` : state.status === 'busy' ? 'Downloading' : risk === 'program' ? 'Can run code on your device' : risk === 'webPage' ? 'Can run scripts when opened' : fileSize(attachment.size)}
          </span>
        </span>
        {failed ? <RotateCw size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
      </button>
      {asking && (
        <ConfirmDialog title="Download this file?" action="Download anyway" onConfirm={() => void download()} onClose={() => setAsking(false)}>
          <p>
            <strong className="break">{attachment.name}</strong>
            {risk === 'program' ? ' is a program, not a document. Opening it can harm your device.' : ' is a web page or drawing that can run scripts when opened, for example to show a false sign-in form.'} Only continue if you expected it.
          </p>
        </ConfirmDialog>
      )}
    </li>
  );
}

export function Attachments({ accountId, attachments }: { accountId: Id; attachments: Attachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <section className="attachments" aria-label={count(attachments.length, 'attachment')}>
      <ul>{attachments.map((attachment, index) => <AttachmentItem key={`${index}-${attachment.blobId}`} accountId={accountId} attachment={attachment} />)}</ul>
    </section>
  );
}
