# Quick start

From a new server to working mail, with backups. Replace `example.com` with your domain throughout.

**Read first:** Parewa Mail has run under real Docker only in CI, with test stand-ins. It has not run on a real VPS, domain, SES account or bucket ([what still needs testing](v0.1-testing.md)). Try it on a domain whose mail you can afford to lose.

## What you need
- A domain whose DNS you can edit. Its mail will move to this server, so do not use a domain that already receives mail elsewhere unless you mean to move it.
- A VPS (x86-64 or ARM64) with a static public IPv4 address and inbound port 25.
- An AWS account for SES, which sends your outgoing mail. [Another SMTP relay](#another-relay-instead-of-ses) also works.
- An S3-compatible bucket outside the VPS, for backups.
- Somewhere off the server, such as a password manager, for a few secrets.

SES access can take days, so start with step 2 while you prepare the server.

## 1. Set up the VPS
1. Create a server with a current Linux distribution. Ask or check that the provider allows **inbound port 25**.
2. In the provider's firewall, allow inbound TCP 22, 25, 80, 443, 465 and 993, and UDP 443. Allow outbound 443 and 587. Outbound 443 must reach Docker Hub and `proxy.golang.org` (for the build) and GitHub: the installer downloads `stalwart-cli` from there, and Stalwart its web UI (`/admin` and `/account`) when it first starts.
3. Install [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/), plus `git`. Check with `sudo docker compose version`. Go is not needed on the server.
4. Note what the provider says about disk encryption. Parewa Mail does not encrypt the disk, and provider encryption does not protect you from the provider or from anyone who controls the server.

Do not rely on `ufw` to restrict the published ports: Docker's published ports [bypass it](https://docs.docker.com/engine/network/packet-filtering-firewalls/).

On Oracle Cloud Always Free, idle instances [may be reclaimed](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

## 2. Set up SES
Pick one region (say `eu-west-1`) and do everything in it. Identities, SMTP credentials and production access are all per region.

1. **Verify the domain.** In the [SES console](https://console.aws.amazon.com/ses/), create a domain [identity](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html) for `example.com` with **Easy DKIM**.
2. **Set a custom MAIL FROM domain** on that identity: `bounce.example.com`, used for nothing else. For "Behavior on MX failure" choose to use the default MAIL FROM domain ([AWS](https://docs.aws.amazon.com/ses/latest/dg/mail-from.html)).
3. **Keep the page open.** It shows three DKIM CNAME records, which you publish in step 3.
4. **Request [production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)**: Account dashboard, then the request from the sandbox warning.
   - Mail type: *Transactional* is the closer fit for personal and team mail.
   - Website URL: a page that says who you are.
   - Say plainly what this is: mailboxes for your family or team on your own domain, no marketing or bulk mail, and bounces and complaints are read by the sender and the admin.
   - AWS gives a first response within 96 hours, and may ask questions or refuse.
5. **Create [SMTP credentials](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html)**: SMTP settings, then Create SMTP Credentials (the IAM kind). Save the user name and password; AWS shows the password once. They are not your AWS access keys.

Until production access is granted (the *sandbox*) you can send only to addresses and domains you have verified in SES, at most 200 a day. To try things out, verify your own outside address.

Leave **email feedback forwarding** on (the default), so bounces and complaints come back as email.

## 3. Publish DNS records
Add these at your DNS provider. If it offers a proxy (such as Cloudflare's orange cloud), turn it **off** for these names.

| Name | Type | Value |
|---|---|---|
| `mail.example.com` | A | the server's IPv4 address |
| `webmail.example.com` | A | the server's IPv4 address |
| `example.com` | MX | `10 mail.example.com` (remove other MX records) |
| `example.com` | TXT | `v=spf1 include:amazonses.com ~all` |
| `_dmarc.example.com` | TXT | `v=DMARC1; p=none; rua=mailto:postmaster@example.com` |
| `bounce.example.com` | MX | `10 feedback-smtp.eu-west-1.amazonses.com` |
| `bounce.example.com` | TXT | `v=spf1 include:amazonses.com ~all` |
| three names from SES | CNAME | the three values from SES |

Change `eu-west-1` to your region. A domain may have only one SPF record: if it already has one, add the `include:` to it.

Do not add AAAA records unless the server takes mail over IPv6 (then see [DNS records](dns.md)). This server's own DKIM records come after installing, in step 6.

## 4. Set up the backup bucket
1. Create a private bucket and **turn on versioning**.
2. Create a credential for the server that may only upload. On AWS:
   ```json
   {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Action": "s3:PutObject",
     "Resource": "arn:aws:s3:::YOUR-BUCKET/mail.example.com/*"}]}
   ```
3. Create a second credential for restoring. Keep it **off the server**. On AWS:
   ```json
   {"Version": "2012-10-17", "Statement": [
     {"Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::YOUR-BUCKET"},
     {"Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::YOUR-BUCKET/mail.example.com/*"}]}
   ```
4. Add a lifecycle rule that expires old objects and old versions after a generous period. The server never deletes anything.

## 5. Install
```sh
sudo git clone https://github.com/itsbohara/parewa.git /opt/parewa
cd /opt/parewa
sudo cp .env.example .env
sudo nano .env
```
In `.env` set:

| Setting | Value |
|---|---|
| `MAIL_DOMAIN` | `example.com` |
| `MAIL_HOSTNAME`, `WEBMAIL_HOSTNAME` | `mail.example.com`, `webmail.example.com` |
| `ACME_EMAIL` | an address you read now, outside this server |
| `RELAY_PROVIDER`, `SES_REGION` | `ses`, your region |
| `RELAY_USERNAME` | the SES SMTP user name |
| `PUBLIC_IPV4` | the server's address |
| `SES_DKIM_TOKENS` | the part before `._domainkey` in each of the three CNAME names, comma-separated |
| `BACKUP_BUCKET`, `BACKUP_REGION`, `BACKUP_ACCESS_KEY_ID` | the bucket and the **upload-only** key ID |

No passwords or secret keys go in `.env`. Then:
```sh
sudo ./build.sh
sudo ./parewa install
```
`build.sh` compiles the `parewa` program inside Docker ([details](binary.md)). `install` asks for the SES SMTP password and the upload key's secret. Running it again is safe. Details: [Installing](install.md).

**Save these off the server now.** Without them you cannot restore.
```sh
sudo cat secrets/backup_key; echo
sudo cat .env
```
Save the first as a file or a password-manager entry, exactly as printed. Keep the SES SMTP password, the upload secret and the reading credential there too.

You will also change the administrator password in step 7. **Save the new one in the same place.**

## 6. Finish DNS
```sh
sudo ./parewa dns
```
It prints every record, including this server's two DKIM records (Ed25519 and RSA). Publish those two, wait a few minutes and run it again until nothing fails. It never changes DNS. After you change the administrator password (step 7), it asks for the new one; without a terminal, it needs [`PAREWA_ADMIN_PASSWORD`](backup.md#without-a-terminal).

## 7. First sign-in and users
1. Read the first password: `sudo cat secrets/admin_password; echo`.
2. Open `https://mail.example.com/admin`, sign in as `admin@example.com`, and change the password. **Save the new password off the server**: a restore brings it back and deletes `secrets/admin_password`, so no copy of it is left on the server.
3. Add people under **Management › Directory › Accounts**. They change their own passwords at `https://mail.example.com/account`.
4. Webmail is at `https://webmail.example.com`. Sign in with the full address.

For a mail app: IMAP `mail.example.com` port 993 (SSL/TLS), SMTP `mail.example.com` port 465 (SSL/TLS), user name the full address. Nothing is configured automatically.

Certificates appear once the A records point at the server. Until then the admin page does not load. If `/admin` or `/account` answers **404**, see [404 on `/admin` or `/account`](#404-on-admin-or-account).

**Test it:** send a message to an outside address and reply to it. In the sandbox, that address must be verified in SES.

## 8. Back up
Backups run daily: mail, accounts and configuration at 03:00 UTC, webmail data at 03:30. Run one now and check:
```sh
sudo ./parewa backup --now
sudo ./parewa backup --status    # how the last run went
```
`--now` also backs up mail immediately. It asks for the administrator password you set in step 7; without a terminal, set [`PAREWA_ADMIN_PASSWORD`](backup.md#without-a-terminal).

**Nothing emails you when a backup fails.** `install` and `dns` end with a warning after a failed run, but only when you run them. Check `backup --status` from time to time, and after the first night.

## 9. Restore
Restoring **replaces** all mail and accounts on the server. Practise it once on a spare server before you need it.

A second server running against the same bucket and relay is live: for a practice run, do not move DNS to it, and destroy it afterwards.

1. If the old server still runs, stop it: `cd /opt/parewa && sudo docker compose stop`. Mail that arrived after the last backup is not in the backup.
2. Set up a new server (step 1) and get the code (step 5), with your saved `.env`, and run `sudo ./build.sh`.
3. Point the two A records at the new address, and set `PUBLIC_IPV4` to it.
4. Copy your saved backup key to a file on the server, then:
   ```sh
   sudo ./parewa install
   sudo ./parewa restore --key-file /root/backup_key
   sudo ./parewa dns
   rm /root/backup_key
   ```
   It asks for the reading credential and for you to type `restore`.
5. Sign in with the **old** passwords: for `admin@example.com`, the one you saved in step 7, as it was when the backup was made.

If the restore stops partway, fix the error and run `sudo ./parewa restore` again: `install` alone does not bring back webmail data.

More options, such as choosing an older backup: [Backup and restore](backup.md).

## Updating
```sh
cd /opt/parewa
sudo git pull
sudo ./build.sh
sudo ./parewa install
```
Run `sudo ./parewa backup --now` first. Mail may pause briefly while the installer applies changes.

## Another relay instead of SES
In `.env` set `RELAY_PROVIDER=smtp`, `RELAY_HOST`, `RELAY_PORT` (587 or 465), `RELAY_USERNAME`, `RELAY_SPF` and, if the relay asks for more records, `RELAY_DNS_RECORDS` ([DNS records](dns.md)). Skip the SES steps and records. The relay must offer TLS with a valid certificate.

## If something fails
| Symptom | Look at |
|---|---|
| Admin page gives 502 or a certificate error | The A records, port 80 open, then `sudo docker compose logs stalwart caddy` |
| `/admin` or `/account` gives 404 | [The web UI may not have downloaded](#404-on-admin-or-account) |
| Outgoing mail waits or bounces | `sudo docker compose logs stalwart`; in the sandbox, is the recipient verified? Are region and SMTP credentials right? |
| Nothing arrives | The MX record, inbound port 25 at the provider |
| Webmail sign-in stops working for everyone | Too many wrong passwords banned it for up to an hour ([behind the proxy](stack.md#behind-the-proxy)) |

Run `docker compose` commands from `/opt/parewa`.

### 404 on `/admin` or `/account`
The web UI is not part of the Stalwart image. Stalwart downloads it from GitHub at first start, and answers 404 on these paths if it has no copy. A failed download is the likely cause, though not the only possible one. Check:

1. **The log**, for download or application errors: `sudo docker compose logs stalwart`.
2. **GitHub access** from the server, including the host GitHub redirects downloads to:
   ```sh
   curl -sSfL -o /dev/null https://github.com/stalwartlabs/webui/releases/download/v2/webui.zip && echo ok
   ```
   Look at the provider's outbound firewall, DNS and any proxy. `ok` shows that the server can download it, not that the container can.
3. **Try again** once access works: `sudo docker compose restart stalwart`, wait a minute and reload the page.

If it still answers 404, keep the log and [report it](https://github.com/itsbohara/parewa/issues). These steps have not been tried against a real failed download.
