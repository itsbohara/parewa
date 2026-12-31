# The stack

Compose file, web routing and the `parewa` program (installer, DNS checker, backups) for v0.1. **Real Docker has been used only in CI, never on a real VPS.** Do not use it for real mail yet.

## Layout
| Path | What it is |
|---|---|
| `cmd/parewa/` | Source and tests of the [`parewa` program](binary.md): [install](install.md), [DNS](dns.md), [backup and restore](backup.md) |
| `build.sh` | Builds `./parewa` inside Docker |
| `compose.yaml` | Stalwart, Caddy, SnappyMail |
| `compose.recovery.yaml` | Used by the installer while it configures Stalwart |
| `config/stalwart/config.json` | Where Stalwart keeps its data |
| `config/caddy/Caddyfile` | HTTPS for the two web names |
| `.env.example` | Names and relay settings (no secrets) |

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
Run `sudo ./build.sh`, then `sudo ./parewa install`; see [Installing](install.md). It replaces the setup wizard: `config/stalwart/config.json` names the data store, and everything else is applied with `stalwart-cli` 2.0.2 (downloaded to `.cache/`, checksum pinned) while `compose.recovery.yaml` holds Stalwart in [recovery mode](https://stalw.art/docs/configuration/recovery-mode/).

The loopback ports are reachable through `ssh -L 8080:127.0.0.1:8080 -L 8888:127.0.0.1:8888 <server>`. SnappyMail's admin panel is `http://127.0.0.1:8888/?admin`; its password is in `/var/lib/snappymail/_data_/_default_/admin_password.txt` inside the container.

The certificate covers `MAIL_HOSTNAME` only. The autoconfig, autodiscover and MTA-STS names are not set up.

## Behind the proxy
Stalwart bans an address after repeated failed sign-ins, and after a **single** request for a typical scanner path. Bans are permanent by default.

- **Web:** the installer sets `clientIpSource` to `xForwardedFor`. Without it Stalwart sees every web visitor as Caddy, so one scanner could take the web pages down for everyone.
- **Webmail:** SnappyMail signs in to Stalwart from `172.30.25.30` for all users, so enough wrong webmail passwords ban webmail as a whole. The installer makes failed-sign-in bans expire after **one hour** and does not exempt that address: password guessing stays limited, at the price that an attacker can interrupt webmail. Exempting it instead would remove the limit on guessing through webmail. The owner can change this.

Clear a ban with `stalwart-cli query BlockedIp`, `delete BlockedIp --ids <id>`, then `create Action/ReloadBlockedIps`.

## Upgrades
Change tag and digest together, read the release notes, back up first, then run `sudo ./parewa install`.

## What has been checked
With real Docker on x86-64 and ARM64 GitHub runners, [CI](v0.1-testing.md#ci-and-the-test-stand-ins) runs `build.sh`, installs twice, checks container health, secret files, certificates from a test authority and `/admin` and `/account`, delivers local mail, uses SnappyMail, and backs up and restores on the same machine.

On ARM64, **without Docker**, using the native Stalwart 1.3.2, stalwart-cli 2.0.2, Caddy 2.11.9, Pebble (a test certificate authority) and Docker Compose 5.8.1 programs:

- `compose.yaml`, with and without the recovery override, parses, and the port, image pin and routing tests pass.
- `parewa install` installs, changes nothing on a second run, and duplicates nothing when forced (with a stand-in for `docker compose`).
- Relayed mail reaches a relay with a valid certificate. A self-signed relay gets no password or mail, on the first attempt or retries. A relay without STARTTLS gets neither.
- As a control, run by hand: with Stalwart's stock TLS setting the same self-signed relay received the password on the first retry.
- Stalwart obtained an HTTP-01 certificate through this Caddyfile while Caddy held its own for the same name; 465 and 993 then served it and verified. Caddy reached Stalwart over verified TLS.

- Backups and restore ([details](backup.md#what-has-been-tested)); the DNS checker against a local DNS server, with DKIM keys read from a real Stalwart.

**Not checked:** anything on a real VPS, AWS SES or another real relay, delivery through a relay under real Docker, a real S3 bucket, the daily 03:00 backup firing by itself, the systemd timer firing, public DNS, implicit TLS to a relay, Let's Encrypt, and a real remote client address arriving through Caddy.

## Tests
```sh
go test ./cmd/parewa
```
Tests that need Stalwart, Docker Compose or Caddy are skipped without them; [what each needs](binary.md#tests).

## Sources
[Stalwart Docker](https://stalw.art/docs/install/platform/docker/), [declarative deployments](https://stalw.art/docs/configuration/declarative-deployments/), [routing](https://stalw.art/docs/mta/outbound/routing/), [outbound TLS](https://stalw.art/docs/mta/outbound/tls/), [reverse proxy](https://stalw.art/docs/server/reverse-proxy/), [ACME challenges](https://stalw.art/docs/server/tls/acme/challenges/), [auto-ban](https://stalw.art/docs/server/auto-ban/), [securing](https://stalw.art/docs/install/security/), [SnappyMail](https://github.com/the-djmaze/snappymail/tree/v3.3.3).
