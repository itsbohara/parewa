import type { Attachment, EmailAddress } from '../mail';

const DAY = 86_400_000;
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Time today, weekday this week, then a date. The year appears once it could be unclear. */
export function shortDate(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days <= 0) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (days < 7) return date.toLocaleDateString([], { weekday: 'short' });
  if (days < 180) return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
  return date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

export const longDate = (iso: string) =>
  new Date(iso).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export const displayName = (address: EmailAddress | undefined) => address?.name || address?.email || 'Unknown sender';
export const peopleList = (addresses: EmailAddress[]) => addresses.map(displayName).join(', ');
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const risky = /\.(exe|scr|bat|cmd|js|msi|vbs|apk|jar|com|ps1|sh|hta|lnk)$/i;
export const isRiskyFile = (attachment: Attachment) => risky.test(attachment.name);

export const isValidEmail = (text: string) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;.]+$/.test(text);

/** Reads `Name <a@b.example>` or a bare address. */
export function parseAddress(text: string): EmailAddress {
  const match = /^(.*?)<([^>]+)>$/.exec(text.trim());
  if (match) return { name: match[1]?.trim().replace(/^"|"$/g, '') || null, email: (match[2] ?? '').trim() };
  return { name: null, email: text.trim() };
}
