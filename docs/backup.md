# Backup and restore

## What is backed up
| Data | Who uploads it | When (UTC) | Object names under `<prefix>` |
|---|---|---|---|
| Mail, accounts, configuration, DKIM keys, queue | Stalwart's [built-in backup](https://stalw.art/docs/management/backup/) | 03:00 | `backup-<time>/` |
| Webmail data (SnappyMail) and `.env` | `parewa backup`, by systemd timer | 03:30 | `webmail/webmail-<time>.enc` |

Both are encrypted before they leave the server, with the key in `secrets/backup_key`. Stalwart uses AES-256-GCM; `parewa backup` uses AES-256-CTR with HMAC-SHA256. Not backed up: `secrets/` and Caddy's certificates (issued again).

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

Set `BACKUP_BUCKET`, `BACKUP_REGION` and `BACKUP_ACCESS_KEY_ID` (and `BACKUP_ENDPOINT` for other providers) in `.env`, then `sudo ./parewa install`.

## Check that it works
```sh
sudo ./parewa backup --now      # back up both now and wait for the result
sudo ./parewa backup --status   # how the last run went
```
`--now` starts Stalwart's backup too, which needs the administrator. It uses `secrets/admin_password`; if you changed the password, it asks, or takes `PAREWA_ADMIN_PASSWORD`. Without a terminal (cron, a script, `ssh host command`) it cannot ask, so once the first password no longer works you [must set `PAREWA_ADMIN_PASSWORD`](#without-a-terminal). Without `--now`, only webmail data and `.env` are uploaded, and Stalwart's last backup is checked.

The daily run fails if Stalwart logged no successful backup in 24 hours (expected on the first night if installed between 03:00 and 03:30 UTC). **Nothing emails you.** A failed `parewa backup` is recorded, and `sudo ./parewa install` and `sudo ./parewa dns` then end with a `WARNING` until a run succeeds. `backup --status` shows the same and exits 1; it also does so if nothing has succeeded for 26 hours, as when the timer stopped, or if no run has happened yet. Stalwart's 03:00 backup is checked by the 03:30 run, so its failure appears after that. Look from time to time, and try a restore. Without systemd, run `sudo ./parewa backup` daily yourself, after 03:00 UTC.

### Without a terminal
`dns` and `backup --now` sign in as the administrator. After you change the first password, or after a restore, put the current one in `PAREWA_ADMIN_PASSWORD`, from your secret store, and pass it through `sudo`:
```sh
sudo --preserve-env=PAREWA_ADMIN_PASSWORD ./parewa backup --now
```
Do not type the password on the command line: it would stay in the shell history. The scheduled backup does not use `--now` and needs no password.

Stalwart checks each backup before uploading it, which needs free disk space about the size of the compressed data.

## Restore
This **replaces** the server's mail and accounts.

On a new server: install Docker, get this repository, run `sudo ./build.sh`, create `.env` with the same settings, point DNS at the server, then:
```sh
sudo ./parewa install
sudo ./parewa restore --key-file /path/to/backup_key
sudo ./parewa dns
```
It asks for the reading credential (or takes `RESTORE_ACCESS_KEY_ID` and `RESTORE_SECRET_ACCESS_KEY`) and for confirmation. It restores the newest complete backup that your key opens, so backups the new server has made with its own key are skipped. If the key is wrong, nothing is replaced.

The mail services are stopped while the data is replaced, and then this server's settings are reapplied. If either part fails or is interrupted, `parewa` tries to start the services again, and prints a `WARNING` with the command to do it if they do not become healthy. If the data was, or may have been, partly replaced, `parewa` says so: fix the error and run `sudo ./parewa restore` again with the same options. It replaces the data again, including mail received in the meantime. `sudo ./parewa install` alone does not bring back webmail data. If only reapplying the settings failed, the data is all restored: run `sudo ./parewa install`. `parewa install` on a configured server warns the same way if it cannot restart mail. A killed process or a power cut gives no warning; check with `sudo docker compose ps`.

- `sudo ./parewa restore --list` shows complete backups; `--backup backup-<time>` picks one.
- `--from <folder>` (with `--key-file`) restores a `backup-<time>` folder you downloaded yourself (mail only).
- `--yes` skips the confirmation.
- Sign in with the **old** passwords. `secrets/admin_password` is removed.
- Mail that was waiting in the queue at backup time is sent again.
- The old `.env` is written to `.env.restored` for comparison.
- Remove the copy of the key from the server afterwards; `secrets/backup_key` now holds it.

## What has been tested
With real Docker on x86-64 and ARM64, [CI](v0.1-testing.md#ci-and-the-test-stand-ins) backs up to an S3 imitation, removes the data and secrets on the same machine, and restores.

On ARM64 without Docker, with the real Stalwart 1.3.2 and a stand-in for `docker compose` (`go test ./cmd/parewa`):

- Backup, removal of all data and secrets, reinstall and restore: the message, account and a webmail file came back.
- Uploads used only `PUT`. A wrong key was refused. A newer backup made with another key was skipped.
- A webmail archive made by the earlier Python script opens.
- A restore whose reinstall fails or is interrupted leaves mail running, or warns when it cannot be started.
- A restore that fails at the database, or fails or is interrupted while unpacking webmail data, says to restore again; running it again brought the webmail file back. These failures are imitated by the stand-in.
- Run by hand against [moto](https://github.com/getmoto/moto), an S3 imitation that checks signatures and permissions: an upload-only key could not list, read or delete; backup and restore worked. Backups made by the earlier Python scripts restored with `parewa`.

Not tested: a real bucket (AWS or other), a second machine, large mailboxes, the 03:00 schedule firing by itself, and the systemd timer.
