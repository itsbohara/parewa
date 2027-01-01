import type { EmailFilter } from '../mail';

/** Turns `from:asha has:attachment roof` into a filter. Unknown operators stay as text. */
export function parseSearch(query: string): EmailFilter {
  const filter: EmailFilter = {};
  const words: string[] = [];
  for (const token of query.match(/\w+:"[^"]*"|"[^"]*"|\S+/g) ?? []) {
    const match = /^(\w+):(.+)$/.exec(token);
    const value = (match?.[2] ?? '').replace(/"/g, '');
    switch (match?.[1]?.toLowerCase()) {
      case 'from':
        filter.from = value;
        break;
      case 'to':
        filter.to = value;
        break;
      case 'subject':
        filter.subject = value;
        break;
      case 'in':
        filter.inMailbox = value.toLowerCase();
        break;
      case 'has':
        if (value === 'attachment') filter.hasAttachment = true;
        else words.push(token);
        break;
      case 'is':
        if (value === 'unread') filter.unread = true;
        else if (value === 'starred') filter.flagged = true;
        else words.push(token);
        break;
      default:
        words.push(token.replace(/"/g, ''));
    }
  }
  if (words.length > 0) filter.text = words.join(' ');
  return filter;
}

/** Adds or removes one operator, for the filter buttons above the results. */
export function toggleOperator(query: string, operator: string): string {
  const parts = query.split(/\s+/).filter(Boolean);
  return (parts.includes(operator) ? parts.filter((part) => part !== operator) : [...parts, operator]).join(' ');
}
