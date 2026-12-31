# Parewa Mail

Self-hosted email on your own domain, for a family or small team. *Parewa* means pigeon in Nepali.

**Status: early development.** The Compose stack and the `parewa` program (install, DNS check, backup, restore) exist. CI builds, installs, backs up and restores under real Docker on x86-64 and ARM64 GitHub runners, with test stand-ins (not the DNS check or a relay) ([what that covers](docs/v0.1-testing.md#ci-and-the-test-stand-ins)). Nothing has run on a real VPS or against a real domain, bucket or relay, and it is not ready for real mail.

## What it is

Several users and several domains, one admin, on a VPS you control. Parewa Mail packages [Stalwart](https://stalw.art) Community with Caddy and a webmail, sends outbound mail through an SMTP relay (AWS SES first), and adds setup, DNS checks and tested backups through one command:

```sh
sudo ./build.sh          # builds ./parewa inside Docker; no Go needed on the server
sudo ./parewa install    # install, or apply changes to .env
sudo ./parewa dns        # print and check the DNS records
sudo ./parewa backup     # back up webmail data and .env, check the mail backup
sudo ./parewa restore --key-file /path/to/backup_key
```

`parewa` is written in Go, and so will be the later admin API ([architecture](docs/architecture.md#languages)).

**Privacy:** standard by default. The admin of a server can read the mail on it. Opt-in encrypted mailboxes are planned for v0.3; they do not exist yet.

## Documents

- [Product](product.md): who it is for and what it promises
- [Quick start](docs/quickstart.md): VPS, SES, DNS, install, backup and restore
- [What still needs testing](docs/v0.1-testing.md)
- [The `parewa` program](docs/binary.md): commands, building, updating and tests
- [Installing](docs/install.md): the installer, relay settings and secrets
- [DNS records](docs/dns.md): what to publish and how to check it
- [Backup and restore](docs/backup.md)
- [The stack](docs/stack.md): layout, versions and what has been checked
- [Requirements](docs/prd.md): v0.1 requirements, acceptance tests and open decisions
- [Architecture](docs/architecture.md): components, constraints and verified findings
- [Roadmap](docs/roadmap.md): releases
- [Webmail prototype](webmail/README.md): clickable mock-up of the v0.3 webmail, with sample data only

## Name

"Parewa Mail" is provisional for the public launch. Earlier research found that parewa.ai advertises an AI messaging platform and parewamail.com is registered (ownership unconfirmed; neither rechecked for these documents). This is not a legal clearance. No new domain will be bought for now.

## License

GNU Affero General Public License, version 3 **or later** (`AGPL-3.0-or-later`). Confirmed by the owner. The full text is in [LICENSE](LICENSE).
