"""Runs install.py against a real Stalwart and stalwart-cli, without Docker.

Needs openssl, the Stalwart 1.3.2 and stalwart-cli 2.0.2 programs for this
machine, Pebble (a small ACME test server), and free ports 25, 143-995, 8080:
    STALWART=/path/stalwart STALWART_CLI=/path/stalwart-cli PEBBLE=/path/pebble \
        python3 tests/test_install.py
Skipped when those variables are not set.
"""
import json, os, shutil, smtplib, socket, socketserver, ssl, stat, subprocess, sys, tempfile
import threading, time, unittest, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STALWART, CLI, PEBBLE = (os.environ.get(k) for k in ("STALWART", "STALWART_CLI", "PEBBLE"))
PASSWORD = "dummy-relay-password"


class Relay(socketserver.ThreadingTCPServer):
    """A relay that accepts anything and records what reaches it."""
    daemon_threads, allow_reuse_address = True, True

    def __init__(self, cert, key, starttls=True):
        super().__init__(("127.0.0.1", 0), RelaySession)
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(cert, key)
        self.starttls, self.lines = starttls, []
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def saw(self, word):
        return any(word in line for line in self.lines)


class RelaySession(socketserver.BaseRequestHandler):
    def handle(self):
        sock, tls = self.request, False
        stream = sock.makefile("rb")
        send = lambda text: sock.sendall((text + "\r\n").encode())
        try:
            send("220 relay")
            while line := stream.readline().decode(errors="replace").strip():
                command = line.split()[0].upper()
                self.server.lines.append(line)
                if command == "EHLO":
                    offer = "250-STARTTLS\r\n" if self.server.starttls and not tls else ""
                    send("250-relay\r\n" + offer + "250 AUTH PLAIN")
                elif command == "STARTTLS":
                    send("220 go")
                    sock = self.server.context.wrap_socket(sock, server_side=True)
                    stream, tls = sock.makefile("rb"), True
                elif command == "AUTH":
                    send("235 ok")
                elif command == "DATA":
                    send("354 go")
                    while stream.readline().rstrip(b"\r\n") not in (b".", b""):
                        pass
                    self.server.lines.append("DELIVERED")
                    send("250 ok")
                else:
                    send("250 ok")
        except OSError:
            pass  # the client refused our certificate


def openssl(*args):
    subprocess.run(["openssl", *args], check=True, capture_output=True)


def certificates(tmp):
    """A trusted CA with a localhost certificate, and a self-signed one."""
    san = "subjectAltName=DNS:localhost,IP:127.0.0.1"
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Test CA",
            "-keyout", f"{tmp}/ca.key", "-out", f"{tmp}/ca.pem")
    openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
            "-keyout", f"{tmp}/good.key", "-out", f"{tmp}/good.csr")
    Path(tmp, "ext").write_text(f"{san}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n")
    openssl("x509", "-req", "-in", f"{tmp}/good.csr", "-CA", f"{tmp}/ca.pem", "-CAkey", f"{tmp}/ca.key",
            "-CAcreateserial", "-days", "2", "-extfile", f"{tmp}/ext", "-out", f"{tmp}/good.pem")
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
            "-addext", san, "-addext", "basicConstraints=critical,CA:FALSE",
            "-keyout", f"{tmp}/self.key", "-out", f"{tmp}/self.pem")


class Harness(unittest.TestCase):
    """A copy of the project with a fake Docker, a test CA and relays."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        tmp = Path(cls.tmp)
        certificates(tmp)
        cls.project = tmp / "project"
        shutil.copytree(ROOT, cls.project, ignore=shutil.ignore_patterns(".git", ".env", "secrets", ".cache"))
        cls.fake = tmp / "fake"
        (cls.fake / "var/lib/stalwart").mkdir(parents=True)
        (cls.fake / "var/lib/snappymail").mkdir(parents=True)
        (cls.fake / "config.json").write_text(json.dumps({"@type": "RocksDb", "path": f"{cls.fake}/db/"}))

        # Pebble, so that creating the ACME account needs no internet.
        pebble_config = {"pebble": {"listenAddress": "127.0.0.1:14000", "managementListenAddress": "127.0.0.1:15000",
                                    "certificate": f"{tmp}/good.pem", "privateKey": f"{tmp}/good.key",
                                    "httpPort": 5002, "tlsPort": 5001}}
        (tmp / "pebble.json").write_text(json.dumps(pebble_config))
        cls.pebble = subprocess.Popen([PEBBLE, "-config", f"{tmp}/pebble.json"],
                                      env=dict(os.environ, PEBBLE_WFE_NONCEREJECT="0"),
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        cls.good = Relay(f"{tmp}/good.pem", f"{tmp}/good.key")
        cls.bad = Relay(f"{tmp}/self.pem", f"{tmp}/self.key")
        cls.plain = Relay(f"{tmp}/good.pem", f"{tmp}/good.key", starttls=False)

        cls.env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}
        cls.env.update(
            PAREWA_COMPOSE=f"{sys.executable} {cls.project}/tests/fake_compose.py",
            PAREWA_CLI=CLI, STALWART=STALWART, FAKE_DIR=str(cls.fake),
            PAREWA_SERVICE_UID=str(os.getuid()),
            PAREWA_RELAY_SECRET_PATH=f"{cls.project}/secrets/relay_password",
            PAREWA_BACKUP_SECRET_PATH=f"{cls.project}/secrets/backup_secret_key",
            PAREWA_BACKUP_KEY_PATH=f"{cls.project}/secrets/backup_key",
            PAREWA_SYSTEMD_DIR=str(tmp),
            SSL_CERT_FILE=f"{tmp}/ca.pem", RELAY_PASSWORD=PASSWORD)
        cls.settings(cls.good)

    @classmethod
    def settings(cls, relay):
        (cls.project / ".env").write_text(
            "MAIL_DOMAIN=example.test\nMAIL_HOSTNAME=mail.example.test\n"
            "WEBMAIL_HOSTNAME=webmail.example.test\nACME_EMAIL=admin@example.test\n"
            "ACME_DIRECTORY=https://localhost:14000/dir\nRELAY_PROVIDER=smtp\n"
            f"RELAY_HOST=localhost\nRELAY_PORT={relay.server_address[1]}\nRELAY_USERNAME=relayuser\n")

    @classmethod
    def tearDownClass(cls):
        subprocess.run([sys.executable, str(cls.project / "tests/fake_compose.py"), "rm"], env=cls.env)
        cls.pebble.kill()
        cls.pebble.wait()
        for relay in (cls.good, cls.bad, cls.plain):
            relay.shutdown()
            relay.server_close()
        shutil.rmtree(cls.tmp)

    def install(self, *args, **env):
        return subprocess.run([sys.executable, str(self.project / "install.py"), *args],
                              env=dict(self.env, **env), capture_output=True, text=True, timeout=300,
                              stdin=subprocess.DEVNULL)

    def admin(self):
        return (self.project / "secrets/admin_password").read_text()

    def cli(self, *args):
        env = dict(self.env, STALWART_URL="http://127.0.0.1:8080", STALWART_USER="admin@example.test",
                   STALWART_PASSWORD=self.admin())
        return subprocess.run([CLI, *args], env=env, capture_output=True, text=True, check=True).stdout

    def ids(self, kind):
        out = self.cli("query", kind, "--json", "--fields", "id")
        return sorted(json.loads(line)["id"] for line in out.splitlines() if line.startswith("{"))

    def snapshot(self):
        kinds = ("Domain", "Account", "MtaRoute", "MtaTlsStrategy", "AcmeProvider", "DkimSignature", "Tracer")
        return {kind: self.ids(kind) for kind in kinds}

    def calls(self):
        return (self.fake / "calls.log").read_text().splitlines()

    def send(self, to):
        context = ssl._create_unverified_context()  # no public certificate in this test
        with smtplib.SMTP_SSL("127.0.0.1", 465, context=context, timeout=20) as smtp:
            smtp.login("admin@example.test", self.admin())
            smtp.sendmail("admin@example.test", [to], f"To: {to}\r\nSubject: test\r\n\r\nhello\r\n")

    def retry(self):
        for queued in self.ids("QueuedMessage"):
            self.cli("update", "QueuedMessage", queued, "--field",
                     "nextRetry=" + time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))

    def until(self, condition, what):
        for _ in range(150):
            if condition():
                return
            time.sleep(0.1)
        self.fail(f"timed out waiting for {what}\n" + (self.fake / "stalwart.log").read_text()[-3000:])


@unittest.skipUnless(STALWART and CLI and PEBBLE, "set STALWART, STALWART_CLI and PEBBLE")
class Install(Harness):
    """One installation, exercised in order (test_1, test_2, ...)."""

    def test_1_first_install(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(PASSWORD, result.stdout + result.stderr + (self.fake / "calls.log").read_text())
        self.assertNotIn(PASSWORD, (self.project / ".env").read_text())
        secrets = self.project / "secrets"
        self.assertEqual(stat.S_IMODE(secrets.stat().st_mode), 0o700)
        for name in ("relay_password", "admin_password"):
            self.assertEqual(stat.S_IMODE((secrets / name).stat().st_mode), 0o400, name)
        self.assertEqual((self.fake / "stalwart.mode").read_text(), "normal")
        self.assertIn('"atRestEnable":false', self.cli("get", "Encryption", "--json"))
        webmail = json.loads(
            (self.fake / "var/lib/snappymail/_data_/_default_/domains/example.test.json").read_text())
        for protocol in ("IMAP", "SMTP"):
            self.assertIs(webmail[protocol]["ssl"]["verify_peer"], True)

    def test_2_second_run_changes_nothing(self):
        before, password, calls = self.snapshot(), self.admin(), len(self.calls())
        result = self.install(RELAY_PASSWORD="ignored-without-the-flag")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("nothing to change", result.stdout)
        self.assertFalse([c for c in self.calls()[calls:] if c.startswith(("recovery", "rm"))])
        self.assertEqual((self.snapshot(), self.admin()), (before, password))
        self.assertEqual((self.project / "secrets/relay_password").read_text(), PASSWORD)

    def test_3_forced_reapply_duplicates_nothing(self):
        before, password = self.snapshot(), self.admin()
        result = self.install("--force")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.snapshot(), self.admin()), (before, password))

    def test_4_verified_relay_delivers(self):
        self.send("one@remote.test")
        self.until(lambda: self.good.saw("DELIVERED"), "delivery")
        self.assertTrue(self.good.saw("AUTH PLAIN"))

    def send_through(self, relay):
        self.settings(relay)
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.send("two@remote.test")
        self.until(lambda: relay.saw("EHLO"), "the first attempt")

    def assert_nothing_sent(self, relay):
        self.assertFalse(relay.saw("AUTH"), relay.lines)
        self.assertFalse(relay.saw("MAIL FROM"), relay.lines)
        self.assertFalse(relay.saw("DELIVERED"), relay.lines)

    def test_5_invalid_certificate_stops_delivery_on_retries_too(self):
        self.send_through(self.bad)
        # The stock Stalwart setting stops checking certificates on a retry.
        for attempt in (2, 3):
            time.sleep(1)
            self.retry()
            self.until(lambda: sum(l.startswith("EHLO") for l in self.bad.lines) >= attempt,
                       f"attempt {attempt}")
        time.sleep(1)
        self.assert_nothing_sent(self.bad)
        self.assertTrue(self.ids("QueuedMessage"), "the message should wait, not be dropped")

    def test_6_relay_without_starttls_gets_no_password_or_mail(self):
        # Stalwart bounces this one to the sender instead of retrying.
        self.send_through(self.plain)
        time.sleep(3)
        self.assert_nothing_sent(self.plain)

    def test_7_another_acme_directory_gets_its_own_provider(self):
        before = self.ids("AcmeProvider")
        env = self.project / ".env"
        env.write_text(env.read_text().replace("localhost:14000", "127.0.0.1:14000"))
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(self.ids("AcmeProvider")), len(before) + 1)

    def test_8_failed_apply_leaves_no_recovery_mode(self):
        result = self.install("--force", PAREWA_CLI=shutil.which("false"))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.fake / "stalwart.mode").read_text(), "normal")
        self.assertEqual((self.project / "secrets/applied").read_text(), "")


class Settings(unittest.TestCase):
    def test_relay_settings(self):
        sys.path.insert(0, str(ROOT))
        import install
        base = {"MAIL_DOMAIN": "example.com", "MAIL_HOSTNAME": "mail.example.com",
                "WEBMAIL_HOSTNAME": "webmail.example.com", "RELAY_USERNAME": "user"}
        ses = install.validate(dict(base, RELAY_PROVIDER="ses", SES_REGION="eu-west-1"))
        self.assertEqual((ses["relay_host"], ses["relay_port"], ses["relay_implicit"]),
                         ("email-smtp.eu-west-1.amazonaws.com", 587, False))
        smtp = dict(base, RELAY_PROVIDER="smtp", RELAY_HOST="smtp.example.net", RELAY_PORT="465")
        self.assertIs(install.validate(smtp)["relay_implicit"], True)
        for bad in ({"RELAY_TLS": "none"}, {"RELAY_HOST": ""}, {"RELAY_PORT": "99999"},
                    {"WEBMAIL_HOSTNAME": "mail.example.com"}):
            with self.assertRaises(install.Failure, msg=bad):
                install.validate(dict(smtp, **bad))


if __name__ == "__main__":
    unittest.main()
