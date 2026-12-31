# v0.1 requirements: deploy kit

## Scope
| # | Requirement | Acceptance |
|---|---|---|
| R1 | Compose file with Stalwart, Caddy and SnappyMail, with pinned image versions | Starts on x86-64 and ARM64 |
| R2 | Re-runnable installer | A second run changes nothing, loses no data and keeps existing secrets |
| R3 | Outbound relay: AWS SES first, generic SMTP (host, port, user, password) too | Swapping relay is configuration only; an invalid relay certificate stops delivery, including on retries |
| R4 | DNS checker | Reports MX, A/AAAA, SPF, DKIM (Stalwart and relay), DMARC and SES custom MAIL FROM (MX and SPF TXT) as pass or fail with the expected value; never edits DNS |
| R5 | Encrypted, scheduled backups stored off the server | A restore onto a clean VPS brings back accounts, mail and configuration; the key is kept outside the server |
| R6 | Encryption-at-rest test | With it disabled server-wide, delivered and sent mail stays readable in SnappyMail and enabling encryption at rest has no effect on stored mail. A user can still save the setting; it would apply if encryption at rest were enabled server-wide later |
| R7 | DKIM/DMARC test on relayed mail | Gmail's `Authentication-Results` shows DMARC pass; the result of each DKIM signature is recorded |
| R8 | QA | Fresh-VPS run of the guide on both architectures |
| R9 | Quick start | Covers VPS, DNS, SES production access, install, first user, backup and restore |

## Done when
A fresh VPS plus a domain can follow the guide, exchange mail with Gmail in both directions, and restore from backup.

## Constraints
- A server needs a static public IP, inbound port 25 and control of the domain's DNS.
- SES production access is required. A new SES account is in a sandbox (per region: verified recipients only, 200 messages a day, 1 a second), so the release cannot rely on it.
- Disk encryption is not something the installer can add to a running VPS. The guide asks the admin what the provider does and claims nothing more.
- Secrets are never committed. The installer keeps them in files readable only by root or the service.

## Not in v0.1
Admin app, own webmail, sending API, encrypted mailboxes, high availability.

## Decisions
Confirmed by the owner.

| Decision | Outcome |
|---|---|
| Is provider disk encryption enough? | Yes for v0.1. State it only when the provider does it, and say that it does not protect against the provider or the admin. |
| Encryption at rest in v0.1 | Off server-wide. |
| License | `AGPL-3.0-or-later`. |
| Language of the command line and the later admin API | Go. |

## Open decisions
Suggestions only; the owner decides.

| Decision | Suggestion |
|---|---|
| Backup storage for testing | A private S3-compatible bucket outside the VPS, with credentials that can only upload, and a lifecycle rule for old backups. An AWS S3 bucket is the shortest path if SES is already set up. |
| SES region for testing | One region near the test VPS. Request production access there early, because it is per region. |

## Risks
- Deliverability depends on the relay account staying in good standing.
- SES may refuse or delay production access; generic SMTP is the fallback.
- Oracle may reclaim an idle Always Free instance.
- Stalwart changes quickly; pin versions and test each upgrade.
