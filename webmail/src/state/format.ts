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

export const identityLabel = (identity: { name: string; email: string }) => (identity.name ? `${identity.name} (${identity.email})` : identity.email);
export const displayName = (address: EmailAddress | undefined) => address?.name || address?.email || 'Unknown sender';
export const peopleList = (addresses: EmailAddress[]) => addresses.map(displayName).join(', ');
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const program = /\.(exe|scr|bat|cmd|js|msi|vbs|apk|jar|com|ps1|sh|hta|lnk)$/i;
/** A browser runs the scripts in these when a saved copy is opened. */
const webPage = /\.(html?|xhtml|xht|shtml|mht|mhtml|svgz?|xml)$/i;

export function riskOf(attachment: Attachment): 'program' | 'webPage' | null {
  if (program.test(attachment.name)) return 'program';
  return webPage.test(attachment.name) ? 'webPage' : null;
}

/**
 * Splits off the earlier messages quoted at the end: from the first line starting with ">",
 * with its "On … wrote:" line and the blank lines before it. One pass over the text: a
 * sender chooses it, so it must not be matched with anything that can backtrack.
 */
export function splitQuote(text: string): [own: string, quoted: string] {
  let at = text.startsWith('>') ? 0 : text.indexOf('\n>') + 1;
  if (at === 0 && !text.startsWith('>')) return [text, ''];
  if (at > 1) {
    const start = text.lastIndexOf('\n', at - 2) + 1;
    const before = text.slice(start, at - 1);
    if (before.length > 'On  wrote:'.length && before.startsWith('On ') && before.endsWith(' wrote:')) at = start;
  }
  let end = at;
  while (end > 0 && text[end - 1] === '\n') end -= 1;
  return [text.slice(0, end), text.slice(at).trim()];
}

export const isValidEmail = (text: string) => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;.]+$/.test(text);

/** Reads `Name <a@b.example>` or a bare address. */
/** The addresses in what was typed into a recipient field. */
export const typedAddresses = (text: string): EmailAddress[] => text.split(/[,;\n]/).filter((part) => part.trim()).map(parseAddress);

export function parseAddress(text: string): EmailAddress {
  const match = /^(.*?)<([^>]+)>$/.exec(text.trim());
  if (match) return { name: match[1]?.trim().replace(/^"|"$/g, '') || null, email: (match[2] ?? '').trim() };
  return { name: null, email: text.trim() };
}
