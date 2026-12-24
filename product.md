# Parewa Mail: product

## Problem
A family or small team wants addresses on its own domains without per-mailbox fees and without handing the mailboxes to a large provider. Running a mail server by hand is hard: DNS, deliverability, TLS and backups each fail quietly.

## Users
- **Admin** (one per server): comfortable with a VPS and DNS records. Installs, adds people, restores backups.
- **Members**: use webmail or an ordinary mail app. They should not need to know a server exists.

## Promise
- Your domains, your server, your data.
- A guide and installer that take a fresh VPS and a domain to working mail.
- Backups that have been restored in a test, not only created.
- Plain statements about privacy and limits.

## Privacy position
- Standard privacy by default. The admin can read mail, and so can anyone with full control of the server.
- The outbound relay handles every message sent through it.
- We never claim "nobody can read it".
- Disk encryption is claimed only when the VPS provider does it.
- v0.3 adds opt-in encrypted mailboxes. Their limits (for example, readable headers) are stated next to the option.

## Not goals
- Public sign-up or hosting strangers. Stalwart Community has no tenant isolation.
- Bulk or marketing mail.
- A new mail server. We package Stalwart.

## Design inspiration
Skiff is a design inspiration only. No Skiff code is reused.

## Name and web presence
The name is provisional for public launch (see [README](README.md#name)). The marketing page and the test mail domain can use `parewa.itsbohara.com`:
- It needs its own mail records (MX, SPF, DKIM, DMARC, relay records).
- It cannot hold them if it is a CNAME, so the marketing page must then use address records (A/AAAA).
- The mail records of `itsbohara.com` itself are never changed.

## Success for v0.1
Someone other than the author follows the guide on a fresh VPS with their own domain, exchanges mail with Gmail, and restores from a backup.
