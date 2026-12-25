package main

// The DNS checker against a small local DNS server. No network needed.

import (
	"bytes"
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

func encodeName(name string) []byte {
	var out []byte
	for _, p := range strings.Split(name, ".") {
		out = append(append(out, byte(len(p))), p...)
	}
	return append(out, 0)
}

func encodeValue(kind, value string) []byte {
	switch kind {
	case "A", "AAAA":
		return netip.MustParseAddr(value).AsSlice()
	case "CNAME":
		return encodeName(value)
	case "MX":
		preference, host, _ := strings.Cut(value, " ")
		n, _ := strconv.Atoi(preference)
		return append(binary.BigEndian.AppendUint16(nil, uint16(n)), encodeName(host)...)
	}
	var out []byte
	for data := []byte(value); len(data) > 0; {
		n := min(len(data), 255)
		out = append(append(out, byte(n)), data[:n]...)
		data = data[n:]
	}
	return out
}

// dnsServer answers on UDP and TCP on one port. UDP answers are truncated for
// names in large.
type dnsServer struct {
	mu      sync.Mutex
	zone    map[[2]string][]string
	large   string
	address string
}

func (s *dnsServer) answer(query []byte, udp bool) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	name, offset := dnsName(query, 12)
	qtype := binary.BigEndian.Uint16(query[offset:])
	var kind string
	for k, v := range dnsTypes {
		if v == qtype {
			kind = k
		}
	}
	header := func(flags, answers uint16) []byte {
		out := bytes.Clone(query[:2])
		for _, v := range []uint16{flags, 1, answers, 0, 0} {
			out = binary.BigEndian.AppendUint16(out, v)
		}
		return append(out, query[12:offset+4]...)
	}
	if udp && name == s.large {
		return header(0x8380, 0)
	}
	values := s.zone[[2]string{name, kind}]
	flags := uint16(0x8180)
	if strings.HasPrefix(name, "broken.") {
		flags = 0x8182 // SERVFAIL
	}
	out := header(flags, uint16(len(values)))
	for _, v := range values {
		data := encodeValue(kind, v)
		out = append(out, 0xc0, 0x0c)
		out = binary.BigEndian.AppendUint16(out, qtype)
		out = binary.BigEndian.AppendUint16(out, 1)
		out = binary.BigEndian.AppendUint32(out, 60)
		out = binary.BigEndian.AppendUint16(out, uint16(len(data)))
		out = append(out, data...)
	}
	return out
}

func newDNSServer(t *testing.T) *dnsServer {
	tcp, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	udp, err := net.ListenPacket("udp4", tcp.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { tcp.Close(); udp.Close() })
	s := &dnsServer{address: tcp.Addr().String()}
	go func() {
		buffer := make([]byte, 4096)
		for {
			n, from, err := udp.ReadFrom(buffer)
			if err != nil {
				return
			}
			udp.WriteTo(s.answer(buffer[:n], true), from)
		}
	}()
	go func() {
		for {
			conn, err := tcp.Accept()
			if err != nil {
				return
			}
			size := make([]byte, 2)
			io.ReadFull(conn, size)
			query := make([]byte, binary.BigEndian.Uint16(size))
			io.ReadFull(conn, query)
			reply := s.answer(query, false)
			conn.Write(append(binary.BigEndian.AppendUint16(nil, uint16(len(reply))), reply...))
			conn.Close()
		}
	}()
	return s
}

const zoneFile = `v1-ed._domainkey.example.test. IN TXT "v=DKIM1; k=ed25519; h=sha256; p=EDKEY="
v1-rsa._domainkey.example.test. IN TXT (
    "v=DKIM1; k=rsa; h=sha256; p=AAAA"
    "BBBB"
)
example.test. IN TXT "v=spf1 mx -all"
`

var dnsEnv = map[string]string{"MAIL_DOMAIN": "example.test", "MAIL_HOSTNAME": "mail.example.test",
	"WEBMAIL_HOSTNAME": "webmail.example.test", "RELAY_USERNAME": "u", "RELAY_PROVIDER": "ses",
	"SES_REGION": "eu-west-1", "PUBLIC_IPV4": "192.0.2.10"}

func records(t *testing.T, env map[string]string, tokens ...string) []Record {
	t.Helper()
	settings, err := validate(env)
	if err != nil {
		t.Fatal(err)
	}
	list, err := buildRecords(env, settings, "example.test", stalwartDKIM(zoneFile, "example.test"), "", tokens)
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func (s *dnsServer) publish(list []Record) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.zone = map[[2]string][]string{}
	for _, r := range list {
		if r.check != nil && r.expected != noRecord {
			s.zone[[2]string{r.name, r.kind}] = []string{r.expected}
		}
	}
}

func (s *dnsServer) set(name, kind string, values ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.zone[[2]string{name, kind}] = values
}

func (s *dnsServer) failures(list []Record) (int, string) {
	var out bytes.Buffer
	count := checkRecords(&out, list, s.address)
	return count, out.String()
}

var tokens = []string{"aaa", "bbb", "ccc"}

func TestEverySESRecordIsListedAndPassesOncePublished(t *testing.T) {
	s := newDNSServer(t)
	list := records(t, dnsEnv, tokens...)
	var listed [][3]string
	for _, r := range list {
		listed = append(listed, [3]string{r.name, r.kind, r.expected})
	}
	for _, want := range [][3]string{
		{"example.test", "MX", "10 mail.example.test"},
		{"example.test", "TXT", "v=spf1 include:amazonses.com ~all"},
		{"bounce.example.test", "MX", "10 feedback-smtp.eu-west-1.amazonses.com"},
		{"bounce.example.test", "TXT", "v=spf1 include:amazonses.com ~all"},
		{"aaa._domainkey.example.test", "CNAME", "aaa.dkim.amazonses.com"},
		{"v1-rsa._domainkey.example.test", "TXT", "v=DKIM1; k=rsa; h=sha256; p=AAAABBBB"},
		{"mail.example.test", "A", "192.0.2.10"}} {
		if !slices.Contains(listed, want) {
			t.Error("not listed:", want)
		}
	}
	s.publish(list)
	s.large = "v1-rsa._domainkey.example.test" // answered over TCP
	if count, out := s.failures(list); count != 0 {
		t.Error(out)
	}
}

func TestWrongOrMissingRecordsFailWithTheExpectedValue(t *testing.T) {
	s := newDNSServer(t)
	list := records(t, dnsEnv, tokens...)
	for _, c := range []struct {
		name, kind string
		values     []string
	}{
		{"example.test", "MX", []string{"10 mail.example.test", "20 old.example.net"}},
		{"example.test", "TXT", []string{"v=spf1 include:amazonses.com ~all", "v=spf1 mx -all"}},
		{"bounce.example.test", "MX", nil},
		{"v1-ed._domainkey.example.test", "TXT", []string{"v=DKIM1; k=ed25519; p=OTHER="}},
		{"aaa._domainkey.example.test", "CNAME", []string{"aaa.dkim.example.net"}},
		{"_dmarc.example.test", "TXT", []string{"v=DMARC1; p=maybe"}},
		{"mail.example.test", "AAAA", []string{"2001:db8::1"}},
	} {
		s.publish(list)
		s.set(c.name, c.kind, c.values...)
		if count, out := s.failures(list); count != 1 || !strings.Contains(out, "expected:") {
			t.Error(c.name, c.kind, out)
		}
	}
}

func TestAnAdministratorsStricterRecordsPass(t *testing.T) {
	s := newDNSServer(t)
	list := records(t, dnsEnv, tokens...)
	s.publish(list)
	s.set("example.test", "TXT", "other=1", "v=spf1 mx include:amazonses.com -all")
	s.set("_dmarc.example.test", "TXT", "v=DMARC1;p=reject")
	if count, out := s.failures(list); count != 0 {
		t.Error(out)
	}
}

func TestMissingSettingsAndFailedLookupsAreFailures(t *testing.T) {
	s := newDNSServer(t)
	_, out := s.failures(records(t, merged(dnsEnv, "PUBLIC_IPV4", "")))
	if !strings.Contains(out, "set PUBLIC_IPV4") || !strings.Contains(out, "set SES_DKIM_TOKENS") {
		t.Error(out)
	}
	count, out := s.failures([]Record{exactRecord("Relay", "broken.example.test", "TXT", "x")})
	if count != 1 || !strings.Contains(out, "lookup failed") {
		t.Error(out)
	}
}

func TestGenericSMTP(t *testing.T) {
	s := newDNSServer(t)
	env := merged(dnsEnv, "RELAY_PROVIDER", "smtp", "RELAY_HOST", "smtp.example.net", "RELAY_PORT", "587",
		"RELAY_SPF", "include:spf.example.net",
		"RELAY_DNS_RECORDS", "s1._domainkey.example.test CNAME s1.example.net | _r.example.test TXT a  b c ")
	list := records(t, env)
	for _, r := range list {
		if strings.Contains(r.label, "SES") {
			t.Error("SES record", r.name)
		}
		if r.name == "_r.example.test" && r.expected != "a  b c" {
			t.Errorf("value %q", r.expected)
		}
	}
	s.publish(list)
	if count, out := s.failures(list); count != 0 {
		t.Error(out)
	}
	if _, out := s.failures(records(t, merged(env, "RELAY_SPF", ""))); !strings.Contains(out, "set RELAY_SPF") {
		t.Error(out)
	}
}

func TestMalformedRepliesAreErrors(t *testing.T) {
	good := []byte{0, 1, 0x81, 0x80, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 16, 0, 1, 0, 0, 0, 1, 0, 2, 1, 'x'}
	if _, _, values, err := parseReply(good, "TXT"); err != nil || !slices.Equal(values, []string{"x"}) {
		t.Fatal(values, err)
	}
	for n := range len(good) {
		if _, _, _, err := parseReply(good[:n], "TXT"); err == nil {
			t.Error("accepted", n, "bytes")
		}
	}
	loop := []byte{0, 1, 0x81, 0x80, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12}
	if _, _, _, err := parseReply(loop, "TXT"); err == nil {
		t.Error("accepted a compression loop")
	}
}
