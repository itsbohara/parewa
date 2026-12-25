"""The DNS checker against a small local DNS server. No network needed:
    python3 tests/test_dns.py
"""
import contextlib, io, ipaddress, socket, socketserver, struct, sys, threading, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import check_dns
import install


def encode_name(name):
    return b"".join(bytes([len(p)]) + p.encode() for p in name.split(".")) + b"\0"


def encode(kind, value):
    if kind in ("A", "AAAA"):
        return ipaddress.ip_address(value).packed
    if kind == "CNAME":
        return encode_name(value)
    if kind == "MX":
        preference, host = value.split()
        return struct.pack("!H", int(preference)) + encode_name(host)
    data = value.encode()
    return b"".join(bytes([len(data[i:i + 255])]) + data[i:i + 255] for i in range(0, len(data), 255))


def answer(query, zone, truncate):
    name, offset = check_dns._name(query, 12)
    qtype = struct.unpack_from("!H", query, offset)[0]
    kind = next(k for k, v in check_dns.TYPES.items() if v == qtype)
    question = query[12:offset + 4]
    if truncate:
        return query[:2] + struct.pack("!5H", 0x8380, 1, 0, 0, 0) + question
    values = zone.get((name, kind), [])
    records = b"".join(b"\xc0\x0c" + struct.pack("!2HIH", qtype, 1, 60, len(d)) + d
                       for d in (encode(kind, v) for v in values))
    flags = 0x8182 if name.startswith("broken.") else 0x8180  # SERVFAIL
    return query[:2] + struct.pack("!5H", flags, 1, len(values), 0, 0) + question + records


class DnsServer:
    """UDP and TCP on one port. UDP answers are truncated for names in `large`."""

    def __init__(self):
        self.zone, self.large = {}, set()
        outer = self

        class Udp(socketserver.BaseRequestHandler):
            def handle(self):
                data, sock = self.request
                cut = check_dns._name(data, 12)[0] in outer.large
                sock.sendto(answer(data, outer.zone, cut), self.client_address)

        class Tcp(socketserver.BaseRequestHandler):
            def handle(self):
                length = struct.unpack("!H", self.request.recv(2))[0]
                reply = answer(self.request.recv(length), outer.zone, False)
                self.request.sendall(struct.pack("!H", len(reply)) + reply)

        tcp = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Tcp)
        port = tcp.server_address[1]
        self.servers = [tcp, socketserver.ThreadingUDPServer(("127.0.0.1", port), Udp)]
        for server in self.servers:
            threading.Thread(target=server.serve_forever, daemon=True).start()
        self.address = f"127.0.0.1:{port}"


ZONE_FILE = '''v1-ed._domainkey.example.test. IN TXT "v=DKIM1; k=ed25519; h=sha256; p=EDKEY="
v1-rsa._domainkey.example.test. IN TXT (
    "v=DKIM1; k=rsa; h=sha256; p=AAAA"
    "BBBB"
)
example.test. IN TXT "v=spf1 mx -all"
'''
ENV = {"MAIL_DOMAIN": "example.test", "MAIL_HOSTNAME": "mail.example.test",
       "WEBMAIL_HOSTNAME": "webmail.example.test", "RELAY_USERNAME": "u", "RELAY_PROVIDER": "ses",
       "SES_REGION": "eu-west-1", "PUBLIC_IPV4": "192.0.2.10"}


class Checker(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dns = DnsServer()

    @classmethod
    def tearDownClass(cls):
        for server in cls.dns.servers:
            server.shutdown()
            server.server_close()

    def records(self, env=ENV, tokens=("aaa", "bbb", "ccc")):
        settings = install.validate(env)
        dkim = check_dns.stalwart_dkim(ZONE_FILE, "example.test")
        return check_dns.build(env, settings, "example.test", dkim, list(tokens))

    def publish(self, records):
        self.dns.zone = {(r.name, r.kind): [r.expected] for r in records if r.check and r.expected != "(no record)"}

    def failures(self, records):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            count = check_dns.check(records, self.dns.address)
        return count, out.getvalue()

    def test_every_ses_record_is_listed_and_passes_once_published(self):
        records = self.records()
        listed = {(r.name, r.kind, r.expected) for r in records}
        for expected in (
                ("example.test", "MX", "10 mail.example.test"),
                ("example.test", "TXT", "v=spf1 include:amazonses.com ~all"),
                ("bounce.example.test", "MX", "10 feedback-smtp.eu-west-1.amazonses.com"),
                ("bounce.example.test", "TXT", "v=spf1 include:amazonses.com ~all"),
                ("aaa._domainkey.example.test", "CNAME", "aaa.dkim.amazonses.com"),
                ("v1-rsa._domainkey.example.test", "TXT", "v=DKIM1; k=rsa; h=sha256; p=AAAABBBB"),
                ("mail.example.test", "A", "192.0.2.10")):
            self.assertIn(expected, listed)
        self.publish(records)
        self.dns.large = {"v1-rsa._domainkey.example.test"}  # answered over TCP
        count, out = self.failures(records)
        self.assertEqual(count, 0, out)

    def test_wrong_or_missing_records_fail_with_the_expected_value(self):
        records = self.records()
        for name, kind, value in (
                ("example.test", "MX", ["10 mail.example.test", "20 old.example.net"]),
                ("example.test", "TXT", ["v=spf1 include:amazonses.com ~all", "v=spf1 mx -all"]),
                ("bounce.example.test", "MX", []),
                ("v1-ed._domainkey.example.test", "TXT", ["v=DKIM1; k=ed25519; p=OTHER="]),
                ("aaa._domainkey.example.test", "CNAME", ["aaa.dkim.example.net"]),
                ("_dmarc.example.test", "TXT", ["v=DMARC1; p=maybe"]),
                ("mail.example.test", "AAAA", ["2001:db8::1"])):
            self.publish(records)
            self.dns.zone[name, kind] = value
            count, out = self.failures(records)
            self.assertEqual(count, 1, f"{name} {kind}\n{out}")
            self.assertIn("expected:", out)

    def test_an_administrators_stricter_records_pass(self):
        records = self.records()
        self.publish(records)
        self.dns.zone["example.test", "TXT"] = ["other=1", "v=spf1 mx include:amazonses.com -all"]
        self.dns.zone["_dmarc.example.test", "TXT"] = ["v=DMARC1;p=reject"]
        self.assertEqual(self.failures(records)[0], 0)

    def test_missing_settings_and_failed_lookups_are_failures(self):
        env = dict(ENV, PUBLIC_IPV4="")
        count, out = self.failures(self.records(env, tokens=()))
        self.assertIn("set PUBLIC_IPV4", out)
        self.assertIn("set SES_DKIM_TOKENS", out)
        broken = [check_dns.exact_record("Relay", "broken.example.test", "TXT", "x")]
        self.assertIn("lookup failed", self.failures(broken)[1])

    def test_generic_smtp(self):
        env = dict(ENV, RELAY_PROVIDER="smtp", RELAY_HOST="smtp.example.net", RELAY_PORT="587",
                   RELAY_SPF="include:spf.example.net",
                   RELAY_DNS_RECORDS="s1._domainkey.example.test CNAME s1.example.net")
        records = self.records(env, tokens=())
        self.assertFalse([r for r in records if "SES" in r.label])
        self.publish(records)
        self.assertEqual(self.failures(records)[0], 0)
        self.assertIn("set RELAY_SPF", self.failures(self.records(dict(env, RELAY_SPF=""), ()))[1])


if __name__ == "__main__":
    unittest.main()
