import type { Account, Alias, Attachment, Email, EmailAddress, Id, Subscription } from '../types';

/** Invented people and companies. Every domain uses the reserved `.example` ending. */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface MockMailbox {
  id: Id;
  name: string;
  parentId: Id | null;
  role: 'inbox' | 'archive' | 'drafts' | 'sent' | 'junk' | 'trash' | null;
  sortOrder: number;
}

export interface AccountData {
  account: Account;
  mailboxes: MockMailbox[];
  emails: Email[];
  subscriptions: Pick<Subscription, 'id' | 'sender' | 'description' | 'oneClick' | 'issuesPerMonth' | 'state'>[];
  aliases: Alias[];
}

const person = (name: string, email: string): EmailAddress => ({ name, email });

const maya = person('Maya Tamang', 'maya@tamang.example');
const mayaTea = person('Maya Tamang', 'maya@himalleaf.example');
const asha = person('Asha Tamang', 'asha@tamang.example');
const bikash = person('Bikash Tamang', 'bikash@tamang.example');
const aama = person('आमा', 'aama@tamang.example');
const jonas = person('Jonas Weber', 'jonas@weber-studio.example');
const priya = person('Priya Nair', 'priya.nair@openfields.example');
const school = person('Banyan Tree School', 'office@banyantree.example');
const clinic = person('Lakeside Dental', 'reception@lakesidedental.example');
const trek = person('Ridgeline Treks', 'bookings@ridgeline.example');
const library = person('City Library', 'notices@citylibrary.example');
const power = person('Valley Electricity', 'billing@valleyelectric.example');
const sam = person('Sam Okafor', 'sam@okafor.example');
const slowWeb = person('The Slow Web', 'letters@slowweb.example');
const fernPost = person('Fern & Pot', 'hello@fernandpot.example');
const mapRoom = person('Map Room', 'weekly@maproom.example');
const dealDrum = person('Deal Drum', 'offers@dealdrum.example');
const kettle = person('Kettle Notes', 'notes@kettle.example');

const pass = { spf: 'pass', dkim: 'pass', dmarc: 'pass' } as const;

interface Seed extends Partial<Omit<Email, 'mailboxIds' | 'keywords' | 'receivedAt' | 'preview' | 'from'>> {
  id: Id;
  from: EmailAddress;
  /** Milliseconds before now. */
  ago: number;
  box: Id;
  unread?: boolean;
  starred?: boolean;
}

export function toPreview(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.startsWith('>') && !/^On .* wrote:$/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function htmlToText(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&');
}

function build(now: number, owner: EmailAddress, seeds: Seed[]): Email[] {
  return seeds.map(({ id, from, ago, box, unread, starred, ...rest }) => ({
    id,
    threadId: rest.threadId ?? `t-${id}`,
    mailboxIds: { [box]: true },
    keywords: {
      ...(unread ? {} : { $seen: true as const }),
      ...(starred ? { $flagged: true as const } : {}),
      ...(box === 'drafts' ? { $draft: true as const } : {}),
    },
    from: [from],
    to: rest.to ?? [owner],
    cc: rest.cc ?? [],
    bcc: rest.bcc ?? [],
    subject: rest.subject ?? '',
    receivedAt: new Date(now - ago).toISOString(),
    preview: toPreview(rest.textBody ?? htmlToText(rest.htmlBody ?? '')),
    textBody: rest.textBody ?? null,
    htmlBody: rest.htmlBody ?? null,
    attachments: rest.attachments ?? [],
    checks: rest.checks ?? (from.email === owner.email ? null : pass),
    warning: rest.warning ?? null,
    subscriptionId: rest.subscriptionId ?? null,
    encrypted: false,
    keyLost: false,
    sendError: rest.sendError ?? null,
  }));
}

const file = (name: string, type: string, size: number): Attachment => ({ blobId: `b-${name}`, name, type, size });

interface Issue {
  tint: string;
  brand: string;
  title: string;
  intro: string;
  image?: string;
  items: [string, string][];
}

/** A typical newsletter: tables, inline styles and remote images. */
function newsletter({ tint, brand, title, intro, image, items }: Issue): string {
  const picture = (name: string, height: number) =>
    `<img src="https://images.parewa-mock.example/${name}" alt="" width="560" height="${height}" style="display:block;width:100%;height:auto;border-radius:6px">`;
  return `<div style="max-width:560px;margin:0 auto;padding:8px 4px 24px;color:#22292f;font-size:16px;line-height:1.6">
  <p style="margin:0 0 20px;font-size:14px;font-weight:700;color:${tint}">${brand}</p>
  ${image ? picture(image, 260) : ''}
  <h1 style="margin:22px 0 10px;font-size:27px;line-height:1.2">${title}</h1>
  <p style="margin:0 0 22px">${intro}</p>
  ${items
    .map(
      ([heading, text], index) =>
        `${index === 1 && image ? picture(`${image}-2`, 180) : ''}<h2 style="margin:22px 0 4px;font-size:18px">${heading}</h2><p style="margin:0 0 8px">${text}</p><p style="margin:0"><a href="https://${brand.toLowerCase().replace(/[^a-z]/g, '')}.example/read" style="color:${tint}">Read more</a></p>`,
    )
    .join('')}
  <p style="margin:32px 0 0;padding-top:16px;border-top:1px solid #dfe4e8;font-size:13px;color:#5b6770">You get this because you signed up at ${brand}.</p>
</div>`;
}

function personal(now: number): AccountData {
  const seeds: Seed[] = [
    {
      id: 'tihar-1', threadId: 'tihar', from: asha, ago: 2 * DAY + 5 * HOUR, box: 'inbox', to: [maya, bikash],
      subject: 'New Year lunch at Aama’s',
      textBody: 'Hi both,\n\nAama wants everyone at the house for lunch on Saturday. She says one o’clock, which means the momo will be ready at two.\n\nCan you each say what you’re bringing? I have the drinks.\n\nAsha',
    },
    {
      id: 'tihar-2', threadId: 'tihar', from: maya, ago: 2 * DAY + 2 * HOUR, box: 'sent', to: [asha], cc: [bikash],
      subject: 'Re: New Year lunch at Aama’s',
      textBody: 'I’ll bring the achar and a big flask of tea. Do we need chairs?\n\nMaya\n\nOn Tuesday, Asha Tamang wrote:\n> Aama wants everyone at the house for lunch on Saturday.\n> Can you each say what you’re bringing?',
    },
    {
      id: 'tihar-3', threadId: 'tihar', from: bikash, ago: 38 * MINUTE, box: 'inbox', to: [maya, asha], unread: true, starred: true,
      subject: 'Re: New Year lunch at Aama’s',
      textBody: 'We have six chairs and there are nine of us, so yes please.\n\nI found the photos from last year too, the one with the goat is in there. The plan for who picks up whom is in the PDF.\n\nBikash\n\nOn Wednesday, Maya Tamang wrote:\n> I’ll bring the achar and a big flask of tea. Do we need chairs?',
      attachments: [file('last-year-01.jpg', 'image/jpeg', 2_411_000), file('last-year-goat.jpg', 'image/jpeg', 3_120_400), file('pickup-plan.pdf', 'application/pdf', 84_200)],
    },
    {
      id: 'jonas', from: jonas, ago: 3 * HOUR, box: 'inbox', unread: true,
      subject: 'Second round of the label sketches',
      textBody: 'Hi Maya,\n\nI took your notes and dropped the mountain. The leaf now carries the whole label, and the batch number has its own line so you can stamp it by hand.\n\nTwo questions before I draw the final version:\n\n1. Is the tin round or square?\n2. Do you want the Nepali name above or below the English one?\n\nNo rush, I’m back at my desk on Monday.\n\nJonas',
      attachments: [file('labels-round-2.pdf', 'application/pdf', 5_830_000)],
    },
    {
      id: 'phish', from: person('Parewa Mail Support', 'security@parewa-verify.example'), ago: 5 * HOUR, box: 'inbox', unread: true,
      subject: 'Your mailbox will be closed today',
      htmlBody: '<div style="max-width:540px;margin:0 auto;font-size:16px;line-height:1.6;color:#22292f"><img src="https://images.parewa-mock.example/fake-logo" alt="" width="540" height="90" style="width:100%;height:auto"><h1 style="font-size:23px">Confirm your password</h1><p>Dear user, we noticed a problem with your mailbox. If you do not confirm your password within 2 hours, all messages will be deleted.</p><p><a href="https://parewa-verify.example/login?u=maya" style="display:inline-block;padding:12px 20px;background:#b3261e;color:#fff;border-radius:6px;text-decoration:none">https://mail.tamang.example/confirm</a></p><p>Mail Support Team</p></div>',
      checks: { spf: 'pass', dkim: 'none', dmarc: 'fail' },
      warning: { kind: 'phishing', reasons: ['The link text shows mail.tamang.example, but it opens parewa-verify.example.', 'The sender’s domain failed its DMARC check.', 'It asks for your password. Your mail admin will never ask for it by email.'] },
      attachments: [file('account-statement.pdf.exe', 'application/x-msdownload', 412_000)],
    },
    {
      id: 'aama', from: aama, ago: 9 * HOUR, box: 'inbox', starred: true,
      subject: 'शनिबार खाजा',
      textBody: 'मैयाँ,\n\nशनिबार एक बजे घर आउनू। अचार नबिर्सिनू है।\n\nबाटोमा चिसो होला, न्यानो लुगा लगाउनू।\n\nआमा',
    },
    {
      id: 'school', from: school, ago: 26 * HOUR, box: 'inbox', unread: true,
      subject: 'Term dates and the winter concert',
      textBody: 'Dear families,\n\nThe new term starts on Monday 11 January. The winter concert has moved to the main hall, doors open at 17:30.\n\nPlease return the consent form by Friday.\n\nWarm regards,\nBanyan Tree School office',
      attachments: [file('consent-form.pdf', 'application/pdf', 122_000), file('term-calendar.ics', 'text/calendar', 4_100)],
    },
    {
      id: 'trek', from: trek, ago: 31 * HOUR, box: 'inbox',
      subject: 'Your booking: Mardi ridge, 4 days in March',
      htmlBody: newsletter({ tint: '#355e3b', brand: 'Ridgeline Treks', title: 'You’re booked for the Mardi ridge', intro: 'Two people, four days, starting 14 March. Your guide is Sunita and she will call you a week before.', image: 'ridge', items: [['What to pack', 'Layers, a head torch and one more pair of socks than you think.'], ['Getting there', 'The jeep leaves from the lakeside office at 07:00.']] }),
    },
    {
      id: 'priya-1', threadId: 'priya', from: priya, ago: 3 * DAY + 3 * HOUR, box: 'inbox',
      subject: 'Seed library: could you host the February swap?',
      textBody: 'Hello Maya,\n\nWe are looking for a place for the February seed swap, about twenty people for two hours. Would your courtyard work again?\n\nWe bring tables and take everything away with us.\n\nPriya',
    },
    {
      id: 'priya-2', threadId: 'priya', from: maya, ago: 3 * DAY, box: 'sent', to: [priya],
      subject: 'Re: Seed library: could you host the February swap?',
      textBody: 'Yes, happy to. The second Sunday is best for us.\n\nMaya',
    },
    {
      id: 'sam', from: sam, ago: 4 * DAY, box: 'inbox',
      subject: 'The bicycle is fixed',
      textBody: 'It was the bottom bracket after all. I replaced it and trued the back wheel while I had it on the stand.\n\nCome by whenever, the kettle is on most afternoons.\n\nSam',
      attachments: [file('back-wheel.jpg', 'image/jpeg', 1_902_000)],
    },
    { id: 'clinic', from: clinic, ago: 5 * DAY, box: 'inbox', subject: 'Reminder: check-up on 8 January at 10:20', textBody: 'Dear Maya,\n\nThis is a reminder of your check-up on Friday 8 January at 10:20.\n\nTo change the time, call the front desk at least a day before.\n\nLakeside Dental' },
    { id: 'power', from: power, ago: 6 * DAY, box: 'inbox', subject: 'December electricity bill', textBody: 'Your bill for December is ready. It is due on 15 January.\n\nThe bill is attached.', attachments: [file('bill-december.pdf', 'application/pdf', 96_400)] },
    { id: 'library', from: library, ago: 7 * DAY, box: 'inbox', subject: 'Two books are ready to collect', textBody: 'The books you reserved are at the front desk until 9 January:\n\n- A Field Guide to Himalayan Birds\n- The Tea Garden Year' },
    { id: 'asha-photos', from: asha, ago: 9 * DAY, box: 'inbox', subject: 'Roof repair, three quotes', textBody: 'I got three quotes for the roof. The middle one can start before the rain and includes the gutters.\n\nHave a look and tell me what you think.\n\nAsha', attachments: [file('roof-quotes.xlsx', 'application/vnd.ms-excel', 48_000)] },
    { id: 'jonas-old', from: jonas, ago: 12 * DAY, box: 'inbox', subject: 'Paper samples in the post', textBody: 'I posted five paper samples today. The rough one takes ink best, but look at how the green sits on the cotton.\n\nJonas' },

    { id: 'n-slow-1', from: slowWeb, ago: 8 * HOUR, box: 'newsletters', unread: true, subscriptionId: 'slowweb', subject: 'Letter 48: a website you can finish', htmlBody: newsletter({ tint: '#7a3e2b', brand: 'The Slow Web', title: 'A website you can finish', intro: 'This week: pages with an end, a phone book kept by hand, and why the best map of a village was drawn by its postman.', image: 'letter', items: [['Pages with an end', 'Three sites that stop when they have said what they came to say.'], ['The postman’s map', 'Forty years of footpaths, on one sheet of paper.']] }) },
    { id: 'n-map-1', from: mapRoom, ago: 28 * HOUR, box: 'newsletters', unread: true, subscriptionId: 'maproom', subject: 'Contour lines, explained with a potato', htmlBody: newsletter({ tint: '#1f5c7a', brand: 'Map Room', title: 'Contour lines, explained with a potato', intro: 'Slice a potato, trace each slice, and you have a hill on paper.', image: 'contour', items: [['Try it at home', 'You need a potato, a knife and a pencil.'], ['From the archive', 'A 1920s survey sheet, still accurate to a few metres.']] }) },
    { id: 'n-deal-1', from: dealDrum, ago: 30 * HOUR, box: 'newsletters', unread: true, subscriptionId: 'dealdrum', subject: 'LAST CHANCE: 60% off ends tonight', htmlBody: newsletter({ tint: '#a3261e', brand: 'Deal Drum', title: 'Ends tonight. Again.', intro: 'Everything you looked at once is now 60% off.', image: 'sale', items: [['Picked for you', 'A garden hose, because you once bought a bucket.']] }) },
    { id: 'n-deal-2', from: dealDrum, ago: 2 * DAY + 6 * HOUR, box: 'newsletters', unread: true, subscriptionId: 'dealdrum', subject: 'You left something behind', htmlBody: newsletter({ tint: '#a3261e', brand: 'Deal Drum', title: 'You left something behind', intro: 'Your basket misses you. It has one bucket in it.', items: [['Finish your order', 'Free delivery until midnight.']] }) },
    { id: 'n-kettle-1', from: kettle, ago: 3 * DAY + 4 * HOUR, box: 'newsletters', subscriptionId: 'kettle', subject: 'Second flush is late this year', htmlBody: newsletter({ tint: '#5b5a1f', brand: 'Kettle Notes', title: 'Second flush is late this year', intro: 'A dry spring pushed the harvest back three weeks. Here is what that does to the cup.', items: [['Tasting notes', 'Less muscatel, more stone fruit.'], ['Brew it cooler', 'Try 85 degrees and a longer steep.']] }) },
    { id: 'n-fern-1', from: fernPost, ago: 5 * DAY + 2 * HOUR, box: 'newsletters', subscriptionId: 'fernpot', subject: 'What to prune in January', htmlBody: newsletter({ tint: '#2f6b45', brand: 'Fern & Pot', title: 'What to prune in January', intro: 'Roses, apple trees, and nothing else. Put the secateurs down.', image: 'fern', items: [['Roses', 'Cut above an outward-facing bud.']] }) },
    { id: 'n-slow-2', from: slowWeb, ago: 8 * DAY, box: 'newsletters', subscriptionId: 'slowweb', subject: 'Letter 47: the last guestbook', htmlBody: newsletter({ tint: '#7a3e2b', brand: 'The Slow Web', title: 'The last guestbook', intro: 'People still sign it. We asked them why.', items: [['Signed, 2026', 'Eleven entries from this autumn.']] }) },

    { id: 'j-prize', from: person('Prize Office', 'winner@lucky-draw.example'), ago: 11 * HOUR, box: 'junk', unread: true, subject: 'You have won a lorry', textBody: 'Congratulations!!!\n\nYour email address was chosen from 4 million others. To receive your lorry, reply with your full name and bank details.', checks: { spf: 'fail', dkim: 'none', dmarc: 'fail' }, warning: { kind: 'spam', reasons: ['The sender failed all sender checks.', 'Similar messages were marked as junk.'] } },
    { id: 'j-seo', from: person('Growth Team', 'hi@rank-boost.example'), ago: 2 * DAY, box: 'junk', unread: true, subject: 'Quick question about your website', textBody: 'I looked at your website and found 43 errors. When can we have a call?', warning: { kind: 'spam', reasons: ['Similar messages were marked as junk.'] } },
    { id: 'j-pills', from: person('Health Offers', 'sale@pharm-offers.example'), ago: 4 * DAY, box: 'junk', subject: 'Doctors do not want you to read this', textBody: 'One simple leaf. Order now.', checks: { spf: 'fail', dkim: 'fail', dmarc: 'fail' }, warning: { kind: 'spam', reasons: ['The sender failed all sender checks.'] } },

    { id: 's-sam', from: maya, ago: 5 * DAY, box: 'sent', to: [sam], subject: 'Bicycle, making a noise again', textBody: 'It clicks on every turn of the pedal. Can I bring it over this week?\n\nMaya' },
    { id: 's-clinic', from: maya, ago: 20 * DAY, box: 'sent', to: [clinic], subject: 'New address', textBody: 'Please use this address from now on. The old one closes at the end of the year.\n\nMaya Tamang' },

    { id: 'd-landlord', from: maya, ago: 7 * HOUR, box: 'drafts', to: [person('Hari Shrestha', 'hari@shrestha-homes.example')], subject: 'The kitchen window', textBody: 'Dear Hari,\n\nThe kitchen window no longer closes. Could you send someone before' },
    { id: 'd-empty', from: maya, ago: 3 * DAY, box: 'drafts', to: [], subject: '', textBody: 'Ideas for Aama’s birthday: the blue shawl, a radio, a day by the lake' },

    { id: 'tr-1', from: person('Parcel Point', 'noreply@parcelpoint.example'), ago: 3 * DAY, box: 'trash', subject: 'Your parcel was delivered', textBody: 'Your parcel was left with a neighbour.' },
    { id: 'tr-2', from: library, ago: 15 * DAY, box: 'trash', subject: 'Opening hours over the holidays', textBody: 'The library is closed on 1 January.' },

    { id: 'a-welcome', from: person('Tamang family admin', 'admin@tamang.example'), ago: 40 * DAY, box: 'archive', subject: 'Welcome to your new mailbox', textBody: 'Hi Maya,\n\nYour mailbox is ready. It lives on the family server, which I look after.\n\nTwo things to know: as the admin I am able to read mail stored on the server, and outgoing mail passes through a relay service. If you want your new mail stored encrypted, see Settings, Encryption, and read the limits first.\n\nBikash' },
    { id: 'a-insurance', from: person('Alder Insurance', 'service@alderinsurance.example'), ago: 60 * DAY, box: 'archive', subject: 'Your home policy for next year', textBody: 'Your policy renews on 1 February. There is nothing you need to do.', attachments: [file('policy.pdf', 'application/pdf', 310_000)] },

    { id: 'f-roof', from: person('Kiran Rai', 'kiran@rai-roofing.example'), ago: 10 * DAY, box: 'house', subject: 'Quote for the roof', textBody: 'Good morning,\n\nThe quote is attached. We can start in the second week of February.\n\nKiran Rai', attachments: [file('quote-rai.pdf', 'application/pdf', 74_000)] },
    { id: 'f-flight', from: person('Blue Kite Air', 'tickets@bluekite.example'), ago: 18 * DAY, box: 'pokhara', subject: 'E-ticket: Kathmandu to Pokhara, 13 March', textBody: 'Two passengers, one bag each. Check in opens two hours before departure.', attachments: [file('e-ticket.pdf', 'application/pdf', 58_000)] },
  ];

  return {
    account: {
      id: 'family', name: 'Family', email: maya.email,
      domains: [
        { name: 'tamang.example', status: 'working', note: null },
        { name: 'maya-tamang.example', status: 'attention', note: 'The DKIM record is missing. Mail from this domain may land in junk. Your admin can fix it.' },
      ],
      identities: [
        { id: 'i-main', name: 'Maya Tamang', email: maya.email, signature: 'Maya' },
        { id: 'i-own', name: 'Maya Tamang', email: 'hello@maya-tamang.example', signature: 'Maya Tamang\nmaya-tamang.example' },
      ],
    },
    mailboxes: [
      ...systemMailboxes,
      { id: 'house', name: 'House', parentId: null, role: null, sortOrder: 20 },
      { id: 'travel', name: 'Travel', parentId: null, role: null, sortOrder: 21 },
      { id: 'pokhara', name: 'Pokhara in March', parentId: 'travel', role: null, sortOrder: 22 },
    ],
    emails: build(now, maya, seeds),
    subscriptions: [
      { id: 'slowweb', sender: slowWeb, description: 'A weekly letter about small websites', oneClick: true, issuesPerMonth: 4, state: 'active' },
      { id: 'maproom', sender: mapRoom, description: 'Maps and how they are made', oneClick: true, issuesPerMonth: 4, state: 'active' },
      { id: 'dealdrum', sender: dealDrum, description: 'Shop offers', oneClick: true, issuesPerMonth: 26, state: 'active' },
      { id: 'kettle', sender: kettle, description: 'Tea harvests and tasting', oneClick: false, issuesPerMonth: 2, state: 'active' },
      { id: 'fernpot', sender: fernPost, description: 'Garden jobs for each month', oneClick: true, issuesPerMonth: 1, state: 'active' },
      { id: 'gadget', sender: person('Gadget Gazette', 'news@gadgetgazette.example'), description: 'Product news', oneClick: true, issuesPerMonth: 30, state: 'blocked' },
    ],
    aliases: [
      { id: 'al-1', email: 'quiet-maple-47@tamang.example', label: 'Parcel Point', enabled: true, createdAt: new Date(now - 70 * DAY).toISOString(), lastMessageAt: new Date(now - 3 * DAY).toISOString(), received: 14 },
      { id: 'al-2', email: 'early-plum-12@tamang.example', label: 'Deal Drum', enabled: true, createdAt: new Date(now - 200 * DAY).toISOString(), lastMessageAt: new Date(now - 30 * HOUR).toISOString(), received: 213 },
      { id: 'al-3', email: 'north-gate-80@tamang.example', label: 'Festival tickets 2025', enabled: false, createdAt: new Date(now - 420 * DAY).toISOString(), lastMessageAt: null, received: 0 },
    ],
  };
}

function tea(now: number): AccountData {
  const hotel = person('Hotel Lakshmi', 'orders@hotellakshmi.example');
  const seeds: Seed[] = [
    { id: 'w-order', from: hotel, ago: 90 * MINUTE, box: 'inbox', unread: true, subject: 'Order for January: 12 kg', textBody: 'Namaste Maya,\n\nWe would like 12 kg of the black tea for January, in 1 kg bags, delivered before the 10th.\n\nPlease send the invoice to this address.\n\nHotel Lakshmi' },
    { id: 'w-jonas', from: jonas, ago: 2 * DAY, box: 'inbox', subject: 'Invoice 0117, label design', textBody: 'Hi Maya,\n\nHere is the invoice for the first round.\n\nJonas', attachments: [file('invoice-0117.pdf', 'application/pdf', 44_000)] },
    { id: 'w-garden', from: person('Ilam Growers', 'office@ilamgrowers.example'), ago: 4 * DAY, box: 'inbox', starred: true, subject: 'Samples from the upper garden', textBody: 'The samples left this morning. Lot 3 is the one to try first.' },
    { id: 'w-sent', from: mayaTea, ago: 3 * DAY, box: 'sent', to: [hotel], subject: 'Prices for next year', textBody: 'Dear team,\n\nPrices stay the same until April.\n\nMaya Tamang\nHimal Leaf' },
  ];
  return {
    account: {
      id: 'tea', name: 'Himal Leaf', email: mayaTea.email,
      domains: [{ name: 'himalleaf.example', status: 'working', note: null }],
      identities: [{ id: 'i-tea', name: 'Maya Tamang', email: mayaTea.email, signature: 'Maya Tamang\nHimal Leaf' }],
    },
    mailboxes: [...systemMailboxes, { id: 'orders', name: 'Orders', parentId: null, role: null, sortOrder: 20 }],
    emails: build(now, mayaTea, seeds),
    subscriptions: [],
    aliases: [],
  };
}

const systemMailboxes: MockMailbox[] = [
  { id: 'inbox', name: 'Inbox', parentId: null, role: 'inbox', sortOrder: 1 },
  { id: 'sent', name: 'Sent', parentId: null, role: 'sent', sortOrder: 2 },
  { id: 'drafts', name: 'Drafts', parentId: null, role: 'drafts', sortOrder: 3 },
  { id: 'archive', name: 'Archive', parentId: null, role: 'archive', sortOrder: 4 },
  { id: 'junk', name: 'Junk', parentId: null, role: 'junk', sortOrder: 5 },
  { id: 'trash', name: 'Trash', parentId: null, role: 'trash', sortOrder: 6 },
  { id: 'newsletters', name: 'Newsletters', parentId: null, role: null, sortOrder: 7 },
];

export function createAccounts(now: number): AccountData[] {
  return [personal(now), tea(now)];
}

/** Very long and unbroken text, to check that nothing overflows. */
export function longEmails(now: number): Email[] {
  const longName = person(
    'Dr. Maximiliana Anastasia Featherstonehaugh-Wolfeschlegelsteinhausen, Regional Committee for Mountain Footpaths',
    'maximiliana.anastasia.featherstonehaugh-wolfeschlegelsteinhausen@regional-committee-for-mountain-footpaths.example',
  );
  return build(now, maya, [
    {
      id: 'long-1', from: longName, ago: 4 * MINUTE, box: 'inbox', unread: true, starred: true, cc: Array.from({ length: 24 }, (_, i) => person(`Committee member ${i + 1}`, `member${i + 1}@regional-committee-for-mountain-footpaths.example`)),
      subject: 'Minutes of the extraordinary meeting about the proposed rerouting of the lower footpath between the old bridge and the school, including the objections received by post, by email and in person',
      textBody: `Please find the minutes below.\n\nhttps://regional-committee-for-mountain-footpaths.example/${'minutes-and-appendices/'.repeat(9)}\n\n${'The committee discussed the lower footpath at length and agreed to discuss it again. '.repeat(14)}`,
      attachments: [file(`minutes-${'final-'.repeat(14)}v2.pdf`, 'application/pdf', 1_240_000)],
    },
    { id: 'long-2', from: person('Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft', 'post@verein.example'), ago: 6 * MINUTE, box: 'inbox', unread: true, subject: `Unbroken-${'subject'.repeat(24)}`, textBody: 'One word can be long too.' },
  ]);
}

const firstNames = ['Anil', 'Beatrix', 'Chandra', 'Dorje', 'Elif', 'Farid', 'Grace', 'Hana', 'Isha', 'Kofi', 'Lena', 'Mingma', 'Nabin', 'Olga', 'Pema', 'Rosa'];
const lastNames = ['Gurung', 'Lindqvist', 'Mensah', 'Rana', 'Silva', 'Thapa', 'Ueda', 'Vargas', 'Yilmaz'];
const topics = ['Notes from Thursday', 'Photos from the walk', 'Can we move our call?', 'Draft for you to read', 'Spare tickets', 'The recipe you asked for', 'Meeting room for Tuesday', 'A small correction', 'Lost umbrella', 'Garden plan'];

export const LARGE_LIST_SIZE = 5000;

export function manyEmails(now: number): Email[] {
  return build(
    now,
    maya,
    Array.from({ length: LARGE_LIST_SIZE }, (_, i): Seed => {
      const first = firstNames[i % firstNames.length] ?? '';
      const last = lastNames[i % lastNames.length] ?? '';
      return {
        id: `m-${i}`, from: person(`${first} ${last}`, `${first}.${last}@people.example`.toLowerCase()), ago: 13 * DAY + i * 97 * MINUTE, box: 'inbox',
        unread: i % 11 === 0, starred: i % 37 === 0, subject: topics[(i * 7) % topics.length],
        textBody: `This is message ${i + 1} of a long list, here to check that scrolling stays smooth.`,
      };
    }),
  );
}

export function encryptedWelcome(now: number, owner: EmailAddress): Email {
  const [email] = build(now, owner, [
    { id: `enc-${now}`, from: person('Tamang family admin', 'admin@tamang.example'), ago: 0, box: 'inbox', unread: true, subject: 'First message after you turned encryption on', textBody: 'This sample message arrived after setup, so it is shown as stored encrypted. Lock the mailbox to see what a list looks like without the key: the sender, subject and date stay readable.' },
  ]);
  return { ...(email as Email), encrypted: true };
}
