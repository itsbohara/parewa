# Architecture

## Components (v0.1)

```
Internet ── 25, 465, 993 ─────────────▶ Stalwart ── 587, verified TLS ──▶ relay (SES or SMTP) ──▶ recipients
Browser  ── 443 ──▶ Caddy ──▶ SnappyMail ── IMAP / submission ──▶ Stalwart
                      └─────▶ Stalwart admin and account pages
Stalwart ── scheduled encrypted backup ──▶ storage outside the VPS
```

- **Stalwart Community** (Docker): SMTP in, IMAP, JMAP, accounts, spam filter, queue.
- **Caddy**: HTTPS for web traffic. Mail ports are published by Stalwart directly, so no custom Caddy build is needed. Stalwart gets its own certificate with ACME HTTP-01, passed through Caddy on port 80, so no key files are copied ([challenge types](https://stalw.art/docs/server/tls/acme/challenges/), [the stack](stack.md#certificates)).
- **SnappyMail**: webmail until v0.3.
- **Relay**: all mail to other domains. Inbound mail arrives directly on port 25.
- **Installer**: applies a plan with `stalwart-cli apply` in recovery mode ([`parewa install`](install.md)). It can be repeated safely: objects are created only when missing, otherwise upserted or updated ([declarative deployments](https://stalw.art/docs/configuration/declarative-deployments/)).

## Languages
**Owner decision (2026-12-25):** Go for the command line and for the later admin API.

- **Command line:** [`parewa`](binary.md), one static program with `install`, `dns`, `backup` and `restore` (source in `cmd/parewa`). It runs on the server itself and drives Docker Compose and `stalwart-cli`. It replaced the first Python scripts.
- **Admin API (v0.2, if built):** Go. Not started.

## Hosting
Any VPS, ARM64 or x86-64. Stalwart needs outbound HTTPS on first start to download its web UI and spam rules.

Oracle Cloud Always Free (ARM) is the cheap option:
- 2 OCPUs and 12 GB in total ([Oracle](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)).
- Idle instances may be reclaimed: over 7 days, CPU (95th percentile), network and, on ARM, memory all under 20% (same page). A family mail server may well be that quiet.
- Outbound port 25 is blocked by default for tenancies created after June 23, 2021 ([Oracle](https://docs.oracle.com/en-us/iaas/releasenotes/changes/f7e95770-9844-43db-916c-6ccbaf2cfe24/index.htm)). Relaying on 587 avoids it. Inbound 25 must still be opened.
- Block and boot volumes are always encrypted at rest ([Oracle](https://docs.oracle.com/en-us/iaas/Content/Block/Concepts/blockvolumeencryption.htm)).

## Findings that constrain the design
Checked against official documentation on 2026-12-24 (latest Stalwart release then: v1.3.2). "Verified" means the documentation says so, not that we have run it.

### Disk encryption
An installer cannot encrypt the disk of a running VPS. Claim disk encryption only if the provider does it. *Design judgement, not a documented fact.*
**v0.1 (owner decision):** provider disk encryption is enough.

### Relay TLS (verified)
By default, after a TLS error Stalwart retries with the `invalid-tls` strategy, which accepts invalid certificates. This applies to relays too and could expose the relay password ([TLS](https://stalw.art/docs/mta/outbound/tls/), [routing](https://stalw.art/docs/mta/outbound/routing/)).
**v0.1:** the `tls` expression must never select `invalid-tls` for the relay; require STARTTLS (or implicit TLS), keep `allowInvalidCerts` off on route and strategy, and test with a bad certificate.

### Encryption at rest (verified)
It is in Community and allowed server-wide by default (`atRestEnable`). It is **not** applied to anyone until that account registers a public key and turns it on. Mail encrypted this way cannot be opened in webmail that lacks the private key, and disabling it later does not decrypt stored mail. Headers including the subject stay readable; JMAP drafts and sent copies are not encrypted ([docs](https://stalw.art/docs/encryption/at-rest/), [compare](https://stalw.art/compare/)).
**v0.1 (owner decision):** `atRestEnable` off server-wide. `parewa install` sets it.

Stalwart also has [blob encryption](https://stalw.art/docs/encryption/blob-store/) with server-held keys, which works with webmail but does not protect against someone controlling the server, and adds little when keys and data share a disk. Not planned for v0.1.

### Masked addresses (verified)
Open source since v1.1.1 ([announcement](https://stalw.art/blog/masked-email-open-source/)). Receive only: replies go out from the real address ([docs](https://stalw.art/docs/email/addresses/masked-email/)). `maxMaskedAddresses` defaults to 5 per account and can be changed ([quotas](https://stalw.art/docs/auth/authorization/quotas/)).

### SES and DKIM
- **Verified:** SES replaces any `Date` and `Message-ID` header with its own ([SES header fields](https://docs.aws.amazon.com/ses/latest/dg/header-fields.html)).
- **Observed locally, SES not yet tried:** Stalwart 1.3.2 signs `Message-ID:Date:Subject:To:From`, and replacing `Date` or `Message-ID` breaks both signatures. SES's own DKIM signature for the domain should still pass DMARC. R7 tests this ([details](v0.1-testing.md#dkim-after-the-ses-relay)).

### SES account and DNS (verified)
- Sandbox limits and production access: [AWS](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html).
- A custom MAIL FROM subdomain needs one MX and an SPF TXT record. SES can be set to reject or to fall back to `amazonses.com` if the MX is missing ([AWS](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html)).

### Backups (verified)
With a RocksDB or SQLite data store, Stalwart makes consistent scheduled backups to a directory or S3, with optional encryption. It never deletes old ones. The encryption key also lives inside the backed-up data, so a copy must be kept elsewhere ([backup and restore](https://stalw.art/docs/management/backup/)).
**v0.1:** use this with the default blob store, so one backup holds everything Stalwart stores. `parewa backup` uploads SnappyMail data and `.env` separately; Caddy state is not backed up, because certificates are issued again ([backup](backup.md)).

## Not yet checked
- Anything on a real VPS. Real Docker, on ARM64 and x86-64, has been used only in [CI](v0.1-testing.md#ci-and-the-test-stand-ins).
- A real remote client address reaching Stalwart through Caddy (see [behind the proxy](stack.md#behind-the-proxy)).
- The restore procedure on a clean host (tested with data removed on the same machine, locally and in CI, not on a new machine).
- SES bounce, complaint and suppression handling with Stalwart.
