# Parewa webmail prototype

A clickable prototype of the webmail planned for [v0.3](../docs/roadmap.md#v03-own-jmap-webmail). It has no backend: all mail is sample data in memory, nothing is sent, and the encryption is a mock-up with no cryptography. Reloading the page resets the mail.

## Run it

Needs Node.js 22.12 or newer.

```sh
cd webmail
npm ci
npm run dev        # http://localhost:5173
```

Any email address and password work. Don't use a real password.

| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript, no output files |
| `npm run lint` | ESLint, including React hooks and accessibility rules |
| `npm test` | Vitest: the mock mail layer and the main flows |
| `npm run build` | Typecheck, then a static site in `dist/` that can be served from any path |

These checks are not part of the repository's CI yet.

## See every state

The small **Mock** button in the corner, or `Ctrl+Shift+.`, opens the mock states. It turns conditions on and off (they can be combined) and jumps to screens that are hard to find. It is a development tool: it shows with `npm run dev`, in a build made with `VITE_MOCK_STATES=1`, and whenever the address has `?state=`. The address keeps the choice, so a state can be linked to:

| Address | Shows |
|---|---|
| `?state=loading`, `empty`, `error`, `large` | Mail lists: loading, empty, failed, 5,000 messages |
| `?state=offline` | Reads what was loaded, refuses changes |
| `?state=sendFails` | The relay refuses the message after the undo time |
| `?state=wrongPassword` | Sign-in and unlocking are refused |
| `?state=locked`, `unlocked` | Encrypted mailbox (mock) |
| `?state=attachmentErrors` | Uploads and downloads stop halfway |
| `?state=quotaNearlyFull` | 9.6 of 10 GB used |
| `?state=longContent` | Very long names, subjects, addresses and a folder |

Combine with commas: `?state=locked,offline#/mail/inbox`. Suspected phishing is in the Inbox, suspected spam in Junk.

Use `?state=normal` to open the signed-in app with nothing turned on.

Press `/` or `Ctrl+K` to search or run a command, and `?` for keyboard shortcuts. They can be turned off in Settings.

## How it is built

React, TypeScript and Vite, with plain CSS and hash routes. Runtime additions are icons (`lucide-react`, ISC) and two bundled fonts (Hanken Grotesk, and Anek Devanagari for Nepali; both OFL). The look follows the old Skiff Mail, studied from public screenshots and the MIT-licensed `@skiff-org/skiff-ui` package; no Skiff code, icons, fonts or other assets are used. The pigeon mark was drawn for this project.

```
src/mail/types.ts     mail types, named after JMAP
src/mail/client.ts    MailClient: everything the screens may ask for
src/mail/index.ts     the one place that picks an implementation
src/mail/mock/        sample data, the mock client and its conditions
src/state/            routes, preferences, session, composer, data loading
src/components/       shared parts
src/screens/          one file per screen
src/styles/           tokens.css, then shared parts (base.css) and screens (app.css)
```

### Look

Every colour, size, radius and shadow is a token in `src/styles/tokens.css`, with the light and dark value side by side. To keep it quiet:

- Greys only, plus one accent for unread mail, links and focus. Red is for warnings and errors.
- Show rank with weight and text colour. Separate with a hairline, not a card.
- 6px corners on controls, 10px on floating panels. Only floating panels have a shadow.
- One icon set at 16px. No icon that only decorates.
- Short labels. Explain only what the reader could get wrong.

### Pane widths

Drag the line beside the sidebar or the message list. With the keyboard, Tab to it and use the arrow keys (Shift for bigger steps), Home and End; double-click or Enter goes back to the default. Widths are saved with the other preferences. The limits are in `src/state/panes.ts`, the defaults in `tokens.css`.

### Replacing the mock with JMAP

Write a class that implements `MailClient` and return it from `src/mail/index.ts`. Then delete `src/mail/mock/`, `mockControls`, `StateSwitcher` and the `?state=` lines in `main.tsx`.

| `MailClient` | JMAP |
|---|---|
| `getAccounts`, `getMailboxes` | Session object, `Identity/get`, `Mailbox/get` |
| `queryThreads`, `getThread` | `Email/query` with `collapseThreads`, `Thread/get`, `Email/get` |
| `moveThreads`, `setKeyword`, `restore`, `destroyThreads` | `Email/set` |
| `saveDraft`, `submitDraft`, `cancelSubmission` | `Email/set`, `EmailSubmission/set` with a delayed send and `undoStatus` |
| `uploadBlob`, `downloadBlob` | Upload and download URLs of the session |
| `getQuota` | `Quota/get` |
| `subscribe` | EventSource or WebSocket push |
| Aliases, blocking, unsubscribing, encryption | No standard method. Needs Stalwart's own API, Sieve rules or a small server part |

### Open before v0.3

None of this has been checked against a real Stalwart server.

- **HTML mail** is shown in a sandboxed frame that runs no scripts and allows no network. It still needs a tested sanitizer, and a decision on proxying remote images.
- **Undo send** relies on the server holding the message. Check that Stalwart supports delayed sending and cancelling.
- **One-click unsubscribe** (RFC 8058) is a request from the server side; a browser can't send it across sites.
- **Phishing and spam reasons** are written by hand here. Decide what the server can supply.
- **Encryption texts** follow the limits in [architecture.md](../docs/architecture.md#encryption-at-rest-verified). Recheck them against the final design.
- **Writing** is plain text only. Decide whether formatting is needed.
