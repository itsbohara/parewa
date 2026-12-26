# Roadmap

No dates. Each release ships when its exit condition is met.

## v0.1: deploy kit
Setup, DNS checks, backup and restore are one Go program, [`parewa`](binary.md).

1. Compose: Stalwart, Caddy, SnappyMail
2. Re-runnable installer
3. Relay (SES, generic SMTP) with certificate checking enforced
4. DNS checker, including SES custom MAIL FROM and DKIM
5. Encrypted scheduled backups and a tested restore
6. Tests: encryption at rest, relayed DKIM/DMARC, bad relay certificate
7. QA on ARM64 and x86-64, quick start

**Exit:** a fresh VPS plus a domain can follow the guide, exchange mail with Gmail and restore from backup.

## v0.2: admin app
Domains, mailboxes, disposable aliases, bounces and suppression. Its API is written in Go ([languages](architecture.md#languages)).

**Gate:** after using v0.1, decide whether it is needed, given Stalwart's own admin and account pages.

## v0.3: own JMAP webmail
- Newsletters view
- One-click Unsubscribe & Block
- Opt-in encrypted mailboxes with browser-side keys and a recovery key

## Later
- REST sending API
- End-to-end encryption between users
- PGP
- Possibly paid hosting. Stalwart Community has no tenant isolation, so this needs a separate decision.
