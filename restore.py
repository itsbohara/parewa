#!/usr/bin/env python3
"""Restore mail, accounts, configuration and webmail data from a backup.

    sudo ./restore.py --key-file /path/to/your/copy/of/backup_key

Run install.py on this server first. Reading the bucket needs credentials that
can list and download (RESTORE_ACCESS_KEY_ID and RESTORE_SECRET_ACCESS_KEY, or
asked). They are not stored. See docs/backup.md.
"""
import argparse, base64, getpass, io, os, re, shutil, sys, tarfile
from pathlib import Path

import backup
import install
import s3
from install import Failure, ROOT, SECRETS, SERVICE_UID

NAME = re.compile(r"^backup-\d{8}T\d{6}Z$")
WRONG_KEY = "does not match the key"


def credential(name, prompt, hidden=False):
    value = os.environ.get(name, "")
    if not value:
        if not sys.stdin.isatty():
            raise Failure(f"set {name}")
        value = (getpass.getpass if hidden else input)(f"{prompt}: ")
    return value.strip()


def complete_backups(keys, prefix):
    """Backup names that have a manifest (it is written last), newest first."""
    pattern = re.compile(re.escape(prefix) + r"(backup-\d{8}T\d{6}Z)/manifest\.json$")
    return sorted((m[1] for k in keys if (m := pattern.match(k))), reverse=True)


def download(bucket, keys, prefix, name, staging):
    for key in keys:
        if key.startswith(f"{prefix}{name}/"):
            relative = Path(key[len(prefix):])
            if ".." in relative.parts or relative.is_absolute():
                raise Failure(f"unsafe object name in the bucket: {key}")
            target = staging / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(bucket.get(key))
    return staging / name


def webmail_archive(bucket, keys, prefix, key):
    for name in sorted((k for k in keys if k.startswith(f"{prefix}webmail/")), reverse=True):
        try:
            data = backup.decrypt(bucket.get(name), key)
        except Failure:
            continue  # made with another server's key
        with tarfile.open(fileobj=io.BytesIO(data)) as tar:
            return name, {m.name: tar.extractfile(m).read() for m in tar if m.isfile()}
    return None, None


def restore_database(stack, folder, key_file):
    """Stalwart's own restore. It checks the key and every chunk before replacing anything."""
    for path in [folder, *folder.rglob("*")]:  # read by the unprivileged container; all encrypted
        path.chmod(0o755 if path.is_dir() else 0o644)
    return stack("run", "--rm", "--no-deps", "-T",
                 "-v", f"{folder}:/restore/{folder.name}:ro", "-v", f"{key_file}:/restore-key:ro",
                 "stalwart", "--config", "/etc/stalwart/config.json",
                 "--restore-backup", f"/restore/{folder.name}", "--backup-key-file", "/restore-key",
                 "--force", check=False)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--key-file", help="your off-server copy of secrets/backup_key")
    parser.add_argument("--backup", help="restore this backup (default: the newest this key opens)")
    parser.add_argument("--from", dest="source", type=Path,
                        help="a backup folder already downloaded, instead of the bucket (mail only)")
    parser.add_argument("--list", action="store_true", help="list complete backups and stop")
    parser.add_argument("--yes", action="store_true", help="do not ask before replacing this server's data")
    args = parser.parse_args(argv)

    if not args.list and not (SECRETS / "applied").exists():
        raise Failure("run sudo ./install.py on this server first (and use sudo here)")
    env = install.read_env(ROOT / ".env")
    settings = install.validate(env)
    bucket, keys, prefix = None, [], settings["backup_prefix"]
    if not args.source:
        if not settings["backup_bucket"]:
            raise Failure("set the BACKUP_* settings in .env and run install.py, or use --from")
        bucket = backup.bucket(settings, credential("RESTORE_ACCESS_KEY_ID", "Access key ID that can read"),
                               credential("RESTORE_SECRET_ACCESS_KEY", "Its secret key (not shown)", True))
        keys = bucket.list(prefix)
    if args.list:
        print("\n".join(complete_backups(keys, prefix)) or "No complete backup found.")
        return
    if not args.key_file:
        raise Failure("--key-file is required")
    key = Path(args.key_file).read_text().strip()
    try:
        if len(base64.b64decode(key, validate=True)) != 32:
            raise ValueError
    except ValueError:
        raise Failure("the key file does not hold a backup key (32 bytes, base64)")

    if args.source:
        names = [args.source.resolve().name]
    else:
        names = complete_backups(keys, prefix)
        if args.backup:
            names = [n for n in names if n == args.backup]
        if not names:
            raise Failure(f"no complete backup found under {prefix}")
    if not args.yes:
        if not sys.stdin.isatty() or input("This REPLACES all mail and accounts on this server. "
                                           "Type restore to continue: ") != "restore":
            raise Failure("not confirmed; nothing was changed")

    stack = install.Stack(env)
    staging = ROOT / ".cache" / "restore"
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    key_file = SECRETS / "restore_key"
    try:
        archive_name, webmail = (None, None) if args.source else webmail_archive(bucket, keys, prefix, key)
        install.write_secret(key_file, key, SERVICE_UID)
        stack("stop", "stalwart", "snappymail")
        try:
            for name in names:
                if args.source:
                    folder = staging / name
                    shutil.copytree(args.source, folder)
                else:
                    print(f"Downloading {name}")
                    folder = download(bucket, keys, prefix, name, staging)
                result = restore_database(stack, folder, key_file)
                if not result.returncode:
                    print(f"Restored mail, accounts and configuration from {name}")
                    # The restored configuration names this file, so put the old key in it now.
                    install.write_secret(SECRETS / "backup_key", key, SERVICE_UID)
                    (SECRETS / "admin_password").unlink(missing_ok=True)  # the old server's applies
                    break
                if WRONG_KEY not in result.stdout + result.stderr:
                    raise Failure(f"restoring {name} failed:\n{(result.stdout + result.stderr).strip()}")
                print(f"{name} was made with another key; trying an older one")
            else:
                raise Failure("this key opens none of the backups; nothing was changed")
            if webmail:
                stack("run", "--rm", "--no-deps", "-T", "--entrypoint", "tar", "snappymail",
                      "-x", "-C", "/var/lib/snappymail", data=webmail["snappymail.tar"], binary=True)
                (ROOT / ".env.restored").write_bytes(webmail["env"])
                print(f"Restored webmail data from {archive_name}; the old .env is in .env.restored")
            else:
                print("WARNING: webmail data was NOT restored: no webmail archive in the bucket "
                      "could be opened with this key.")
        except BaseException:
            stack("up", "-d", check=False)
            raise
    finally:
        key_file.unlink(missing_ok=True)
        shutil.rmtree(staging, ignore_errors=True)

    print("Reapplying this server's settings")
    install.main(["--force"])
    print("Sign in with the passwords from the old server. Mail that was queued when the backup "
          "was taken will be sent again.")


if __name__ == "__main__":
    try:
        main()
    except (Failure, s3.S3Error, OSError) as error:
        sys.exit(f"Error: {error}")
    except KeyboardInterrupt:
        sys.exit(130)
