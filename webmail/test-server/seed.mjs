// Test mail, put in place with JMAP Email/import. Invented people, reserved domains.
import { Buffer } from 'node:buffer';

const CORE = 'urn:ietf:params:jmap:core';
const MAIL = 'urn:ietf:params:jmap:mail';

const encoded = (text) => (/^[\x20-\x7e]*$/.test(text) ? text : `=?utf-8?B?${Buffer.from(text).toString('base64')}?=`);
const base64 = (data) => Buffer.from(data).toString('base64').replace(/(.{76})/g, '$1\r\n');

function part({ type, body, name, disposition }) {
  const headers = [`Content-Type: ${type}${type.startsWith('text/') ? '; charset=utf-8' : ''}`, 'Content-Transfer-Encoding: base64'];
  if (name) headers.push(`Content-Disposition: ${disposition ?? 'attachment'}; filename*=utf-8''${encodeURIComponent(name)}`);
  return `${headers.join('\r\n')}\r\n\r\n${base64(body)}`;
}

function multipart(kind, parts, tag) {
  const boundary = `parewa-${tag}-${kind}`;
  return `Content-Type: multipart/${kind}; boundary="${boundary}"\r\n\r\n${parts.map((each) => `--${boundary}\r\n${each}\r\n`).join('')}--${boundary}--\r\n`;
}

let count = 0;

export function message({ from, to, cc, subject, date, text, html, attachments = [], replyTo, id }) {
  count += 1;
  const bodies = [text !== undefined && part({ type: 'text/plain', body: text }), html !== undefined && part({ type: 'text/html', body: html })].filter(Boolean);
  let content = bodies.length > 1 ? multipart('alternative', bodies, count) : bodies[0];
  if (attachments.length > 0) content = multipart('mixed', [content, ...attachments.map(part)], count);
  const address = (value) => value.replace(/^(.*) <(.*)>$/, (_, name, email) => `${encoded(name)} <${email}>`);
  const headers = [
    `From: ${address(from)}`, `To: ${to.map(address).join(', ')}`, cc && `Cc: ${cc.map(address).join(', ')}`,
    `Subject: ${encoded(subject)}`, `Date: ${date.toUTCString()}`, `Message-ID: <${id ?? `m${count}@seed.example.test`}>`,
    replyTo && `In-Reply-To: <${replyTo}>`, replyTo && `References: <${replyTo}>`, 'MIME-Version: 1.0',
  ].filter(Boolean);
  return `${headers.join('\r\n')}\r\n${content}`;
}

async function client(url, account) {
  const authorization = `Basic ${Buffer.from(`${account.email}:${account.password}`).toString('base64')}`;
  const session = await (await fetch(`${url}/jmap/session`, { headers: { authorization } })).json();
  const accountId = session.primaryAccounts[MAIL];
  const call = async (methodCalls) => {
    const response = await fetch(`${url}/jmap/`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ using: [CORE, MAIL], methodCalls }) });
    if (!response.ok) throw new Error(`JMAP ${response.status}: ${await response.text()}`);
    const answers = (await response.json()).methodResponses;
    for (const [name, value] of answers) {
      if (name === 'error' || Object.keys(value.notCreated ?? {}).length > 0) throw new Error(`Seeding failed: ${JSON.stringify(value).slice(0, 500)}`);
    }
    return answers.map(([, value]) => value);
  };
  const upload = async (raw) => {
    const response = await fetch(`${url}/jmap/upload/${accountId}/`, { method: 'POST', headers: { authorization, 'content-type': 'message/rfc822' }, body: raw });
    if (!response.ok) throw new Error(`Upload ${response.status}`);
    return (await response.json()).blobId;
  };
  return { accountId, call, upload };
}

/** Imports `mail` (oldest first), four uploads at a time, which is Stalwart's limit. */
async function deliver({ accountId, call, upload }, mail) {
  for (let at = 0; at < mail.length; at += 100) {
    const batch = mail.slice(at, at + 100);
    const blobs = [];
    for (let from = 0; from < batch.length; from += 4) blobs.push(...(await Promise.all(batch.slice(from, from + 4).map((entry) => upload(entry.raw)))));
    const emails = Object.fromEntries(batch.map((entry, index) => [`e${index}`, {
      blobId: blobs[index], mailboxIds: { [entry.mailbox]: true }, keywords: entry.keywords ?? {}, receivedAt: entry.date.toISOString().replace(/\.\d+Z$/, 'Z'),
    }]));
    await call([['Email/import', { accountId, emails }, 'i']]);
  }
}

export async function seed(url, accounts, { bulk }) {
  const asha = await client(url, accounts.asha);
  const [found] = await asha.call([['Mailbox/get', { accountId: asha.accountId, ids: null }, 'm']]);
  const byRole = Object.fromEntries(found.list.filter((box) => box.role).map((box) => [box.role, box.id]));
  const create = {};
  for (const [role, name] of [['archive', 'Archive'], ['drafts', 'Drafts'], ['sent', 'Sent Items'], ['junk', 'Junk Mail'], ['trash', 'Deleted Items']]) {
    if (!byRole[role]) create[role] = { name, role };
  }
  create.projects = { name: 'Projects' };
  create.roof = { name: 'Roof repair', parentId: '#projects' };
  create.deep = { name: 'Quotes', parentId: '#roof' };
  create.nepali = { name: 'परिवार' };
  create.bulk = { name: 'Bulk' };
  const [made] = await asha.call([['Mailbox/set', { accountId: asha.accountId, create }, 's']]);
  const box = { ...byRole, ...Object.fromEntries(Object.entries(made.created).map(([key, value]) => [key, value.id])) };

  const now = Date.now();
  const ago = (hours) => new Date(now - hours * 3_600_000);
  const me = `Asha <${accounts.asha.email}>`;
  const mail = [];
  const add = (mailbox, hours, fields, keywords = {}) => mail.push({ mailbox, date: ago(hours), keywords, raw: message({ to: [me], ...fields, date: ago(hours) }) });
  const seen = { $seen: true };

  add(box.inbox, 50, { from: 'Nabin Karki <nabin@example.org>', subject: 'Roof quote', id: 'roof-1@example.org', text: 'Namaste,\n\nThe roof quote is ready. Shall we meet on Friday?\n\nNabin' }, seen);
  add(box.sent, 49, { from: me, to: ['Nabin Karki <nabin@example.org>'], subject: 'Re: Roof quote', id: 'roof-2@example.test', replyTo: 'roof-1@example.org', text: 'Friday works.\n\n> The roof quote is ready. Shall we meet on Friday?' }, seen);
  add(box.inbox, 2, { from: 'Nabin Karki <nabin@example.org>', subject: 'Re: Roof quote', id: 'roof-3@example.org', replyTo: 'roof-2@example.test', text: 'Good. The drawing is attached: https://example.org/roof', attachments: [{ type: 'application/pdf', name: 'roof drawing.pdf', body: '%PDF-1.4 test drawing' }] });
  add(box.inbox, 3, { from: 'सीता शर्मा <sita@example.org>', subject: 'दसैंको भेटघाट', text: 'नमस्ते आशा,\n\nयो वर्ष दसैंमा घर आउनुहुन्छ? क्षमा गर्नुहोला, ढिलो लेखें।\n\nसीता', attachments: [{ type: 'text/plain', name: 'निम्तो.txt', body: 'निम्तो: शुक्रबार साँझ' }] }, { $flagged: true });
  add(box.inbox, 4, {
    from: 'Hill Shop <news@shop.example.com>', subject: 'HTML only offer',
    html: '<html><head><style>p{color:red}</style><title>hidden title</title></head><body><h1>Autumn offer</h1><p>Warm socks at <a href="https://shop.example.com/socks">our shop</a>.</p><img src="https://tracker.example.com/open.gif" width="1" height="1"><script>document.title="ran"</script><table><tr><td>Wool</td><td>Rs 400</td></tr></table></body></html>',
  });
  add(box.inbox, 5, {
    from: '"Accounts\u202e" <billing@example.net>', subject: 'Invoice \u202egpj.exe', text: '<img src="https://tracker.example.com/x.png"> is shown as text, not loaded.',
    attachments: [
      { type: 'image/png', name: 'photo\u202egnp.exe', body: 'not really a program' },
      { type: 'text/html', name: '../../etc/page.html', body: '<script>alert(1)</script>' },
    ],
  });
  add(box.inbox, 30, { from: 'Maya <maya@example.org>', subject: 'Both kinds', text: 'The plain text version.', html: '<p>The <b>HTML</b> version.</p>' }, seen);
  add(box.inbox, 31, { from: 'Maya <maya@example.org>', subject: 'A long letter', text: 'A line of a very long letter.\n'.repeat(30_000) }, seen);
  add(box.drafts, 6, { from: me, to: ['Maya <maya@example.org>'], subject: 'Half written', text: 'Dear Maya,' }, { $draft: true, $seen: true });
  add(box.junk, 7, { from: 'Prize <prize@example.net>', subject: 'You won a pelican', text: 'Claim it now.' });
  add(box.trash, 8, { from: 'Old <old@example.net>', subject: 'Thrown away pelican', text: 'Gone.' }, seen);
  add(box.roof, 60, { from: 'Nabin Karki <nabin@example.org>', subject: 'Slates', text: 'Slates arrive next week.' }, seen);
  // An image between two pieces of text, as phone mail programs send one.
  add(box.projects, 63, { from: 'Maya <maya@example.org>', subject: 'Sketch inside', text: 'Before the sketch.', attachments: [{ type: 'image/png', name: 'sketch.png', disposition: 'inline', body: 'not really a picture' }, { type: 'text/plain', body: 'After the sketch.' }] }, seen);
  add(box.deep, 61, { from: 'Nabin Karki <nabin@example.org>', subject: 'Second quote', text: 'A cheaper one.' }, seen);
  add(box.nepali, 62, { from: 'आमा <ama@example.org>', subject: 'फोटोहरू', text: 'फोटो पठाइदेऊ है।' }, seen);
  for (let n = bulk; n > 0; n -= 1) {
    mail.push({ mailbox: box.bulk, date: ago(100 + n), keywords: n % 10 === 0 ? {} : seen, raw: message({ from: 'Logger <log@example.net>', to: [me], subject: `Report number ${n}`, date: ago(100 + n), text: `Nothing happened, entry ${n}.` }) });
  }
  await deliver(asha, mail);

  const bikash = await client(url, accounts.bikash);
  const [theirs] = await bikash.call([['Mailbox/get', { accountId: bikash.accountId, ids: null }, 'm']]);
  await deliver(bikash, [{
    mailbox: theirs.list.find((entry) => entry.role === 'inbox').id, date: ago(1),
    raw: message({ from: 'Maya <maya@example.org>', to: [`Bikash <${accounts.bikash.email}>`], subject: 'Only for Bikash', date: ago(1), text: 'Private to Bikash.' }),
  }]);
}

/** For tests: one more message in `account`'s inbox, as if it had just arrived. */
export async function arrive(url, account, subject) {
  const jmap = await client(url, account);
  const [found] = await jmap.call([['Mailbox/get', { accountId: jmap.accountId, ids: null }, 'm']]);
  const date = new Date();
  await deliver(jmap, [{ mailbox: found.list.find((box) => box.role === 'inbox').id, date, raw: message({ from: 'Maya <maya@example.org>', to: [account.email], subject, date, text: 'Just in.' }) }]);
}

/** For tests: what the server would report as changed if anything had been written. */
export async function stateOf(url, account) {
  const jmap = await client(url, account);
  const { accountId } = jmap;
  const [emails, mailboxes, threads] = await jmap.call([['Email/get', { accountId, ids: [] }, 'e'], ['Mailbox/get', { accountId, ids: null }, 'm'], ['Thread/get', { accountId, ids: [] }, 't']]);
  return { emails: emails.state, threads: threads.state, mailboxes: mailboxes.list.map((box) => [box.name, box.totalEmails, box.unreadEmails]).sort() };
}
