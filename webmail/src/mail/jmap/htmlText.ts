/**
 * The readable text of an HTML body, in one pass over it. The sender chooses the HTML, and a
 * browser's tree builder takes far more than linear time on some of it: 480 KB of unclosed
 * tags held `DOMParser` for half a minute. So no tree is built. Tags are skipped, and
 * `DOMParser` only decodes the entities in what is left, which holds no tags.
 * Nothing here runs or fetches anything, and the HTML is then thrown away.
 */
const words = (list: string) => new Set(list.split(' '));

const BLOCKS = words('address article aside blockquote br caption dd details div dl dt figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tr ul');
/** Content that is never markup: it ends at the first matching end tag. */
const RAW = words('script style title textarea xmp iframe noembed noframes');
const DROPPED = words('head noscript template svg');
const VOID = words('area base br col embed hr img input link meta source track wbr');
/** The next one of these ends the one before, closed or not. */
const SIBLINGS = words('dd dt li option p td th tr');

const SPACE = /\s/;

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  hidden: boolean;
  end: number;
}

/** Reads the tag that starts at `html[at]`, or null if the input ends inside it. */
function readTag(html: string, at: number): Tag | null {
  const closing = html[at + 1] === '/';
  let i = at + (closing ? 2 : 1);
  const stops = (char: string | undefined) => char === undefined || char === '>' || char === '/' || SPACE.test(char);
  let from = i;
  while (!stops(html[i])) i += 1;
  const name = html.slice(from, i).toLowerCase();
  let hidden = false;
  while (i < html.length) {
    const char = html[i] as string;
    if (char === '>') return { name, closing, selfClosing: html[i - 1] === '/', hidden, end: i + 1 };
    if (char === '/' || SPACE.test(char)) {
      i += 1;
      continue;
    }
    // An attribute. Only a quote right after "=" can hold a ">".
    from = i;
    i += 1;
    while (!stops(html[i]) && html[i] !== '=') i += 1;
    if (html.slice(from, i).toLowerCase() === 'hidden') hidden = true;
    while (i < html.length && SPACE.test(html[i] as string)) i += 1;
    if (html[i] !== '=') continue;
    i += 1;
    while (i < html.length && SPACE.test(html[i] as string)) i += 1;
    const quote = html[i];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      if (close === -1) return null;
      i = close + 1;
    } else {
      while (i < html.length && html[i] !== '>' && !SPACE.test(html[i] as string)) i += 1;
    }
  }
  return null;
}

/** The text between the tags, entities still encoded, with a newline for each block. */
function strip(html: string): string {
  const out: string[] = [];
  let lineStart = true;
  const put = (piece: string) => {
    if (!piece) return;
    out.push(piece);
    lineStart = piece.endsWith('\n');
  };
  /** The element whose content is being left out, and how many of its name are open. */
  let dropped: { name: string; depth: number } | null = null;

  let at = 0;
  while (at < html.length) {
    const open = html.indexOf('<', at);
    if (!dropped) put(html.slice(at, open === -1 ? html.length : open));
    if (open === -1) break;

    const next = html[open + 1] ?? '';
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4);
      at = close === -1 ? html.length : close + 3;
    } else if (next === '!' || next === '?') {
      const close = html.indexOf('>', open);
      at = close === -1 ? html.length : close + 1;
    } else if (/[a-z]/i.test(next === '/' ? (html[open + 2] ?? '') : next)) {
      const tag = readTag(html, open);
      if (!tag) break;
      const { name, closing } = tag;
      at = tag.end;

      if (!closing && RAW.has(name)) {
        const endTag = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
        endTag.lastIndex = at;
        at = endTag.exec(html)?.index ?? html.length;
        continue;
      }
      if (dropped) {
        if (name === dropped.name) {
          if (closing) dropped.depth -= 1;
          else if (!SIBLINGS.has(name)) dropped.depth += 1;
          else if (!tag.hidden) dropped.depth = 0;
          if (dropped.depth > 0) continue;
          dropped = null;
          if (closing) continue;
        } else if (name === 'body' && dropped.name === 'head') {
          dropped = null;
        } else {
          continue;
        }
      }
      if (!closing && (DROPPED.has(name) || tag.hidden) && !VOID.has(name) && !tag.selfClosing) {
        dropped = { name, depth: 1 };
        continue;
      }
      if (name === 'td' || name === 'th') put(' ');
      // A block starts on a new line, and ends one.
      if (BLOCKS.has(name) && (closing || name === 'br' || !lineStart)) put('\n');
    } else {
      put('<');
      at = open + 1;
    }
  }
  return out.join('');
}

export function htmlToText(html: string): string {
  const escaped = strip(html).replace(/</g, '&lt;');
  const decoded = new DOMParser().parseFromString(`<body>${escaped}`, 'text/html').body.textContent ?? '';
  return decoded.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
