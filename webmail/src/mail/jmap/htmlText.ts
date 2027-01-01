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
/** Start tags that close an open paragraph, as a browser reads it. */
const ENDS_P = words('address article aside blockquote details dialog div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre search section summary table ul');
/** What may sit in `<head>`. Anything else ends it, whether or not it was closed. */
const IN_HEAD = words('base basefont bgsound link meta noframes noscript script style template title head html');
/** Inside these, `<style/>` closes itself; in HTML it opens a style element. */
const FOREIGN = words('svg math');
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

/**
 * The text between the tags, entities still encoded, with a newline for each block.
 * `partial` is set when something ran to the end unclosed, so text may have gone with it.
 */
function strip(html: string): { text: string; partial: boolean } {
  let partial = false;
  /** How many `<svg>` and `<math>` are open. */
  let foreign = 0;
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
    const between = html.slice(at, open === -1 ? html.length : open);
    // Text ends a head that was never closed.
    if (dropped?.name === 'head' && /\S/.test(between)) dropped = null;
    if (!dropped) put(between);
    if (open === -1) break;

    const next = html[open + 1] ?? '';
    if (html.startsWith('<!--', open)) {
      // From the second dash, because "<!-->" is a whole comment.
      const close = html.indexOf('-->', open + 2);
      partial ||= close === -1;
      at = close === -1 ? html.length : close + 3;
    } else if (next === '!' || next === '?') {
      const close = html.indexOf('>', open);
      at = close === -1 ? html.length : close + 1;
    } else if (/[a-z]/i.test(next === '/' ? (html[open + 2] ?? '') : next)) {
      const tag = readTag(html, open);
      if (!tag) {
        partial = true;
        break;
      }
      const { name, closing } = tag;
      at = tag.end;

      if (FOREIGN.has(name) && !tag.selfClosing) foreign = Math.max(0, foreign + (closing ? -1 : 1));
      if (!closing && RAW.has(name)) {
        if (foreign > 0 && tag.selfClosing) continue;
        const endTag = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
        endTag.lastIndex = at;
        const end = endTag.exec(html)?.index;
        partial ||= end === undefined;
        at = end ?? html.length;
        continue;
      }
      if (dropped?.name === 'head' && !closing && !IN_HEAD.has(name)) dropped = null;
      // A hidden paragraph ends where the next block starts.
      if (dropped?.name === 'p' && !closing && name !== 'p' && ENDS_P.has(name)) dropped = null;
      if (dropped) {
        if (name === dropped.name) {
          if (closing) dropped.depth -= 1;
          else if (!SIBLINGS.has(name)) dropped.depth += 1;
          else if (!tag.hidden) dropped.depth = 0;
          if (dropped.depth > 0) continue;
          dropped = null;
          if (closing) continue;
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
  partial ||= dropped !== null && dropped.name !== 'head';
  return { text: out.join(''), partial };
}

export function readHtml(html: string): { text: string; partial: boolean } {
  const stripped = strip(html);
  const escaped = stripped.text.replace(/</g, '&lt;');
  const decoded = new DOMParser().parseFromString(`<body>${escaped}`, 'text/html').body.textContent ?? '';
  return { text: decoded.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), partial: stripped.partial };
}

export const htmlToText = (html: string): string => readHtml(html).text;
