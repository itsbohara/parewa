"""Checks of the Compose file and the Caddy routing, without starting containers.

Needs Docker Compose, caddy and openssl. Override the commands with
COMPOSE="docker-compose" CADDY=/path/to/caddy. Run:
    python3 tests/test_stack.py
"""
import http.client, json, os, shlex, socket, ssl, subprocess, tempfile, threading, time, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COMPOSE = shlex.split(os.environ.get("COMPOSE", "docker compose"))
CADDY = os.environ.get("CADDY", "caddy")
MAIL, WEB = "mail.example.com", "webmail.example.com"


def compose(env_file):
    env = {k: v for k, v in os.environ.items()
           if k not in ("MAIL_HOSTNAME", "WEBMAIL_HOSTNAME", "ACME_EMAIL")}
    return subprocess.run(
        [*COMPOSE, "-f", str(ROOT / "compose.yaml"), "--env-file", str(env_file),
         "config", "--format", "json"], capture_output=True, text=True, env=env)


class ComposeFile(unittest.TestCase):
    def test_published_ports_and_pins(self):
        result = compose(ROOT / ".env.example")
        self.assertEqual(result.returncode, 0, result.stderr)
        services = json.loads(result.stdout)["services"]
        public, loopback = set(), set()
        for name, service in services.items():
            self.assertRegex(service["image"], r":[^@:]+@sha256:[0-9a-f]{64}$", name)
            for port in service.get("ports", []):
                entry = (name, int(port["published"]), port.get("protocol", "tcp"))
                (loopback if port.get("host_ip") == "127.0.0.1" else public).add(entry)
        self.assertEqual(public, {
            ("stalwart", 25, "tcp"), ("stalwart", 465, "tcp"), ("stalwart", 993, "tcp"),
            ("caddy", 80, "tcp"), ("caddy", 443, "tcp"), ("caddy", 443, "udp")})
        # The setup wizard and webmail admin must never be public.
        self.assertEqual(loopback, {("stalwart", 8080, "tcp"), ("snappymail", 8888, "tcp")})

    def test_missing_settings_are_refused(self):
        result = compose(os.devnull)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("in .env", result.stderr)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def stub(name, seen, cert=None):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append((name, self.path))
            self.send_response(200)
            self.send_header("Content-Length", str(len(name)))
            self.end_headers()
            self.wfile.write(name.encode())

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    if cert:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(*cert)
        server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def self_signed(directory, name):
    cert, key = directory / f"{name}.crt", directory / f"{name}.key"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
         "-nodes", "-days", "1", "-subj", f"/CN={MAIL}", "-addext", f"subjectAltName=DNS:{MAIL}",
         "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    return cert, key


class Routing(unittest.TestCase):
    """Runs the real Caddyfile with stub upstreams and local certificates."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        tmp = Path(cls.tmp.name)
        cls.seen, cls.servers, cls.processes = [], [], []
        trusted = self_signed(tmp, "trusted")
        untrusted = self_signed(tmp, "untrusted")
        setup = stub("setup-listener", cls.seen)
        webmail = stub("webmail", cls.seen)
        good = stub("stalwart-https", cls.seen, trusted)
        bad = stub("impostor", cls.seen, untrusted)
        cls.servers = [setup, webmail, good, bad]
        port = lambda server: f"127.0.0.1:{server.server_address[1]}"
        # One Caddy per state of Stalwart's HTTPS listener.
        cls.up = cls.start(tmp, "up", port(setup), port(good), port(webmail), trusted[0])
        cls.impostor = cls.start(tmp, "impostor", port(setup), port(bad), port(webmail), trusted[0])
        cls.setup_mode = cls.start(
            tmp, "setup", port(setup), f"127.0.0.1:{free_port()}", port(webmail), trusted[0])

    @classmethod
    def start(cls, tmp, name, setup, https, webmail, trust):
        http_port, https_port = free_port(), free_port()
        config = (ROOT / "config/caddy/Caddyfile").read_text()
        for old, new in (("stalwart:8080", setup), ("stalwart:443", https), ("snappymail:8888", webmail)):
            assert old in config, old
            config = config.replace(old, new)
        config = config.replace(
            "email {$ACME_EMAIL}",
            f"local_certs\n\tskip_install_trust\n\tadmin off\n\thttp_port {http_port}\n\thttps_port {https_port}")
        path = tmp / f"{name}.Caddyfile"
        path.write_text(config)
        env = dict(os.environ, MAIL_HOSTNAME=MAIL, WEBMAIL_HOSTNAME=WEB, SSL_CERT_FILE=str(trust),
                   XDG_DATA_HOME=str(tmp / name), XDG_CONFIG_HOME=str(tmp / name))
        process = subprocess.Popen([CADDY, "run", "--config", str(path), "--adapter", "caddyfile"],
                                   env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.processes.append(process)
        for _ in range(100):
            try:
                cls.request(https_port, MAIL, "/")
                return http_port, https_port
            except OSError:
                time.sleep(0.1)
        raise RuntimeError(f"caddy did not start for {name}")

    @classmethod
    def tearDownClass(cls):
        for process in cls.processes:
            process.terminate()
            process.wait(timeout=10)
        for server in cls.servers:
            server.shutdown()
            server.server_close()
        cls.tmp.cleanup()

    @staticmethod
    def request(port, host, path, tls=True):
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        raw = socket.create_connection(("127.0.0.1", port), timeout=5)
        if tls:
            context = ssl.create_default_context()
            context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
            raw = context.wrap_socket(raw, server_hostname=host)
        connection.sock = raw
        try:
            connection.request("GET", path, headers={"Host": host})
            response = connection.getresponse()
            return response.status, response.read().decode()
        finally:
            connection.close()

    def setUp(self):
        self.seen.clear()

    def test_happy_path(self):
        http_port, https_port = self.up
        self.assertEqual(self.request(https_port, MAIL, "/admin"), (200, "stalwart-https"))
        self.assertEqual(self.request(https_port, WEB, "/"), (200, "webmail"))
        challenge = "/.well-known/acme-challenge/token"
        self.assertEqual(self.request(http_port, MAIL, challenge, tls=False), (200, "setup-listener"))
        self.assertEqual(self.request(http_port, MAIL, "/admin", tls=False)[0], 301)

    def test_setup_listener_is_not_public(self):
        http_port, https_port = self.setup_mode
        for path in ("/", "/admin", "/api", "/jmap/"):
            self.assertEqual(self.request(https_port, MAIL, path)[0], 502, path)
        for path in ("/admin", "/.well-known/acme-challenge/../../admin",
                     "/.well-known/acme-challenge/%2e%2e/%2e%2e/admin"):
            self.request(http_port, MAIL, path, tls=False)
        for name, path in self.seen:
            self.assertTrue(path.startswith("/.well-known/acme-challenge/"), (name, path))
            self.assertNotIn("..", path)

    def test_unverified_upstream_certificate_is_refused(self):
        self.assertEqual(self.request(self.impostor[1], MAIL, "/admin")[0], 502)
        self.assertEqual(self.seen, [])

    def test_webmail_admin_is_refused(self):
        for path in ("/?admin", "/?/admin", "/?//admin/", "/?admin&x=1", "/index.php?admin"):
            self.assertEqual(self.request(self.up[1], WEB, path)[0], 403, path)
        self.assertEqual(self.seen, [])


if __name__ == "__main__":
    unittest.main()
