# Backup and restore

## What is backed up
| Data | Who uploads it | When (UTC) | Object names under `<prefix>` |
|---|---|---|---|
| Mail, accounts, configuration, DKIM keys, queue | Stalwart's [built-in backup](https://stalw.art/docs/management/backup/) | 03:00 | `backup-<time>/` |
| Webmail data (SnappyMail) and `.env` | `backup.py`, by systemd timer | 03:30 | `webmail/webmail-<time>.enc` |

Both are encrypted before they leave the server, with the key in `secrets/backup_key`. Stalwart uses AES-256-GCM; `backup.py` uses AES-256-CTR with HMAC-SHA256. Not backed up: `secrets/` and Caddy's certificates (issued again).

**Copy `secrets/backup_key` somewhere off the server, such as a password manager.** Without it no backup can be read. The copy inside the backup does not help.

## Set up the bucket
1. A private bucket outside the VPS provider, or at least outside the server.
2. **Turn on versioning** (or Object Lock). An upload-only key can still overwrite an object; versioning keeps the old one.
3. A credential for the server that may **only upload**. On AWS:
   ```json
   {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Action": "s3:PutObject",
     "Resource": "arn:aws:s3:::YOUR-BUCKET/mail.example.com/*"}]}
   ```
4. A lifecycle rule to expire old objects and old versions: nothing on the server deletes. Keep a generous period, because expiry continues if backups stop.
5. A second credential for restoring (`s3:ListBucket` and `s3:GetObject`). **Do not store it on the server.**

A provider that cannot limit a key to uploading still works, but someone who takes over the server can then delete the backups.

Set `BACKUP_BUCKET`, `BACKUP_REGION` and `BACKUP_ACCESS_KEY_ID` (and `BACKUP_ENDPOINT` for other providers) in `.env`, then `sudo ./install.py`.

## Check that it works
```sh
sudo ./backup.py --now          # back up both now and wait for the result
systemctl status parewa-backup  # last scheduled run
```
The daily run fails if Stalwart logged no successful backup in 25 hours (expected on the first night if installed between 03:00 and 03:30 UTC). **Nothing emails you**: look from time to time, and try a restore. Without systemd, run `backup.py` daily yourself.

Stalwart checks each backup before uploading it, which needs free disk space about the size of the compressed data.

## Restore
This **replaces** the server's mail and accounts.

On a new server: install Docker, get this repository, create `.env` with the same settings, point DNS at the server, then:
```sh
sudo ./install.py
sudo ./restore.py --key-file /path/to/backup_key
sudo ./check_dns.py
```
It asks for the reading credential (or takes `RESTORE_ACCESS_KEY_ID` and `RESTORE_SECRET_ACCESS_KEY`) and for confirmation. It restores the newest complete backup that your key opens, so backups the new server has made with its own key are skipped. If the key is wrong, nothing is replaced.

- `--list` shows complete backups; `--backup backup-<time>` picks one.
- `--from <folder>` restores a `backup-<time>` folder you downloaded yourself (mail only).
- Sign in with the **old** passwords. `secrets/admin_password` is removed.
- Mail that was waiting in the queue at backup time is sent again.
- The old `.env` is written to `.env.restored` for comparison.
- Remove the copy of the key from the server afterwards; `secrets/backup_key` now holds it.

## What has been tested
On ARM64 without Docker, with the real Stalwart 1.3.2 and a stand-in for `docker compose`:

- Backup, removal of all data and secrets, reinstall and restore: the message, account and a webmail file came back.
- Uploads used only `PUT`. A wrong key was refused. A newer backup made with another key was skipped.
- Run by hand against [moto](https://github.com/getmoto/moto), an S3 imitation that checks signatures and permissions: an upload-only key could not list, read or delete; backup and restore worked.

Not tested: a real bucket (AWS or other), real Docker, x86-64, a second machine, large mailboxes, the 03:00 schedule firing by itself, and the systemd timer.
