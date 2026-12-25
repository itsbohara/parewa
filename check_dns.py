#!/usr/bin/env python3
"""Print the DNS records your mail needs, then check that they are published.

    sudo ./check_dns.py                 print and check
    sudo ./check_dns.py --print         print only
    sudo ./check_dns.py --domain other.example --ses-dkim-tokens a,b,c

It only reads DNS. It never changes it. Exits 1 if any record fails.
"""
import argparse, ipaddress, os, random, socket, struct, sys

import install
from install import Failure, ROOT

TYPES = {"A": 1, "CNAME": 5, "MX": 15, "TXT": 16, "AAAA": 28}


# ---------------------------------------------------------------- resolver

def _name(packet, offset):
    labels, end, jumps = [], None, 0
    while True:
        length = packet[offset]
        if length & 0xC0 == 0xC0:
            end = end or offset + 2
            offset = ((length & 0x3F) << 8) | packet[offset + 1]
            jumps += 1
            if jumps > 20:
                raise ValueError("compression loop")
            continue
        offset += 1
        if not length:
            return ".".join(labels).lower(), end or offset
        labels.append(packet[offset:offset + length].decode("ascii", "replace"))
        offset += length


def parse(packet, kind):
    """(response code, truncated, values of the wanted type in the answer section)."""
    _, flags, questions, answers = struct.unpack_from("!4H", packet)
    offset, values = 12, []
    for _ in range(questions):
        offset = _name(packet, offset)[1] + 4
    if flags & 0x0200:
        return flags & 15, True, []
    for _ in range(answers):
        offset = _name(packet, offset)[1]
        rtype, _, _, length = struct.unpack_from("!2HIH", packet, offset)
        start, offset = offset + 10, offset + 10 + length
        if rtype != TYPES[kind]:
            continue
        if kind in ("A", "AAAA"):
            values.append(str(ipaddress.ip_address(packet[start:offset])))
        elif kind == "CNAME":
            values.append(_name(packet, start)[0])
        elif kind == "MX":
            values.append(f"{struct.unpack_from('!H', packet, start)[0]} {_name(packet, start + 2)[0]}")
        else:
            parts = []
            while start < offset:
                parts.append(packet[start + 1:start + 1 + packet[start]])
                start += 1 + packet[start]
            values.append(b"".join(parts).decode("utf-8", "replace"))
    return flags & 15, False, values


def _receive(sock, length):
    data = b""
    while len(data) < length:
        chunk = sock.recv(length - len(data))
        if not chunk:
            raise OSError("connection closed")
        data += chunk
    return data


def lookup(name, kind, resolver):
    host, _, port = resolver.partition(":")
    address = (host, int(port or 53))
    ident = random.SystemRandom().randrange(65536)
    question = b"".join(bytes([len(label)]) + label.encode("ascii") for label in name.rstrip(".").split("."))
    query = struct.pack("!6H", ident, 0x0100, 1, 0, 0, 0) + question + b"\0" + struct.pack("!2H", TYPES[kind], 1)
    error = None
    for _ in range(3):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.settimeout(4)
                sock.connect(address)
                sock.send(query)
                packet = sock.recv(4096)
            if packet[:2] != query[:2]:
                raise OSError("unexpected reply")
            code, truncated, values = parse(packet, kind)
            if truncated:
                with socket.create_connection(address, timeout=4) as sock:
                    sock.sendall(struct.pack("!H", len(query)) + query)
                    packet = _receive(sock, struct.unpack("!H", _receive(sock, 2))[0])
                code, _, values = parse(packet, kind)
            if code not in (0, 3):  # 3: the name does not exist
                raise OSError(f"the resolver answered with error code {code}")
            return values
        except (OSError, ValueError, IndexError, struct.error) as caught:
            error = caught
    raise LookupError(f"lookup failed: {error}")


# ---------------------------------------------------------------- records

class Record:
    """One record to publish. `check(found)` returns None, or why it fails."""

    def __init__(self, label, name, kind, expected, check):
        self.label, self.name, self.kind, self.expected, self.check = label, name, kind, expected, check


def _host(value):
    return value.rstrip(".").lower()


def address_record(label, name, kind, address):
    if address:
        def check(found):
            if [ipaddress.ip_address(f) for f in found] != [ipaddress.ip_address(address)]:
                return "must be exactly this address"
        return Record(label, name, kind, address, check)
    return Record(label, name, kind, "(no record)",
                  lambda found: "remove it, or set PUBLIC_IPV6 if this is the server" if found else None)


def mx_record(label, name, preference, target):
    def check(found):
        if [_host(f.split()[1]) for f in found] != [target]:
            return "this must be the only MX"
    return Record(label, name, "MX", f"{preference} {target}", check)


def spf_record(label, name, mechanisms):
    expected = f"v=spf1 {mechanisms} ~all"

    def check(found):
        spf = [f.split() for f in found if f.lower().split()[:1] == ["v=spf1"]]
        if len(spf) != 1:
            return "there must be exactly one SPF record"
        missing = [m for m in mechanisms.split() if m not in spf[0] and f"+{m}" not in spf[0]]
        if missing:
            return f"missing {' '.join(missing)}"
        if spf[0][-1] not in ("~all", "-all"):
            return "must end in ~all or -all"
    return Record(label, name, "TXT", expected, check)


def _tags(text):
    return {k.strip(): "".join(v.split()) for k, sep, v in (p.partition("=") for p in text.split(";")) if sep}


def dkim_record(name, expected):
    wanted = _tags(expected)

    def check(found):
        if not any(_tags(f).get("p") == wanted.get("p") and _tags(f).get("k", "rsa") == wanted.get("k", "rsa")
                   for f in found):
            return "no record with this public key"
    return Record("DKIM (this server)", name, "TXT", expected, check)


def dmarc_record(domain):
    expected = f"v=DMARC1; p=none; rua=mailto:postmaster@{domain}"

    def check(found):
        records = [f for f in found if f.strip().startswith("v=DMARC1")]
        if len(records) != 1:
            return "there must be exactly one DMARC record"
        if _tags(records[0]).get("p") not in ("none", "quarantine", "reject"):
            return "p= must be none, quarantine or reject"
    return Record("DMARC", f"_dmarc.{domain}", "TXT", expected, check)


def exact_record(label, name, kind, value):
    def check(found):
        clean = _host if kind != "TXT" else str.strip
        if clean(value) not in [clean(f) for f in found]:
            return "value not found"
    return Record(label, name, kind, value, check)


def ses_dkim_record(domain, token, region):
    target = f"{token}.dkim.amazonses.com"

    def check(found):
        if [_host(f) for f in found] not in ([target], [f"{token}.dkim.{region}.amazonses.com"]):
            return "value not found"
    return Record("DKIM (SES)", f"{token}._domainkey.{domain}", "CNAME", target, check)


def missing_setting(label, name, why):
    return Record(label, name, None, why, None)


def stalwart_dkim(zone, domain):
    """(name, value) of every DKIM key in Stalwart's zone file for the domain."""
    records, lines = [], iter(zone.splitlines())
    for line in lines:
        if "._domainkey." not in line or " TXT " not in line:
            continue
        name, _, value = line.partition(" TXT ")
        if value.strip() == "(":
            value = ""
            for part in lines:
                if part.strip() == ")":
                    break
                value += part.strip()
        name = _host(name.split()[0])
        if name.endswith(f"._domainkey.{domain}"):
            records.append((name, value.replace('" "', "").replace('""', "").strip('" ')))
    return records


def build(env, settings, domain, dkim, ses_tokens):
    """The records for one mail domain. `dkim` is stalwart_dkim()'s result, or an error text."""
    host, webmail = settings["mail_hostname"], settings["webmail_hostname"]
    ipv4, ipv6 = env.get("PUBLIC_IPV4", ""), env.get("PUBLIC_IPV6", "")
    records = []
    for label, name in (("Mail server", host), ("Webmail", webmail)):
        records.append(address_record(label, name, "A", ipv4) if ipv4 else
                       missing_setting(label, name, "set PUBLIC_IPV4 in .env to the server's address"))
        records.append(address_record(label, name, "AAAA", ipv6))
    records.append(mx_record("MX", domain, 10, host))

    ses = env.get("RELAY_PROVIDER") == "ses"
    mechanisms = "include:amazonses.com" if ses else env.get("RELAY_SPF", "")
    records.append(spf_record("SPF", domain, mechanisms) if mechanisms else missing_setting(
        "SPF", domain, "set RELAY_SPF in .env to what your relay documents, such as include:spf.example.net"))
    if isinstance(dkim, str):
        records.append(missing_setting("DKIM (this server)", f"_domainkey.{domain}", dkim))
    else:
        records += [dkim_record(name, value) for name, value in dkim]
    if ses:
        region = env["SES_REGION"]
        records += [ses_dkim_record(domain, t, region) for t in ses_tokens] or [missing_setting(
            "DKIM (SES)", f"_domainkey.{domain}",
            "set SES_DKIM_TOKENS in .env: the three names SES shows for this domain (see docs/dns.md)")]
        mail_from = f"bounce.{domain}"
        if domain == settings["mail_domain"]:
            mail_from = env.get("SES_MAIL_FROM", "").lower().rstrip(".") or mail_from
        if not mail_from.endswith(f".{domain}"):
            raise Failure(f"SES_MAIL_FROM must be a subdomain of {domain}")
        records += [mx_record("SES MAIL FROM", mail_from, 10, f"feedback-smtp.{region}.amazonses.com"),
                    spf_record("SES MAIL FROM", mail_from, "include:amazonses.com")]
    else:
        # Records the relay asks for: "name TYPE value | name TYPE value"
        for item in filter(str.strip, env.get("RELAY_DNS_RECORDS", "").split("|")):
            parts = item.split(None, 2)
            if len(parts) != 3 or parts[1].upper() not in ("CNAME", "TXT", "MX"):
                raise Failure(f"RELAY_DNS_RECORDS entry is not 'name TYPE value': {item.strip()}")
            name, kind, value = _host(parts[0]), parts[1].upper(), parts[2].strip()
            records.append(exact_record("Relay", name, kind, value))
    records.append(dmarc_record(domain))
    return records


def read_dkim(settings, domain):
    try:
        stalwart = install.admin_client(settings)
        found = stalwart.query("Domain", "id", f"name={domain}")
        if not found:
            return f"{domain} is not a domain on this server; add it in the admin pages first"
        zone = stalwart.get("Domain", found[0]["id"]).get("dnsZoneFile") or ""
    except (Failure, OSError) as error:
        return f"could not read the keys from Stalwart: {str(error).splitlines()[0]}"
    return stalwart_dkim(zone, domain) or "Stalwart has not generated keys yet; try again in a minute"


def check(records, resolver):
    """Prints pass or fail for each record; returns how many failed."""
    failed = 0
    for record in records:
        found = []
        if record.check is None:
            reason = record.expected
        else:
            try:
                found = lookup(record.name, record.kind, resolver)
                reason = record.check(found)
            except LookupError as error:
                reason = str(error)
        failed += bool(reason)
        print(f"{'FAIL' if reason else 'PASS'}  {record.label}: {record.name} {record.kind or ''}")
        if reason and record.check is not None:
            print(f"      expected: {record.expected}\n      found:    {'; '.join(found) or 'nothing'}"
                  f"\n      {reason}")
        elif reason:
            print(f"      {reason}")
    return failed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--domain", help="another mail domain on this server (default: MAIL_DOMAIN)")
    parser.add_argument("--ses-dkim-tokens", help="SES DKIM names for that domain, comma-separated")
    parser.add_argument("--print", dest="print_only", action="store_true", help="print the records, do not check")
    parser.add_argument("--resolver", default=os.environ.get("DNS_RESOLVER", "1.1.1.1"),
                        help="IPv4 DNS server to ask, as address[:port] (default 1.1.1.1)")
    args = parser.parse_args(argv)
    env = install.read_env(ROOT / ".env")
    settings = install.validate(env)
    domain = (args.domain or settings["mail_domain"]).lower().rstrip(".")
    tokens = args.ses_dkim_tokens
    if tokens is None and domain == settings["mail_domain"]:
        tokens = env.get("SES_DKIM_TOKENS", "")
    tokens = [t.strip().lower() for t in (tokens or "").split(",") if t.strip()]
    records = build(env, settings, domain, read_dkim(settings, domain), tokens)

    print(f"DNS records for {domain}. Add them where the domain's DNS is managed:\n")
    for record in records:
        if record.check is None:
            print(f"  ? {record.name}: {record.expected}")
        elif record.expected != "(no record)":
            print(f"  {record.name}.  {record.kind}  {record.expected}")
    if args.print_only:
        return 0
    print(f"\nChecking with {args.resolver}:\n")
    failed = check(records, args.resolver)
    print(f"\n{len(records) - failed} passed, {failed} failed.")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Failure as error:
        sys.exit(f"Error: {error}")
