# The stack

Compose file, web routing, installer, DNS checker and backups for v0.1. **Nothing has run under Docker.** Do not use it for real mail yet.

## Layout
| Path | What it is |
|---|---|
| `install.py` | The installer and relay configuration ([Installing](install.md)) |
| `check_dns.py` | DNS records and checks ([DNS](dns.md)) |
| `backup.py`, `restore.py`, `s3.py` | [Backup and restore](backup.md) |
| `compose.yaml` | Stalwart, Caddy, SnappyMail |
| `compose.recovery.yaml` | Used by the installer while it configures Stalwart |
| `config/stalwart/config.json` | Where Stalwart keeps its data |
| `config/caddy/Caddyfile` | HTTPS for the two web names |
| `.env.example` | Names and relay settings (no secrets) |
| `tests/test_stack.py` | Ports, image pins and routing checks |
| `tests/test_install.py` | Installer and relay checks against a real Stalwart |
| `tests/test_backup.py` | Backup and restore against a real Stalwart and a local S3 stand-in |
| `tests/test_dns.py` | DNS checker against a local DNS server |

## Versions
| Image | Version | Platforms used |
|---|---|---|
| `stalwartlabs/stalwart` | v1.3.2 | amd64, arm64 |
| `caddy` | 2.11.9-alpine | amd64, arm64 |
| `djmaze/snappymail` | v3.3.3.1 (packaging of 3.3.3) | amd64, arm64 |

Each is pinned by tag and index digest, read from the registry on 2026-12-25.

## Ports and names
| Port | Service | Reachable from |
|---|---|---|
| 25, 465, 993 | Stalwart | internet |
| 80, 443 (TCP and UDP) | Caddy | internet |
| 8080 | Stalwart plain HTTP, setup and management | this host only |
| 8888 | SnappyMail, including its admin panel | this host only |

`MAIL_HOSTNAME` serves Stalwart's admin and account pages and is the IMAP/SMTP host. `WEBMAIL_HOSTNAME` serves SnappyMail. Both need A records pointing at the server before the first start. Stalwart must sit at the root of its own name, so the two cannot share one.

Inside the Compose network (`172.30.25.0/24`): Caddy is `.10`, Stalwart `.20`, SnappyMail `.30`.

## Certificates
Caddy and Stalwart each get their own certificate for `MAIL_HOSTNAME`. Stalwart uses ACME HTTP-01, and Caddy passes `/.well-known/acme-challenge/` on port 80 through to it. No key files are copied and no reload job is needed. Caddy then reaches Stalwart's HTTPS listener and verifies that certificate, so **the web pages on `MAIL_HOSTNAME` answer 502 until Stalwart has it** (and while the installer is applying changes).

## First start
Run `sudo ./install.py`; see [Installing](install.md). It replaces the setup wizard: `config/stalwart/config.json` names the data store, and everything else is applied with `stalwart-cli` 2.0.2 (downloaded to `.cache/`, checksum pinned) while `compose.recovery.yaml` holds Stalwart in [recovery mode](https://stalw.art/docs/configuration/recovery-mode/).

The loopback ports are reachable through `ssh -L 8080:127.0.0.1:8080 -L 8888:127.0.0.1:8888 <server>`. SnappyMail's admin panel is `http://127.0.0.1:8888/?admin`; its password is in `/var/lib/snappymail/_data_/_default_/admin_password.txt` inside the container.

The certificate covers `MAIL_HOSTNAME` only. The autoconfig, autodiscover and MTA-STS names are not set up.

## Behind the proxy
Stalwart bans an address after repeated failed sign-ins, and after a **single** request for a typical scanner path. Bans are permanent by default.

- **Web:** the installer sets `clientIpSource` to `xForwardedFor`. Without it Stalwart sees every web visitor as Caddy, so one scanner could take the web pages down for everyone.
- **Webmail:** SnappyMail signs in to Stalwart from `172.30.25.30` for all users, so enough wrong webmail passwords ban webmail as a whole. The installer makes failed-sign-in bans expire after **one hour** and does not exempt that address: password guessing stays limited, at the price that an attacker can interrupt webmail. Exempting it instead would remove the limit on guessing through webmail. The owner can change this.

Clear a ban with `stalwart-cli query BlockedIp`, `delete BlockedIp --ids <id>`, then `create Action/ReloadBlockedIps`.

## Upgrades
Change tag and digest together, read the release notes, back up first, then run `sudo ./install.py`.

## What has been checked
On ARM64, **without Docker**, using the native Stalwart 1.3.2, stalwart-cli 2.0.2, Caddy 2.11.9, Pebble (a test certificate authority) and Docker Compose 5.8.1 programs:

- `compose.yaml`, with and without the recovery override, parses; `tests/test_stack.py` passes.
- `install.py` installs, changes nothing on a second run, and duplicates nothing when forced (`tests/test_install.py`, with a stand-in for `docker compose`).
- Relayed mail reaches a relay with a valid certificate. A self-signed relay gets no password or mail, on the first attempt or retries. A relay without STARTTLS gets neither.
- As a control, run by hand: with Stalwart's stock TLS setting the same self-signed relay received the password on the first retry.
- Stalwart obtained an HTTP-01 certificate through this Caddyfile while Caddy held its own for the same name; 465 and 993 then served it and verified. Caddy reached Stalwart over verified TLS.

- Backups and restore ([details](backup.md#what-has-been-tested)); the DNS checker against a local DNS server, with DKIM keys read from a real Stalwart.

**Not checked:** `install.py`, `backup.py` and `restore.py` against real Docker (containers, mounts, file ownership, health checks, `--wait`), anything on x86-64, SnappyMail (its settings file was written from its source code, never loaded by it), AWS SES or another real relay, a real S3 bucket, the daily 03:00 backup firing by itself, the systemd timer, public DNS, implicit TLS to a relay, Let's Encrypt, and a real remote client address arriving through Caddy.

## Tests
```sh
python3 tests/test_stack.py     # needs Docker Compose, caddy and openssl
python3 tests/test_install.py   # needs openssl, stalwart, stalwart-cli and pebble
python3 tests/test_backup.py    # the same
python3 tests/test_dns.py       # nothing extra
```
Set `COMPOSE` and `CADDY` for the first, and `STALWART`, `STALWART_CLI` and `PEBBLE` for the second for the second and third (their server tests are skipped without them).

## Sources
[Stalwart Docker](https://stalw.art/docs/install/platform/docker/), [declarative deployments](https://stalw.art/docs/configuration/declarative-deployments/), [routing](https://stalw.art/docs/mta/outbound/routing/), [outbound TLS](https://stalw.art/docs/mta/outbound/tls/), [reverse proxy](https://stalw.art/docs/server/reverse-proxy/), [ACME challenges](https://stalw.art/docs/server/tls/acme/challenges/), [auto-ban](https://stalw.art/docs/server/auto-ban/), [securing](https://stalw.art/docs/install/security/), [SnappyMail](https://github.com/the-djmaze/snappymail/tree/v3.3.3).
