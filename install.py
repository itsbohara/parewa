#!/usr/bin/env python3
"""Install or reconfigure Parewa Mail. Safe to run again: sudo ./install.py

Settings come from .env (asked for on the first run). Secrets live in secrets/.
Stalwart is configured in recovery mode, where no mail is accepted or sent, with
a `stalwart-cli apply` plan. See docs/install.md.
"""
import argparse, base64, getpass, hashlib, io, json, os, platform, re, secrets, shlex
import shutil, subprocess, sys, tarfile, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SECRETS = ROOT / "secrets"
API = "http://127.0.0.1:8080"
SERVICE_UID = int(os.environ.get("PAREWA_SERVICE_UID", "2000"))  # "stalwart" in the image
# Where compose.yaml mounts secrets/relay_password inside the Stalwart container.
RELAY_SECRET = os.environ.get("PAREWA_RELAY_SECRET_PATH", "/run/secrets/relay_password")
BACKUP_SECRET = os.environ.get("PAREWA_BACKUP_SECRET_PATH", "/run/secrets/backup_secret_key")
BACKUP_KEY = os.environ.get("PAREWA_BACKUP_KEY_PATH", "/run/secrets/backup_key")
BACKUP_KEY_NAME = "parewa-backup"
MARKER = "/var/lib/stalwart/.parewa-applied"
ACME_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory"

CLI_VERSION = "2.0.2"
CLI_SHA256 = {  # from the release's sha256.sum; static (musl) builds
    "x86_64": "71027ee7205085bb88994668fba018866de0620a4185ae758ef25ef405d694d5",
    "aarch64": "66b9129d36288396934a5296b49c595280e91dd1d323100f205e26bc21fbf51c",
}

PROMPTS = {
    "MAIL_DOMAIN": "Mail domain (the part after @)",
    "MAIL_HOSTNAME": "Mail server name (e.g. mail.<domain>)",
    "WEBMAIL_HOSTNAME": "Webmail name (e.g. webmail.<domain>)",
    "ACME_EMAIL": "Contact address for Let's Encrypt",
    "RELAY_PROVIDER": "Outbound relay: ses or smtp",
}


SECRET_VARIABLES = ("RELAY_PASSWORD", "BACKUP_SECRET_ACCESS_KEY", "RESTORE_ACCESS_KEY_ID",
                    "RESTORE_SECRET_ACCESS_KEY", "PAREWA_ADMIN_PASSWORD", "STALWART_TOKEN")


class Failure(Exception):
    pass


# ---------------------------------------------------------------- settings

def read_env(path):
    values = {}
    if path.exists():
        for line in path.read_text().splitlines():
            key, sep, value = line.strip().partition("=")
            if sep and not key.startswith("#"):
                values[key.strip()] = value.strip().strip("\"'")
    return values


def ask(env, key, prompt):
    if not env.get(key):
        if not sys.stdin.isatty():
            raise Failure(f"{key} is not set in .env")
        env[key] = input(f"{prompt}: ").strip()
        return True
    return False


def load_settings(path):
    env = read_env(path)
    added = [key for key, prompt in PROMPTS.items() if ask(env, key, prompt)]
    if env["RELAY_PROVIDER"] == "ses":
        keys = {"SES_REGION": "SES region (e.g. eu-west-1)"}
    elif env["RELAY_PROVIDER"] == "smtp":
        keys = {"RELAY_HOST": "Relay host name", "RELAY_PORT": "Relay port (587 or 465)"}
    else:
        raise Failure("RELAY_PROVIDER must be ses or smtp")
    keys["RELAY_USERNAME"] = "Relay SMTP user name"
    added += [key for key, prompt in keys.items() if ask(env, key, prompt)]
    if "BACKUP_BUCKET" not in env and sys.stdin.isatty():
        env["BACKUP_BUCKET"] = input("S3 bucket for encrypted backups (empty: no backups yet): ").strip()
        added.append("BACKUP_BUCKET")
    if env.get("BACKUP_BUCKET"):
        added += [key for key, prompt in (("BACKUP_REGION", "Bucket region (e.g. eu-west-1)"),
                                          ("BACKUP_ACCESS_KEY_ID", "Upload-only access key ID"))
                  if ask(env, key, prompt)]
    settings = validate(env)  # before saving, so a typo is asked for again
    if added:
        with path.open("a") as f:
            f.write("".join(f"{key}={env[key]}\n" for key in added))
    return env, settings


def validate(env):
    name = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$")
    s = {key.lower(): env.get(key, "").lower() for key in ("MAIL_DOMAIN", "MAIL_HOSTNAME", "WEBMAIL_HOSTNAME")}
    for key, value in s.items():
        if not name.match(value):
            raise Failure(f"{key.upper()} is not a valid domain name: {value!r}")
    if s["mail_hostname"] == s["webmail_hostname"]:
        raise Failure("MAIL_HOSTNAME and WEBMAIL_HOSTNAME must differ")
    s["admin_user"] = env.get("ADMIN_USER") or "admin"
    s["acme_email"] = env.get("ACME_EMAIL", "")
    s["acme_directory"] = env.get("ACME_DIRECTORY") or ACME_DIRECTORY
    if env.get("RELAY_PROVIDER") == "ses":
        region = env.get("SES_REGION", "")
        if not re.match(r"^[a-z]{2}(-[a-z]+)+-\d$", region):
            raise Failure(f"SES_REGION is not a region name: {region!r}")
        host, port = f"email-smtp.{region}.amazonaws.com", env.get("RELAY_PORT") or "587"
    else:
        host, port = env.get("RELAY_HOST", ""), env.get("RELAY_PORT", "")
    if not re.match(r"^[A-Za-z0-9.-]+$", host):
        raise Failure(f"RELAY_HOST is not a host name: {host!r}")
    if not port.isdigit() or not 0 < int(port) < 65536:
        raise Failure(f"RELAY_PORT is not a port: {port!r}")
    mode = env.get("RELAY_TLS") or ("implicit" if port in ("465", "2465") else "starttls")
    if mode not in ("starttls", "implicit"):
        raise Failure("RELAY_TLS must be starttls or implicit; unencrypted relaying is not offered")
    if not env.get("RELAY_USERNAME"):
        raise Failure("RELAY_USERNAME is not set in .env")
    s.update(relay_host=host, relay_port=int(port), relay_implicit=mode == "implicit",
             relay_username=env["RELAY_USERNAME"])
    s.update(validate_backup(env, s["mail_hostname"]))
    return s


def validate_backup(env, hostname):
    bucket = env.get("BACKUP_BUCKET", "")
    if not bucket:
        return {"backup_bucket": ""}
    if not re.match(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", bucket):
        raise Failure(f"BACKUP_BUCKET is not a bucket name: {bucket!r}")
    region = env.get("BACKUP_REGION", "")
    if not re.match(r"^[A-Za-z0-9-]+$", region):
        raise Failure(f"BACKUP_REGION is not a region name: {region!r}")
    endpoint = env.get("BACKUP_ENDPOINT") or f"https://s3.{region}.amazonaws.com"
    if not re.match(r"^(https://[A-Za-z0-9.-]+(:\d+)?|http://(127\.0\.0\.1|localhost)(:\d+)?)/?$", endpoint):
        raise Failure("BACKUP_ENDPOINT must be https://host[:port]")
    prefix = env.get("BACKUP_PREFIX") or f"{hostname}/"
    if not re.match(r"^([A-Za-z0-9._-]+/)+$", prefix):
        raise Failure("BACKUP_PREFIX must end in / and use letters, digits, . _ -")
    if not env.get("BACKUP_ACCESS_KEY_ID"):
        raise Failure("BACKUP_ACCESS_KEY_ID is not set in .env")
    return {"backup_bucket": bucket, "backup_region": region, "backup_endpoint": endpoint.rstrip("/"),
            "backup_prefix": prefix, "backup_access_key_id": env["BACKUP_ACCESS_KEY_ID"]}


# ---------------------------------------------------------------- secrets

def write_secret(path, value, uid=None):
    """Writes in place, so a container that mounts the file sees the new value."""
    if path.exists():
        path.chmod(0o600)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write(value)
    if uid is not None:
        try:
            os.chown(path, uid, uid)
        except PermissionError:
            raise Failure("run the installer with sudo: it gives the relay password to the mail service only")
    path.chmod(0o400)


def relay_password(replace):
    path = SECRETS / "relay_password"
    value = "" if replace or not path.exists() else path.read_text()
    if not value:
        value = os.environ.get("RELAY_PASSWORD", "")
        if not value:
            if not sys.stdin.isatty():
                raise Failure("set RELAY_PASSWORD in the environment for this first run")
            value = getpass.getpass("Relay SMTP password (not shown): ")
        value = value.rstrip("\r\n")
        if not value:
            raise Failure("the relay password is empty")
    write_secret(path, value, SERVICE_UID)
    return value


def backup_secrets(settings, replace):
    """The encryption key (made once) and the bucket's secret key. Both files always exist,
    because compose.yaml mounts them."""
    key_path, secret_path = SECRETS / "backup_key", SECRETS / "backup_secret_key"
    key = key_path.read_text() if key_path.exists() else ""
    key = key or base64.b64encode(secrets.token_bytes(32)).decode()
    write_secret(key_path, key, SERVICE_UID)
    value = "" if replace or not secret_path.exists() else secret_path.read_text()
    if settings["backup_bucket"] and not value:
        value = os.environ.get("BACKUP_SECRET_ACCESS_KEY", "")
        if not value:
            if not sys.stdin.isatty():
                raise Failure("set BACKUP_SECRET_ACCESS_KEY in the environment for this run")
            value = getpass.getpass("Secret access key for backup uploads (not shown): ")
        value = value.strip()
        if not value:
            raise Failure("the backup secret access key is empty")
    write_secret(secret_path, value, SERVICE_UID)
    return key, value


def backup_timer(settings):
    """A daily systemd timer for backup.py (webmail data, and a check on the mail backup)."""
    override = os.environ.get("PAREWA_SYSTEMD_DIR")
    directory = Path(override or "/etc/systemd/system")
    timer = directory / "parewa-backup.timer"
    live = not override and Path("/run/systemd/system").is_dir()
    if not settings["backup_bucket"]:
        if timer.exists():
            if live:
                subprocess.run(["systemctl", "disable", "--now", timer.name], check=False)
            timer.unlink()
            (directory / "parewa-backup.service").unlink(missing_ok=True)
        return
    if not override and not live:
        print("No systemd here: run backup.py daily yourself, after 03:00 UTC.")
        return
    (directory / "parewa-backup.service").write_text(
        "[Unit]\nDescription=Parewa Mail backup\nAfter=docker.service\n\n"
        f'[Service]\nType=oneshot\nExecStart="{sys.executable}" "{ROOT / "backup.py"}"\n')
    timer.write_text("[Unit]\nDescription=Daily Parewa Mail backup\n\n"
                     "[Timer]\nOnCalendar=*-*-* 03:30:00 UTC\nPersistent=true\n\n"
                     "[Install]\nWantedBy=timers.target\n")
    if live:
        for command in (["daemon-reload"], ["enable", "--now", timer.name]):
            if subprocess.run(["systemctl", *command]).returncode:
                raise Failure(f"systemctl {command[0]} failed")


# ---------------------------------------------------------------- tools

class Stack:
    def __init__(self, env):
        self.command = shlex.split(os.environ.get("PAREWA_COMPOSE", "docker compose"))
        self.env = dict(os.environ, **env)
        for key in SECRET_VARIABLES:
            self.env.pop(key, None)

    def __call__(self, *args, recovery=None, check=True, data=None, binary=False):
        command, env = [*self.command, "-f", str(ROOT / "compose.yaml")], self.env
        if recovery:
            command += ["-f", str(ROOT / "compose.recovery.yaml")]
            env = dict(env, PAREWA_RECOVERY_PASSWORD=recovery)
        result = subprocess.run([*command, *args], env=env, input=data, text=not binary, capture_output=True)
        if check and result.returncode:
            error = result.stderr.decode(errors="replace") if binary else result.stderr
            raise Failure(f"docker compose {' '.join(args)} failed:\n{error.strip()}")
        return result


def cli_binary():
    if os.environ.get("PAREWA_CLI"):
        return os.environ["PAREWA_CLI"]
    arch = {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}.get(platform.machine())
    if not arch:
        raise Failure(f"unsupported processor: {platform.machine()}")
    target = ROOT / ".cache" / f"stalwart-cli-{CLI_VERSION}-{arch}"
    if not target.exists():
        url = (f"https://github.com/stalwartlabs/cli/releases/download/v{CLI_VERSION}/"
               f"stalwart-cli-{arch}-unknown-linux-musl.tar.xz")
        print(f"Downloading stalwart-cli {CLI_VERSION}")
        with urllib.request.urlopen(url, timeout=60) as response:
            archive = response.read()
        if hashlib.sha256(archive).hexdigest() != CLI_SHA256[arch]:
            raise Failure("stalwart-cli download does not match its pinned checksum")
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            member = next(m for m in tar if m.isfile() and m.name.rsplit("/", 1)[-1] == "stalwart-cli")
            binary = tar.extractfile(member).read()
        target.parent.mkdir(exist_ok=True)
        partial = target.with_suffix(".partial")
        partial.write_bytes(binary)
        partial.chmod(0o755)
        partial.rename(target)
    return str(target)


class Stalwart:
    """stalwart-cli against the recovery listener. The password never goes on a command line."""

    def __init__(self, binary, password, user="admin"):
        self.binary = binary
        self.env = dict(os.environ, STALWART_URL=API, STALWART_USER="admin", STALWART_PASSWORD=password)
        self.env["STALWART_USER"] = user
        for key in SECRET_VARIABLES:
            self.env.pop(key, None)

    def run(self, *args, data=None):
        result = subprocess.run([self.binary, *args], env=self.env, input=data, text=True, capture_output=True)
        if result.returncode:
            raise Failure(f"stalwart-cli {args[0]} failed:\n{(result.stdout + result.stderr).strip()}")
        return result.stdout

    def query(self, kind, fields, *where):
        args = ["query", kind, "--json", "--fields", fields]
        for condition in where:
            args += ["--where", condition]
        return [json.loads(line) for line in self.run(*args).splitlines() if line.startswith("{")]

    def get(self, *args):
        return json.loads(self.run("get", *args, "--json"))

    def wait(self, seconds=120):
        deadline = time.monotonic() + seconds
        while True:
            try:
                with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(
                        API + "/healthz/live", timeout=3):
                    return
            except OSError:
                if time.monotonic() > deadline:
                    raise Failure("Stalwart did not start; see: docker compose logs stalwart")
                time.sleep(1)


def admin_client(settings):
    """Signs in to the running server as its administrator, for check_dns.py and backup.py."""
    user = f"{settings['admin_user']}@{settings['mail_domain']}"
    path = SECRETS / "admin_password"
    passwords = [os.environ.get("PAREWA_ADMIN_PASSWORD"), path.read_text() if path.exists() else None]
    binary = cli_binary()
    for password in filter(None, passwords):
        client = Stalwart(binary, password, user)
        try:
            client.query("Domain", "id")
            return client
        except Failure:
            pass
    if not sys.stdin.isatty():
        raise Failure("could not sign in as the administrator; set PAREWA_ADMIN_PASSWORD")
    client = Stalwart(binary, getpass.getpass(f"Password of {user} (not shown): "), user)
    client.query("Domain", "id")
    return client


# ---------------------------------------------------------------- configuration

def upsert(kind, match, values):
    return {"@type": "upsert", "object": kind, "matchOn": match, "value": values}


def update(kind, values):
    return {"@type": "update", "object": kind, "value": values}


def backup_plan(s, key_id):
    """Stalwart's own backup: encrypted, uploaded with s3:PutObject only."""
    if not s["backup_bucket"]:
        # Turn off what an earlier run set up; leave other people's settings alone.
        return [update("DataRetention", {"backupTarget": {"@type": "Disabled"}})] if key_id else []
    plan = []
    if not key_id:
        plan.append({"@type": "create", "object": "SymmetricKey", "value": {"parewa-backup-key": {
            "description": BACKUP_KEY_NAME, "key": {"@type": "File", "filePath": BACKUP_KEY}}}})
    target = {"@type": "S3", "bucket": s["backup_bucket"], "keyPrefix": s["backup_prefix"],
              "region": {"@type": "Custom", "url": s["backup_endpoint"], "region": s["backup_region"]},
              "accessKeyId": {"@type": "Value", "value": s["backup_access_key_id"]},
              "secretKey": {"@type": "File", "filePath": BACKUP_SECRET}, "allowInvalidCerts": False}
    plan.append(update("DataRetention", {
        "backupTarget": target, "backupEncryptionKey": key_id or "#parewa-backup-key",
        "backupSchedule": {"@type": "Daily", "hour": 3, "minute": 0}, "backupVerify": "full"}))
    return plan


def build_plan(s, domain_id=None, acme_id=None, admin_password=None, key_id=None):
    """The desired state. Objects the admin may have edited are only created if absent."""
    plan = []
    if not acme_id:
        plan.append({"@type": "create", "object": "AcmeProvider", "value": {"parewa-acme": {
            "description": "parewa", "directory": s["acme_directory"], "challengeType": "Http01",
            "contact": {s["acme_email"]: True}}}})
    else:
        plan.append({"@type": "update", "object": "AcmeProvider", "id": acme_id,
                     "value": {"contact": {s["acme_email"]: True}}})
    certificate = {"@type": "Automatic", "acmeProviderId": acme_id or "#parewa-acme",
                   "subjectAlternativeNames": {s["mail_hostname"]: True}}
    domain = {"name": s["mail_domain"], "certificateManagement": certificate}
    if not domain_id:
        domain.update(dkimManagement={"@type": "Automatic"}, dnsManagement={"@type": "Manual"})
    plan.append(upsert("Domain", ["name"], {"parewa-domain": domain}))
    if admin_password:
        plan.append({"@type": "create", "object": "Account", "value": {"parewa-admin": {
            "@type": "User", "name": s["admin_user"], "domainId": domain_id or "#parewa-domain",
            "roles": {"@type": "Admin"},
            "credentials": {"0": {"@type": "Password", "secret": admin_password}}}}})

    auth = {"@type": "Basic", "username": s["relay_username"],
            "secret": {"@type": "File", "filePath": RELAY_SECRET}}
    plan += [
        upsert("Tracer", ["@type"], {"parewa-log": {"@type": "Stdout", "enable": True,
                                                    "level": "info", "ansi": False}}),
        update("SystemSettings", {"defaultHostname": s["mail_hostname"],
                                  "defaultDomainId": domain_id or "#parewa-domain"}),
        update("Http", {"clientIpSource": "xForwardedFor"}),
        # Webmail signs in from one address for everyone, so a ban must not be permanent.
        update("Security", {"authBanPeriod": 3600000}),
        update("Encryption", {"atRestEnable": False}),
        # DANE and MTA-STS describe a recipient's MX hosts, not a relay.
        upsert("MtaTlsStrategy", ["name"], {"parewa-tls": {
            "name": "relay", "startTls": "require", "allowInvalidCerts": False,
            "dane": "disable", "mtaSts": "disable"}}),
        upsert("MtaRoute", ["name"], {
            "parewa-local": {"@type": "Local", "name": "local"},
            "parewa-relay": {"@type": "Relay", "name": "relay", "protocol": "smtp",
                             "host": s["relay_host"], "port": s["relay_port"],
                             "implicitTls": s["relay_implicit"], "allowInvalidCerts": False,
                             "auth": auth}}),
        # The TLS expression is a constant: the stock one retries a TLS failure
        # with certificate checking off, which would hand over the relay password.
        update("MtaOutboundStrategy", {
            "route": {"match": {"0": {"if": "is_local_domain(rcpt_domain)", "then": "'local'"}},
                      "else": "'relay'"},
            "tls": {"match": {}, "else": "'relay'"}}),
    ]
    return plan + backup_plan(s, key_id)


def verify(stalwart, settings):
    """Reads the safety settings back before mail services start."""
    tls = stalwart.get("MtaOutboundStrategy")["tls"]
    if tls.get("match") or tls.get("else") != "'relay'":
        raise Failure("outbound TLS strategy was not applied")
    if stalwart.get("Encryption")["atRestEnable"] is not False:
        raise Failure("encryption at rest is still enabled")
    for kind, name in (("MtaTlsStrategy", "relay"), ("MtaRoute", "relay")):
        found = stalwart.query(kind, "id", f"name={name}")
        if len(found) != 1 or stalwart.get(kind, found[0]["id"]).get("allowInvalidCerts") is not False:
            raise Failure(f"{kind} {name} does not enforce certificate checking")
    if settings["backup_bucket"]:
        retention = stalwart.get("DataRetention")
        if retention["backupTarget"]["@type"] != "S3" or not retention.get("backupEncryptionKey"):
            raise Failure("encrypted backups were not configured")


def configure(stack, settings, marker, installed):
    """Applies the plan in recovery mode, then starts the normal stack."""
    stalwart = Stalwart(cli_binary(), secrets.token_urlsafe(32))
    recovery = stalwart.env["STALWART_PASSWORD"]
    try:
        print("Starting Stalwart in recovery mode (mail is paused)")
        stack("up", "-d", "--no-deps", "stalwart", recovery=recovery)
        stalwart.wait()
        domains = stalwart.query("Domain", "id", f"name={settings['mail_domain']}")
        domain_id = domains[0]["id"] if domains else None
        # A provider's directory cannot be changed, so another directory gets its own.
        providers = stalwart.query("AcmeProvider", "id,description,directory")
        acme_id = next((p["id"] for p in providers if p.get("description") == "parewa"
                        and p.get("directory") == settings["acme_directory"]), None)
        password = None
        if not domain_id or not stalwart.query(
                "Account", "id", f"name={settings['admin_user']}", f"domainId={domain_id}"):
            path = SECRETS / "admin_password"
            if not path.exists():
                write_secret(path, base64.b32encode(secrets.token_bytes(15)).decode().lower())
            password = path.read_text()
        keys = stalwart.query("SymmetricKey", "id,description")
        key_id = next((k["id"] for k in keys if k.get("description") == BACKUP_KEY_NAME), None)
        print("Applying configuration")
        plan = build_plan(settings, domain_id, acme_id, password, key_id)
        stalwart.run("apply", "--stdin", "--quiet", data="".join(json.dumps(p) + "\n" for p in plan))
        verify(stalwart, settings)
    except BaseException:
        # Never leave recovery mode on. A server that was never configured stays
        # stopped; one that was goes back to serving mail.
        stack("rm", "--stop", "--force", "stalwart", check=False)
        if installed:
            stack("up", "-d", check=False)
        raise
    print("Starting the mail services")
    stack("up", "-d", "--wait")
    stack("exec", "-T", "stalwart", "sh", "-c", f"cat > {MARKER}", data=marker)


def configure_webmail(stack, s):
    """Points SnappyMail at Stalwart for the mail domain, with certificate checking."""
    directory = "/var/lib/snappymail/_data_/_default_/domains"
    path = f"{directory}/{s['mail_domain']}.json"
    current = stack("exec", "-T", "snappymail", "cat", path, check=False)
    try:
        if json.loads(current.stdout)["IMAP"]["host"] == s["mail_hostname"]:
            return
    except (ValueError, KeyError, TypeError):
        pass
    ssl = {"verify_peer": True, "verify_peer_name": True, "allow_self_signed": False, "SNI_enabled": True}
    server = {"host": s["mail_hostname"], "type": 1, "shortLogin": False, "lowerLogin": True, "ssl": ssl}
    domain = {"IMAP": dict(server, port=993),
              "SMTP": dict(server, port=465, useAuth=True, setSender=False, usePhpMail=False),
              "Sieve": dict(server, port=4190, type=0, enabled=False), "whiteList": ""}
    stack("exec", "-T", "-u", "www-data", "snappymail", "sh", "-c",
          f"mkdir -p {directory} && cat > {shlex.quote(path)}", data=json.dumps(domain, indent=4))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--new-relay-password", action="store_true",
                        help="replace the stored relay password (RELAY_PASSWORD, or asked)")
    parser.add_argument("--new-backup-secret", action="store_true",
                        help="replace the stored bucket secret key (BACKUP_SECRET_ACCESS_KEY, or asked)")
    parser.add_argument("--force", action="store_true", help="reapply even if nothing changed")
    args = parser.parse_args(argv)
    if not shutil.which(shlex.split(os.environ.get("PAREWA_COMPOSE", "docker"))[0]):
        raise Failure("Docker Engine with the Compose plugin is required: https://docs.docker.com/engine/install/")
    env, settings = load_settings(ROOT / ".env")
    SECRETS.mkdir(mode=0o700, exist_ok=True)
    SECRETS.chmod(0o700)
    password = relay_password(args.new_relay_password)
    backup = backup_secrets(settings, args.new_backup_secret)
    for path in ("config/stalwart/config.json", "config/caddy/Caddyfile"):
        (ROOT / path).chmod(0o644)  # read by unprivileged containers

    stack = Stack(env)
    stack("version")
    marker = hashlib.sha256(json.dumps(
        [settings, password, backup, Path(__file__).read_text()], sort_keys=True).encode()).hexdigest()
    state = SECRETS / "applied"
    current = not args.force and state.exists() and state.read_text() == marker
    if current:
        stack("up", "-d", "--wait")
        # The data volume has its own copy, so a recreated volume is configured again.
        current = stack("exec", "-T", "stalwart", "cat", MARKER, check=False).stdout == marker
    if current:
        print("Already configured; nothing to change.")
    else:
        installed = state.exists()  # written by an earlier successful run
        if installed:
            state.write_text("")  # an interrupted run is applied again next time
        configure(stack, settings, marker, installed)
    configure_webmail(stack, settings)
    state.write_text(marker)
    backup_timer(settings)

    print(f"""
Webmail:  https://{settings['webmail_hostname']}
Admin:    https://{settings['mail_hostname']}/admin
User:     {settings['admin_user']}@{settings['mail_domain']}""")
    if (SECRETS / "admin_password").exists():
        print(f"Password: sudo cat {SECRETS / 'admin_password'}   (first password; change it after signing in)")
    print(f"DNS A records for {settings['mail_hostname']} and {settings['webmail_hostname']} "
          "must point here before certificates can be issued.\nAll DNS records: sudo ./check_dns.py")
    if settings["backup_bucket"]:
        print(f"Backups: daily. COPY {SECRETS / 'backup_key'} OFF THIS SERVER NOW: "
              "without it no backup can be restored.")
    else:
        print("Backups are OFF: set BACKUP_BUCKET in .env (docs/backup.md) and run this again.")


if __name__ == "__main__":
    try:
        main()
    except Failure as error:
        sys.exit(f"Error: {error}")
    except KeyboardInterrupt:
        sys.exit(130)
