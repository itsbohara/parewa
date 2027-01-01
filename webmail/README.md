# Parewa webmail

The webmail planned for [v0.3](../docs/roadmap.md#v03-own-jmap-webmail). It runs in one of two ways, chosen when it is started or built:

- **`jmap`**: reads, organises, writes and sends mail on a real Stalwart server (step 2).
- **`mock`**: the clickable prototype with sample mail in memory, for design work and tests. Nothing is sent and the encryption is a mock-up with no cryptography.

A `jmap` build contains no sample data and never falls back to it. There is no default inside Vite: a run without `--mode jmap` or `--mode mock` stops with an error.

## Run it

Needs Node.js 22.12 or newer. `npm ci` first.

| Command | What it does |
|---|---|
| `npm run dev` | Mock, on http://localhost:5173. Any email address and password work; don't use a real one |
| `npm run dev:jmap` | Real server, on http://localhost:5173 |
| `npm run stalwart` | A throwaway local Stalwart with test accounts and mail, for `dev:jmap` |
| `npm run build` | Typecheck, then the real-server site in `dist/` |
| `npm run build:mock` | The same for the mock; can be served from any path |
| `npm run typecheck`, `npm run lint` | TypeScript; ESLint with React hooks and accessibility rules |
| `npm test` | Vitest: both mail layers and the main flows, no server needed |
| `npm run test:stalwart` | The JMAP client against a real Stalwart: reading, changing, and sending between two accounts on it |

CI runs all of these checks in [webmail.yml](../.github/workflows/webmail.yml).

## Against a local Stalwart

You need the native Stalwart **1.3.2** and stalwart-cli **2.0.2**, on Linux. [`ci/tools.sh`](../ci/tools.sh) downloads them, checksum-pinned (it needs `xz`), and prints where they are:

```sh
eval "$(../ci/tools.sh /tmp/parewa-tools | grep '^STALWART' | sed 's/^/export /')"
npm run stalwart          # prints two test accounts; Ctrl+C removes the server
npm run dev:jmap          # in a second terminal
```

Open http://localhost:5173, press **Sign in**, and enter a printed account on Stalwart's page. The test server needs ports 8080 and (for the tests) 18080 free. Its passwords are made up at each start. On first start it downloads Stalwart's sign-in page from GitHub.

To use another address for the app, set `APP_URL` for `npm run stalwart` (it registers that address for sign-in) and start `dev:jmap` on it. `STALWART_PROXY` points `dev:jmap` at a Stalwart other than `http://127.0.0.1:8080`.

## What works against a real server

- **Reading:** sign in and out, accounts, mailboxes and folders with counts, conversation lists, search (including `from:`, `to:`, `subject:`, `in:`, `is:unread`, `is:starred`, `has:attachment`), quota, attachment download, new mail by itself.
- **Organising:** mark read and unread (opening marks read), star, archive, move, junk, trash, restore, delete for good and empty Trash (both ask first), bulk actions, new folders, undo.
- **Writing:** compose, reply, reply all, forward, attachments, identities and signatures, drafts that save by themselves, address suggestions from the last 200 messages.
- **Sending:** the server holds each message for the undo time (delayed send); Undo cancels it there.

Not offered, so hidden or said to be unavailable: aliases, newsletter senders, blocking, encryption, HTML rendering, remote images, renaming or deleting folders, emptying any folder but Trash.

### How changes behave

- Every change reads the messages first and writes with `ifInState`. If something changed in between, it reads again. A message moved or deleted elsewhere is left alone and reported; so is each message the server refuses. Undo puts back only what is still as the action left it.
- **Delete for good** and **Empty trash** delete exactly the messages counted when the dialog opened, and of those only the ones still in Trash. Mail that reaches Trash afterwards stays. Empty trash means all of Trash, and says so when the Unread filter is on. Changing the filter clears the selection.
- **Read and star** leave a conversation's messages in Trash and Junk alone, unless you are looking at Trash or Junk. The opened conversation still shows every message of the thread.
- **Drafts** keep one copy: each carries a private keyword (`parewa-d-…`), so a save whose answer was lost is replaced, not duplicated. A version saved by another session is kept, and yours is saved beside it. Pressing Send on a draft that was changed, deleted or sent elsewhere sends nothing: your text stays, the screen says why, and it goes only if you press Send again. Closing the window saves first, and if that fails the window stays until you discard. Typing in the last second before closing the tab is not saved; the browser asks first. Drafts with HTML formatting or over 5 MB, made by other programs, can't be edited here.
- **"Message sent"** appears only when every recipient's server has taken the message (`delivered: "yes"`). That is acceptance, not proof that someone received it. If Stalwart finishes without that answer, the screen says delivery isn't confirmed. A refused recipient is named; if all are refused the message goes back to Drafts. If it is still queued a minute later, the screen says that. If the connection drops during a send or an undo, the screen says the result is unknown.
- **One send per draft.** Stalwart 1.3.2 accepts a second submission of the same message, and **does not enforce `ifInState` between two submissions that arrive together** (two sessions both got one in 36 of 40 tries). It does destroy a message for one request only. So the client copies the draft, destroys the version being sent, and submits the copy only if its request was the one that destroyed it. This holds between sessions of this webmail; another mail program sending the same draft its own way is not covered.
- **Sent** gets the message when the server accepts it, in the same request; cancelling takes it out again. So during the undo time it is already listed in Sent. If that move didn't happen, the client makes it when it next meets the draft, and does not send it again.
- If the page is closed during the undo time the message still leaves. Reopening shows "Sending" with Undo while the server holds it, and reports a refusal of the last day once. A reply or forward sent that way may not be marked as answered.

### What protects other people

- The client sends only the methods and argument shapes in [`guard.ts`](src/mail/jmap/guard.ts): no `SieveScript`, vacation reply, import, folder deletion or identity change beyond the signature.
- **Bcc** recipients are in the envelope and in your own copy. Stalwart removes the `Bcc` header from what it delivers (tested). Answering mail that reached you by Bcc uses the address in the `Delivered-To` header the server adds.
- **Reply-To** is where Reply and Reply all go. When it differs from the sender, the reader and the recipient field show the address.
- Names, subjects and file names lose line breaks and control characters before they reach the server. Envelope addresses are checked strictly.
- Quoted and forwarded text is plain text.

### Reading

- **Plain text only.** For HTML-only mail the text is taken out of the HTML and a note says so, also when some may be missing or none could be taken. Nothing remote is loaded.
- **Web addresses in a message are shown as text,** not links. One written with non-Latin or hidden characters is shown the way a browser would read it (`xn--…`, `%…`).
- **Attachments** are saved, never opened. Programs, and files a browser would run script from (`.html`, `.svg` and similar), ask first.
- **Changes** are found by polling every 30 seconds while the tab is visible, and on focus. Push over EventSource would need a streamed `fetch`, because `EventSource` can't send a token.
- **Folders** deeper than two levels are shown directly under their top folder.
- A folder full of thousands of messages loads in pages; dragging the scrollbar to the far end fetches everything above it.

## Sign-in and what is stored

OAuth 2.0 authorization code flow with PKCE (S256). "Sign in" goes to Stalwart's own page; the password (and a second factor, if set) is typed there and **this app never sees it**. The alternative, sending the password with each request (Basic auth), would mean keeping it in the page. Stalwart's [OAuth docs](https://stalw.art/docs/auth/oauth/clients/) allow only loopback and app-scheme redirects for clients that register themselves, so a web app needs a client [registered by the admin](#serving-it-behind-caddy).

| Kept | Where | For how long |
|---|---|---|
| Access token | Memory | Until the page is closed or reloaded; Stalwart expires it after 1 hour |
| Refresh token | `sessionStorage` | Until sign-out or the tab closes (a browser that restores tabs may restore it). Stalwart drops it after 30 days unused, and replaces it at each use |
| PKCE verifier and state | `sessionStorage` | One redirect |
| A random id for the tab | `sessionStorage` | The tab |
| Which account is open; signed in or not | `sessionStorage` | The tab |
| Theme, density, pane widths, shortcuts | `localStorage` | Until cleared |

Mail is kept in memory only. Sign-out revokes the grant on the server; if the server can't be reached, the browser still forgets the tokens.

Limits worth knowing:

- **The token could do more than this app does.** The app asks for one scope, `urn:ietf:params:oauth:scope:mail` (the consent page says "Read, send and manage your email"). It covers everything above, including identities and submission, and Stalwart has no narrower one. The limit to what is listed above is this client's `guard.ts`, not the server.
- A script injected into the page could read the refresh token and send it away. Builds carry a Content Security Policy that allows only their own origin for scripts and requests, but **CSP does not stop a script from leaving the page** for another address with the token in it. The real protection is that server text is never inserted as HTML.
- A duplicated tab copies the refresh token, and two tabs using it would end the session in both. The copy notices (with [Web Locks](https://developer.mozilla.org/docs/Web/API/Web_Locks_API)), drops its copy and asks to sign in.
- A reload while a token is being renewed keeps the session: Stalwart 1.3.2 accepts the previous refresh token again for a short while (it did after 45 seconds, and did not after 75).

## Serving it behind Caddy

Not part of the v0.1 stack, which is unchanged. The app and the requests it makes share one origin, so Stalwart needs no CORS. Sign-in happens on `MAIL_HOSTNAME`; only four paths are passed through on the webmail name.

Give it **a hostname of its own**, here `new.example.com`, with a DNS record pointing at the server. Don't use `{$WEBMAIL_HOSTNAME}`: that name already belongs to SnappyMail in [`config/caddy/Caddyfile`](../config/caddy/Caddyfile), which you still need for sending. A second block for the same name makes Caddy refuse the whole file (`ambiguous site definition`), and the next restart would take the mail site down with it.

1. Build with `npm ci && npm run build` in `webmail/`.
2. Add this line under the `caddy` service's `volumes:` in `compose.yaml`. It has to be that file: `parewa` commands read no override file, so a mount kept elsewhere is lost when they recreate Caddy.

   ```yaml
         - ./webmail/dist:/srv/webmail:ro
   ```

3. Append this to `config/caddy/Caddyfile`, with your own hostname on the first line:

   ```caddyfile
   new.example.com {
   	header {
   		Content-Security-Policy "frame-ancestors 'none'"
   		Referrer-Policy no-referrer
   		X-Content-Type-Options nosniff
   		Strict-Transport-Security "max-age=31536000"
   	}
   	@stalwart path /jmap/* /auth/token /auth/revoke /.well-known/oauth-authorization-server
   	handle @stalwart {
   		reverse_proxy https://stalwart:443 {
   			transport http {
   				tls_server_name {$MAIL_HOSTNAME}
   			}
   		}
   	}
   	handle {
   		root * /srv/webmail
   		file_server
   	}
   }
   ```

4. Check the file **before** anything restarts, from the Parewa Mail folder. Only go on if it ends with `Valid configuration`:

   ```sh
   docker compose exec -T caddy caddy validate --adapter caddyfile --config - < config/caddy/Caddyfile
   ```

5. Apply it: `docker compose up -d --force-recreate caddy`.

Then register the webmail once, as the administrator (the redirect address must match exactly, with the trailing slash):

```sh
stalwart-cli create OAuthClient --field clientId=parewa-webmail \
  --field description='Parewa Mail webmail' \
  --field 'redirectUris={"https://new.example.com/":true}' \
  --field 'scopes={"mail":true}'
```

Another client id can be built in with `VITE_OAUTH_CLIENT_ID`. Stalwart's public URL must be `https://MAIL_HOSTNAME`, as in `compose.yaml`.

## See every state (mock)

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
src/mail/jmap/        OAuth sign-in, the JMAP client and its allowlist, parsing of server data
src/mail/mock/        sample data, the mock client and its conditions
src/backend/          what differs on screen between the two; vite.config.ts picks one
src/state/            routes, preferences, session, composer, data loading
src/components/       shared parts
src/screens/          one file per screen
src/styles/           tokens.css, then shared parts (base.css) and screens (app.css)
test-server/          local Stalwart with seeded mail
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

### Connecting the rest

| `MailClient` | JMAP | On Stalwart 1.3.2 |
|---|---|---|
| Aliases | `x:MaskedEmail/get`, `/set` (`urn:stalwart:jmap`) | See below |
| Blocking | `x:BlockedSender/get`, `/set` (`urn:stalwart:jmap`), or `SieveScript/set` | See below |
| Unsubscribing | No method | A small server part, for RFC 8058 |

### Findings (Stalwart 1.3.2, tried on a local server, 2027-01-01)

- **Sending:** an unknown recipient is not refused when submitting; it shows later as `delivered: "no"` in `deliveryStatus`. Attachment blob ids of a draft stop working once the draft is replaced.
- **Delayed send works.** The session advertises `maxDelayedSend` of 30 days and `FUTURERELEASE`. A submission with `HOLDFOR` in the envelope is `pending`; setting `undoStatus` to `canceled` stopped it and it never arrived. After delivery the same request fails with `cannotUnsend`. Tried with local delivery, not through a relay.
- **Aliases (masked addresses):** `x:MaskedEmail/set` created one with a password sign-in. With a token of only the `mail` scope the server answered `forbidden`, so the webmail will need another scope (probably `urn:stalwart:oauth:scope:settings` or `full`; not tried).
- **Blocked senders:** `x:BlockedSender/get` answers with a `mail` token. The [docs](https://stalw.art/docs/ref/object/blocked-sender/) say such mail goes to Junk, not that it is refused. Creating one was not tried. `SieveScript/get` also answers with a `mail` token.

### Open before v0.3

- **HTML mail** needs a tested sanitizer, and a decision on proxying remote images. The mock shows it in a sandboxed frame.
- **One-click unsubscribe** (RFC 8058) is a request from the server side; a browser can't send it across sites.
- **Phishing and spam reasons** are written by hand in the mock. Decide what the server can supply. The real client shows no sender checks yet.
- **Encryption texts** follow the limits in [architecture.md](../docs/architecture.md#encryption-at-rest-verified). Recheck them against the final design.
- **Writing** is plain text only. Decide whether formatting is needed.
- **Not tried:** sending through an outgoing relay to another server (all tests deliver locally), a real server behind Caddy with TLS, two-factor sign-in, shared or group accounts, encrypted mail, a screen reader, a physical phone.
