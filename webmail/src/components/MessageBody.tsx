import { backend } from '#backend';
import { useEffect, useMemo, useRef, useState } from 'react';
import { mail, type Email } from '../mail';
import { splitQuote } from '../state/format';
import { showToast } from '../state/toasts';

const isRemote = (src: string) => /^https?:/i.test(src);

export const hasRemoteImages = (html: string | null) => html !== null && /<img[^<>]+src="https?:/i.test(html);

const placeholder = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 200"><rect width="560" height="200" fill="#f0f0f0"/><path d="M262 116l12-15 9 10 7-7 10 12z" fill="#a3a3a3"/><rect x="255" y="80" width="50" height="42" rx="5" fill="none" stroke="#a3a3a3" stroke-width="2.5"/></svg>',
)}`;

/**
 * Builds the page shown inside the sandboxed frame. The sandbox runs no scripts and the
 * policy allows no network. A real client also needs a tested HTML sanitizer.
 */
export function buildFrame(html: string, showImages: boolean): string {
  const page = new DOMParser().parseFromString(html, 'text/html');
  page.querySelectorAll('script, iframe, object, embed, form, link, meta, base').forEach((node) => node.remove());
  page.querySelectorAll('*').forEach((node) => {
    for (const { name } of [...node.attributes]) if (name.startsWith('on')) node.removeAttribute(name);
  });
  page.querySelectorAll('img').forEach((image) => {
    const src = image.getAttribute('src') ?? '';
    if (!isRemote(src)) return;
    image.setAttribute('src', showImages ? mail.loadRemoteImage(src) : placeholder);
    // Same space before and after loading, so the text does not jump.
    image.style.aspectRatio = `${image.getAttribute('width') ?? 16} / ${image.getAttribute('height') ?? 9}`;
    image.style.objectFit = 'cover';
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>html{background:#fff}body{margin:0;padding:20px;font-family:system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%}</style></head><body>${page.body.innerHTML}</body></html>`;
}

const showLink = (url: string) => showToast({ message: `Links don’t open ${backend.parts?.notes.linksClosed ?? 'yet'}. This one goes to ${url}` });

function HtmlBody({ html, showImages, linksOff, title }: { html: string; showImages: boolean; linksOff: boolean; title: string }) {
  const [height, setHeight] = useState(320);
  const frame = useRef<HTMLIFrameElement>(null);
  const source = useMemo(() => buildFrame(html, showImages), [html, showImages]);
  const fit = () => {
    const body = frame.current?.contentDocument?.body;
    if (body?.firstElementChild) setHeight(Math.ceil(body.getBoundingClientRect().height));
  };

  // The text wraps differently when the pane changes width. Waiting for the next frame keeps
  // the new height out of the observer's own cycle.
  useEffect(() => {
    let request = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(request);
      request = requestAnimationFrame(fit);
    });
    if (frame.current) observer.observe(frame.current);
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
    };
  }, []);

  return (
    <iframe
      ref={frame} className="html-body" title={title} srcDoc={source} sandbox="allow-same-origin" style={{ height }}
      onLoad={(event) => {
        const page = event.currentTarget.contentDocument;
        if (!page) return;
        fit();
        page.addEventListener('click', (click) => {
          const link = (click.target as Element | null)?.closest?.('a');
          if (!link) return;
          click.preventDefault();
          if (linksOff) showToast({ message: `Links are off in this message. This one goes to ${link.href}` });
          else showLink(link.href);
        });
        // Keep the app's shortcuts working while the message has focus.
        page.addEventListener('keydown', (key) => {
          if (!key.ctrlKey && !key.metaKey && !key.altKey) window.dispatchEvent(new KeyboardEvent('keydown', { key: key.key }));
        });
      }}
    />
  );
}

/** Converting a longer host name takes seconds: `new URL` is far from linear on one. */
const MAX_CONVERTED = 4000;

/** The address a browser would really go to, when it is not what the characters seem to say. */
function realAddress(url: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/[^\u0000-\u007f]/.test(url)) return url;
  // Too long to convert: written out as codes instead, so no character can pass for another.
  // eslint-disable-next-line no-control-regex
  if (url.length > MAX_CONVERTED) return url.replace(/[^\u0000-\u007f]/gu, (char) => (/\p{Surrogate}/u.test(char) ? '%EF%BF%BD' : encodeURIComponent(char)));
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/**
 * Addresses are text, not links: a link would still open by middle-click, Ctrl-click or the
 * context menu. `<bdi>` keeps direction overrides in the message from reordering them.
 */
function withAddresses(text: string) {
  return text.split(/(https?:\/\/[^\s<>"]+)/g).map((part, index) =>
    index % 2 === 1 ? <bdi key={index} dir="ltr">{realAddress(part)}</bdi> : part,
  );
}

function TextBody({ text }: { text: string }) {
  const [own, quoted] = splitQuote(text);
  return (
    <div className="text-body">
      <p dir="auto">{withAddresses(own)}</p>
      {quoted && (
        <details className="quoted">
          <summary>Show earlier text</summary>
          <p dir="auto">{withAddresses(quoted.replace(/^> ?/gm, ''))}</p>
        </details>
      )}
    </div>
  );
}

export function MessageBody({ email, showImages }: { email: Email; showImages: boolean }) {
  if (email.htmlBody !== null) {
    return <HtmlBody html={email.htmlBody} showImages={showImages} linksOff={email.warning?.kind === 'phishing'} title={`Message: ${email.subject}`} />;
  }
  return <TextBody text={email.textBody ?? ''} />;
}
