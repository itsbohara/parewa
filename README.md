# Parewa Mail

Self-hosted email on your own domain, for a family or small team. *Parewa* means pigeon in Nepali.

**Status: early development.** The Compose stack and installer exist ([docs/install.md](docs/install.md)). They have not yet run under Docker, the DNS checker and backups are not built, and it is not ready for real mail.

## What it is

Several users and several domains, one admin, on a VPS you control. Parewa Mail packages [Stalwart](https://stalw.art) Community with Caddy and a webmail, sends outbound mail through an SMTP relay (AWS SES first), and adds setup, DNS checks and tested backups.

**Privacy:** standard by default. The admin of a server can read the mail on it. Opt-in encrypted mailboxes are planned for v0.3; they do not exist yet.

## Documents

- [Product](product.md): who it is for and what it promises
- [Installing](docs/install.md): the installer, relay settings and secrets
- [The stack](docs/stack.md): layout, versions and what has been checked
- [Requirements](docs/prd.md): v0.1 requirements, acceptance tests and open decisions
- [Architecture](docs/architecture.md): components, constraints and verified findings
- [Roadmap](docs/roadmap.md): releases

## Name

"Parewa Mail" is provisional for the public launch. Earlier research found that parewa.ai advertises an AI messaging platform and parewamail.com is registered (ownership unconfirmed; neither rechecked for these documents). This is not a legal clearance. No new domain will be bought for now.

## License

GNU Affero General Public License, version 3 **or later** (`AGPL-3.0-or-later`). Confirmed by the owner. The full text is in [LICENSE](LICENSE).
