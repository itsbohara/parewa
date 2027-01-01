import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { dismissToast, toastStore, type Toast } from '../state/toasts';
import { IconButton } from './ui';

function Countdown({ until }: { until: number }) {
  const left = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 250);
    return () => clearInterval(timer);
  }, [until]);
  if (seconds === 0) return null;
  // Hidden from screen readers, which would otherwise read every second aloud.
  return <span aria-hidden="true" className="toast-count">{seconds}s</span>;
}

function ToastCard({ toast }: { toast: Toast }) {
  return (
    <div className="toast" data-tone={toast.tone}>
      <p>{toast.message}</p>
      {toast.until && <Countdown until={toast.until} />}
      {toast.action && (
        <button type="button" className="toast-action" onClick={() => { dismissToast(toast.id); toast.action?.run(); }}>{toast.action.label}</button>
      )}
      <IconButton label="Dismiss" icon={X} onClick={() => dismissToast(toast.id)} />
    </div>
  );
}

export function Toasts() {
  const toasts = toastStore.use();
  return (
    <div className="toasts">
      <div role="alert">{toasts.filter((toast) => toast.tone === 'error').map((toast) => <ToastCard key={toast.id} toast={toast} />)}</div>
      <div role="status">{toasts.filter((toast) => toast.tone === 'info').map((toast) => <ToastCard key={toast.id} toast={toast} />)}</div>
    </div>
  );
}
