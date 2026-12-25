#!/usr/bin/env python3
"""Back up what Stalwart's own backup does not hold, and check that Stalwart's ran.

    sudo ./backup.py         webmail data and .env, encrypted, to the backup bucket (run daily)
    sudo ./backup.py --now   the same, after asking Stalwart to back up mail right now

Stalwart itself uploads mail, accounts and configuration on its own schedule.
See docs/backup.md.
"""
import argparse, hmac, io, os, subprocess, sys, tarfile, tempfile, time

import install
import s3
from install import Failure, ROOT, SECRETS

MAGIC = b"PAREWA1\n"
SUCCESS = "store.data-store-backed-up"


def _keys(key):
    return (hmac.digest(key.encode(), label, "sha256").hex() for label in (b"parewa-encrypt", b"parewa-mac"))


def _openssl(data, passphrase, *args):
    result = subprocess.run(["openssl", "enc", "-aes-256-ctr", "-pbkdf2", "-pass", "env:PAREWA_PASS", *args],
                            input=data, capture_output=True, env=dict(os.environ, PAREWA_PASS=passphrase))
    if result.returncode:
        raise Failure(f"openssl failed: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def encrypt(data, key):
    """AES-256-CTR (openssl), then HMAC-SHA256 over the result."""
    encryption, mac = _keys(key.strip())
    body = MAGIC + _openssl(data, encryption)
    return body + hmac.digest(mac.encode(), body, "sha256")


def decrypt(blob, key):
    encryption, mac = _keys(key.strip())
    body, tag = blob[:-32], blob[-32:]
    if not body.startswith(MAGIC) or not hmac.compare_digest(tag, hmac.digest(mac.encode(), body, "sha256")):
        raise Failure("wrong backup key, or the archive is damaged")
    return _openssl(body[len(MAGIC):], encryption, "-d")


def bucket(settings, access_key, secret_key):
    return s3.Bucket(settings["backup_endpoint"], settings["backup_region"], settings["backup_bucket"],
                     access_key, secret_key)


def archive(stack):
    """A .tar.gz of SnappyMail's data (as a tar) and .env. No secrets from secrets/."""
    webmail = stack("exec", "-T", "snappymail", "tar", "-c", "-C", "/var/lib/snappymail", ".", binary=True).stdout
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as tar:
        for name, data in (("snappymail.tar", webmail), ("env", (ROOT / ".env").read_bytes())):
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.mode = len(data), int(time.time()), 0o600
            tar.addfile(info, io.BytesIO(data))
    return output.getvalue()


def stalwart_backup_now(stack, settings):
    """Creates Stalwart's backup task and waits for it to report success."""
    stalwart = install.admin_client(settings)
    since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    stalwart.run("create", "Task/StoreMaintenance", "--field", "maintenanceType=backup",
                 "--field", 'status={"@type":"Pending","due":"%s"}' % since)
    for _ in range(600):
        if SUCCESS in stack("logs", "--since", since, "stalwart").stdout:
            return
        time.sleep(1)
    raise Failure("Stalwart has not reported a finished backup; see: docker compose logs stalwart")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--now", action="store_true", help="also back up mail now (asks for the admin password "
                        "if the first one no longer works)")
    args = parser.parse_args(argv)
    env = install.read_env(ROOT / ".env")
    settings = install.validate(env)
    if not settings["backup_bucket"]:
        raise Failure("backups are not configured: set BACKUP_BUCKET in .env and run install.py")
    stack = install.Stack(env)
    if args.now:
        stalwart_backup_now(stack, settings)
        print("Mail, accounts and configuration backed up.")
    target = bucket(settings, settings["backup_access_key_id"], (SECRETS / "backup_secret_key").read_text())
    name = f"{settings['backup_prefix']}webmail/webmail-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}.enc"
    target.put(name, encrypt(archive(stack), (SECRETS / "backup_key").read_text()))
    print(f"Webmail data backed up: {name}")
    # Stalwart only logs a failed backup. Failing here makes the systemd unit show it.
    if not args.now and SUCCESS not in stack("logs", "--since", "25h", "stalwart").stdout:
        raise Failure("Stalwart reported no successful mail backup in the last 25 hours "
                      "(expected right after a new install); see: docker compose logs stalwart")


if __name__ == "__main__":
    try:
        main()
    except (Failure, s3.S3Error, OSError) as error:  # OSError: usually no sudo
        sys.exit(f"Error: {error}")
