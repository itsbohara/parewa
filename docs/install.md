# Installing

`sudo ./install.py` installs Parewa Mail and, run again, applies changes to `.env`.

**Not yet run on a real server.** It has been tested without Docker ([what was checked](stack.md#what-has-been-checked)), and the DNS checker and backups are not built. Do not use it for real mail yet.

## Before you start
- A server (x86-64 or ARM64) with [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/), and Python 3.9 or newer. The installer does not install Docker.
- Inbound ports 25, 80, 443, 465 and 993 open. Outbound 443 and your relay's port open.
- DNS A records for the mail and webmail names pointing at the server. Certificates are not issued until they do.
- An SMTP relay account. For AWS SES: a verified domain, [production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html), and [SMTP credentials](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html) for the region (these are not IAM access keys).

## Install
```sh
sudo ./install.py
```
The first run asks for anything missing from `.env`, then for the relay password. To run it unattended, fill in `.env` (see [.env.example](../.env.example)) and pass `RELAY_PASSWORD` in the environment.

At the end it prints the webmail and admin addresses and the first account. Read its password with `sudo cat secrets/admin_password`, sign in, and change it.

## Secrets
| File in `secrets/` | What it is | Readable by |
|---|---|---|
| `relay_password` | Relay SMTP password, mounted into Stalwart | the mail service (uid 2000) and root |
| `admin_password` | First password of the first account. Not updated when you change it | root |
| `applied` | Fingerprint of the last successful run | root |

The directory is git-ignored and readable by root only. Keep a copy somewhere safe.

## Running it again
| Change | Command |
|---|---|
| Nothing | `sudo ./install.py` says "nothing to change" |
| A setting in `.env`, including another relay | `sudo ./install.py` |
| The relay password | `sudo ./install.py --new-relay-password` |
| Undo edits made in the admin pages to settings below | `sudo ./install.py --force` |

When there is something to apply, mail stops for a short time while Stalwart is in recovery mode; senders retry. If applying fails on a server that was installed before, the mail services are started again. On a first install they stay stopped.

## What it sets
Each apply **overwrites** these, so change them in `.env`, not in the admin pages:

- Server name and default domain.
- Certificates from Let's Encrypt for the mail name (HTTP-01).
- Outbound: local domains are delivered locally; **everything else goes to the relay**.
- Encryption at rest **off server-wide**.
- Client addresses taken from `X-Forwarded-For`; failed-sign-in bans last one hour.
- Console logging.

It creates the domain (with DKIM keys) and the administrator only if they are missing. It adds SnappyMail's settings for the domain if they are missing or name another server. Add people and further domains in the admin pages.

Changing `MAIL_DOMAIN` adds the new domain; it does not remove the old one.

## Relay certificate checking
The connection to the relay must use TLS with a valid certificate:

- Port 465 or 2465 uses TLS from the start; other ports require STARTTLS. There is no unencrypted option.
- Certificate checking is on for the route and for the only TLS strategy that is selected. Stalwart's usual behaviour, retrying without checking after a TLS error, is replaced.
- **Invalid certificate:** the message waits in the queue and is retried (Stalwart gives up after 3 days by default).
- **No STARTTLS offered:** the message is returned to the sender at once. No password or message is sent.
