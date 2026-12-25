# The stack

Compose file and web routing for v0.1. **This is the foundation, not an installer:** relay, DNS checker and backups are not built, and the steps under [First start](#first-start) are manual until the installer exists. Do not use it for real mail yet.

## Layout
| Path | What it is |
|---|---|
| `compose.yaml` | Stalwart, Caddy, SnappyMail |
| `config/caddy/Caddyfile` | HTTPS for the two web names |
| `.env.example` | Host names and the Let's Encrypt contact; copy to `.env` |
| `tests/test_stack.py` | Ports, image pins and routing checks |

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
Caddy and Stalwart each get their own certificate for `MAIL_HOSTNAME`. Stalwart uses ACME HTTP-01, and Caddy passes `/.well-known/acme-challenge/` on port 80 through to it. No key files are copied and no reload job is needed. Caddy then reaches Stalwart's HTTPS listener and verifies that certificate, so **the web pages on `MAIL_HOSTNAME` answer 502 until Stalwart has it** (and during setup or recovery mode).

## First start
```sh
cp .env.example .env    # then edit it
docker compose up -d
```

1. From your computer: `ssh -L 8080:127.0.0.1:8080 -L 8888:127.0.0.1:8888 <server>`.
2. `docker compose logs stalwart` shows a temporary `admin` password. Open `http://127.0.0.1:8080/admin`.
3. In the wizard set the server hostname to `MAIL_HOSTNAME` and your mail domain. **Turn off** automatic TLS certificates (its default challenge cannot work behind Caddy). Keep the RocksDB path, choose Console logging. Save the administrator password it shows.
4. `docker compose restart stalwart`.
5. Configure Stalwart with [`stalwart-cli`](https://github.com/stalwartlabs/cli/releases) 2.0.2 on the server. The CLI asks for the password.

```sh
export STALWART_URL=http://127.0.0.1:8080 STALWART_USER=admin@example.com

# Do this first: see "Behind the proxy" below.
stalwart-cli update Http --field clientIpSource=xForwardedFor

stalwart-cli create AcmeProvider --field description=letsencrypt \
  --field challengeType=Http01 --field 'contact={"admin@example.com":true}'
stalwart-cli query Domain          # note the domain id
stalwart-cli query AcmeProvider    # note the provider id
stalwart-cli update Domain <domain-id> --field \
  'certificateManagement={"@type":"Automatic","acmeProviderId":"<provider-id>","subjectAlternativeNames":{"mail.example.com":true}}'

docker compose restart stalwart
```

6. In SnappyMail's admin panel (`http://127.0.0.1:8888/?admin`, password in `/var/lib/snappymail/_data_/_default_/admin_password.txt` inside the container) add your mail domain: IMAP `MAIL_HOSTNAME` port 993 SSL/TLS, SMTP `MAIL_HOSTNAME` port 465 SSL/TLS with authentication, certificate verification on.

The certificate covers `MAIL_HOSTNAME` only. The autoconfig, autodiscover and MTA-STS names are not set up.

## Behind the proxy
Stalwart bans an address after repeated failed sign-ins, and after a **single** request for a typical scanner path. Bans are permanent by default.

- **Web:** until `clientIpSource` is `xForwardedFor`, Stalwart sees every web visitor as Caddy, so one scanner can take the web pages down for everyone.
- **Webmail:** SnappyMail signs in to Stalwart from `172.30.25.30` for all users, so enough wrong webmail passwords would ban webmail as a whole. **Open:** the installer has to choose between allowing that address (then Stalwart no longer limits password guessing through webmail by address) and another control.

Clear a ban with `stalwart-cli query BlockedIp`, `delete BlockedIp --ids <id>`, then `create Action/ReloadBlockedIps`.

## Upgrades
Change tag and digest together, read the release notes, back up first. `docker compose pull && docker compose up -d` alone changes nothing while the pins stay.

## What has been checked
On ARM64, without Docker, using the native Stalwart 1.3.2 and Caddy 2.11.9 binaries, Docker Compose 5.8.1 and a local test certificate authority (Pebble):

- `compose.yaml` parses; `tests/test_stack.py` passes.
- Stalwart obtained an HTTP-01 certificate through this Caddyfile while Caddy held its own for the same name; 465 and 993 then served it and verified.
- Caddy reached Stalwart over verified TLS; in recovery mode the public name answered 502.
- With `clientIpSource=xForwardedFor`, a scanning address was refused and another address behind the same proxy was not (sent to Stalwart with the header set by hand).

**Not checked:** the containers starting at all, anything on x86-64, SnappyMail (webmail, admin panel, signing in to Stalwart), the setup wizard in a browser (the same setup object was submitted with the CLI), Let's Encrypt, and a real remote client address arriving through Caddy.

## Tests
```sh
python3 tests/test_stack.py   # needs Docker Compose, caddy and openssl
```
Set `COMPOSE` and `CADDY` to use other binaries.

## Sources
[Stalwart Docker](https://stalw.art/docs/install/platform/docker/), [reverse proxy](https://stalw.art/docs/server/reverse-proxy/), [ACME challenges](https://stalw.art/docs/server/tls/acme/challenges/), [auto-ban](https://stalw.art/docs/server/auto-ban/), [securing](https://stalw.art/docs/install/security/), [SnappyMail image](https://github.com/the-djmaze/snappymail/tree/v3.3.3/.docker/release).
