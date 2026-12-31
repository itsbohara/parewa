package main

// Prints the DNS records the mail needs, then checks that they are published.
// It only reads DNS. It never changes it.

import (
	"bytes"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"math/rand/v2"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var dnsTypes = map[string]uint16{"A": 1, "CNAME": 5, "MX": 15, "TXT": 16, "AAAA": 28}

var errPacket = errors.New("malformed reply")

// ---------------------------------------------------------------- resolver

// part returns packet[from:to], or panics for parseReply to recover.
func part(packet []byte, from, to int) []byte {
	if from < 0 || to > len(packet) || from > to {
		panic(errPacket)
	}
	return packet[from:to]
}

func dnsName(packet []byte, offset int) (string, int) {
	var labels []string
	end, jumps := 0, 0
	for {
		length := int(part(packet, offset, offset+1)[0])
		if length&0xC0 == 0xC0 {
			if end == 0 {
				end = offset + 2
			}
			offset = (length&0x3F)<<8 | int(part(packet, offset+1, offset+2)[0])
			if jumps++; jumps > 20 {
				panic(errors.New("compression loop"))
			}
			continue
		}
		offset++
		if length == 0 {
			if end == 0 {
				end = offset
			}
			return strings.ToLower(strings.Join(labels, ".")), end
		}
		labels = append(labels, strings.ToValidUTF8(string(part(packet, offset, offset+length)), "\uFFFD"))
		offset += length
	}
}

// parseReply returns the response code, whether it was truncated, and the values
// of the wanted type in the answer section.
func parseReply(packet []byte, kind string) (code int, truncated bool, values []string, err error) {
	defer func() {
		if p := recover(); p != nil {
			caught, ok := p.(error)
			if !ok {
				panic(p)
			}
			err = caught
		}
	}()
	short := func(at int) int { return int(binary.BigEndian.Uint16(part(packet, at, at+2))) }
	flags, questions, answers := short(2), short(4), short(6)
	offset := 12
	for range questions {
		_, offset = dnsName(packet, offset)
		offset += 4
	}
	if flags&0x0200 != 0 {
		return flags & 15, true, nil, nil
	}
	for range answers {
		_, offset = dnsName(packet, offset)
		rtype, length := short(offset), short(offset+8)
		start := offset + 10
		offset = start + length
		data := part(packet, start, offset)
		if rtype != int(dnsTypes[kind]) {
			continue
		}
		switch kind {
		case "A", "AAAA":
			address, ok := netip.AddrFromSlice(data)
			if !ok {
				panic(errPacket)
			}
			values = append(values, address.String())
		case "CNAME":
			name, _ := dnsName(packet, start)
			values = append(values, name)
		case "MX":
			name, _ := dnsName(packet, start+2)
			values = append(values, fmt.Sprintf("%d %s", short(start), name))
		default:
			var text []byte
			for len(data) > 0 {
				n := min(int(data[0]), len(data)-1)
				text = append(text, data[1:1+n]...)
				data = data[1+n:]
			}
			values = append(values, strings.ToValidUTF8(string(text), "\uFFFD"))
		}
	}
	return flags & 15, false, values, nil
}

func dnsQuery(name, kind string, ident uint16) ([]byte, error) {
	query := binary.BigEndian.AppendUint16(nil, ident)
	for _, v := range []uint16{0x0100, 1, 0, 0, 0} {
		query = binary.BigEndian.AppendUint16(query, v)
	}
	for _, label := range strings.Split(strings.TrimRight(name, "."), ".") {
		if len(label) > 63 || strings.ContainsFunc(label, func(r rune) bool { return r > 127 }) {
			return nil, failf("not a DNS name: %s", name)
		}
		query = append(append(query, byte(len(label))), label...)
	}
	query = append(query, 0)
	query = binary.BigEndian.AppendUint16(query, dnsTypes[kind])
	return binary.BigEndian.AppendUint16(query, 1), nil
}

func exchange(query []byte, address, kind string) ([]string, error) {
	const limit = 4 * time.Second
	conn, err := net.DialTimeout("udp4", address, limit)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(limit))
	if _, err := conn.Write(query); err != nil {
		return nil, err
	}
	packet := make([]byte, 4096)
	n, err := conn.Read(packet)
	if err != nil {
		return nil, err
	}
	packet = packet[:n]
	if !bytes.HasPrefix(packet, query[:2]) {
		return nil, errors.New("unexpected reply")
	}
	code, truncated, values, err := parseReply(packet, kind)
	if err != nil {
		return nil, err
	}
	if truncated {
		tcp, err := net.DialTimeout("tcp4", address, limit)
		if err != nil {
			return nil, err
		}
		defer tcp.Close()
		tcp.SetDeadline(time.Now().Add(limit))
		if _, err := tcp.Write(append(binary.BigEndian.AppendUint16(nil, uint16(len(query))), query...)); err != nil {
			return nil, err
		}
		size := make([]byte, 2)
		if _, err := io.ReadFull(tcp, size); err != nil {
			return nil, err
		}
		packet = make([]byte, binary.BigEndian.Uint16(size))
		if _, err := io.ReadFull(tcp, packet); err != nil {
			return nil, err
		}
		if code, _, values, err = parseReply(packet, kind); err != nil {
			return nil, err
		}
	}
	if code != 0 && code != 3 { // 3: the name does not exist
		return nil, fmt.Errorf("the resolver answered with error code %d", code)
	}
	return values, nil
}

func lookup(name, kind, resolver string) ([]string, error) {
	host, port, _ := strings.Cut(resolver, ":")
	query, err := dnsQuery(name, kind, uint16(rand.Uint32()))
	if err != nil {
		return nil, failf("lookup failed: %v", err)
	}
	for range 3 {
		var values []string
		if values, err = exchange(query, net.JoinHostPort(host, or(port, "53")), kind); err == nil {
			return values, nil
		}
	}
	return nil, failf("lookup failed: %v", err)
}

// ---------------------------------------------------------------- records

// Record is one record to publish. check(found) returns "", or why it fails.
// Without a check, expected says which setting is missing.
type Record struct {
	label, name, kind, expected string
	check                       func([]string) string
}

const noRecord = "(no record)"

func dnsHost(value string) string { return strings.ToLower(strings.TrimRight(value, ".")) }

func hosts(values []string) []string {
	out := make([]string, len(values))
	for i, v := range values {
		out[i] = dnsHost(v)
	}
	return out
}

func addressRecord(label, name, kind, address string) Record {
	if address == "" {
		return Record{label, name, kind, noRecord, func(found []string) string {
			if len(found) > 0 {
				return "remove it, or set PUBLIC_IPV6 if this is the server"
			}
			return ""
		}}
	}
	return Record{label, name, kind, address, func(found []string) string {
		wanted, err := netip.ParseAddr(address)
		if err != nil {
			return "the address in .env is not an IP address"
		}
		if len(found) == 1 {
			if got, err := netip.ParseAddr(found[0]); err == nil && got == wanted {
				return ""
			}
		}
		return "must be exactly this address"
	}}
}

func mxRecord(label, name string, preference int, target string) Record {
	return Record{label, name, "MX", fmt.Sprintf("%d %s", preference, target), func(found []string) string {
		if len(found) == 1 {
			if fields := strings.Fields(found[0]); len(fields) == 2 && dnsHost(fields[1]) == target {
				return ""
			}
		}
		return "this must be the only MX"
	}}
}

func spfRecord(label, name, mechanisms string) Record {
	return Record{label, name, "TXT", "v=spf1 " + mechanisms + " ~all", func(found []string) string {
		var spf [][]string
		for _, f := range found {
			if fields := strings.Fields(strings.ToLower(f)); len(fields) > 0 && fields[0] == "v=spf1" {
				spf = append(spf, strings.Fields(f))
			}
		}
		if len(spf) != 1 {
			return "there must be exactly one SPF record"
		}
		var missing []string
		for _, mechanism := range strings.Fields(mechanisms) {
			if !slices.Contains(spf[0], mechanism) && !slices.Contains(spf[0], "+"+mechanism) {
				missing = append(missing, mechanism)
			}
		}
		if len(missing) > 0 {
			return "missing " + strings.Join(missing, " ")
		}
		if last := spf[0][len(spf[0])-1]; last != "~all" && last != "-all" {
			return "must end in ~all or -all"
		}
		return ""
	}}
}

func tags(text string) map[string]string {
	out := map[string]string{}
	for _, p := range strings.Split(text, ";") {
		if key, value, found := strings.Cut(p, "="); found {
			out[strings.TrimSpace(key)] = strings.Join(strings.Fields(value), "")
		}
	}
	return out
}

func dkimRecord(name, expected string) Record {
	wanted := tags(expected)
	return Record{"DKIM (this server)", name, "TXT", expected, func(found []string) string {
		for _, f := range found {
			got := tags(f)
			if got["p"] == wanted["p"] && or(got["k"], "rsa") == or(wanted["k"], "rsa") {
				return ""
			}
		}
		return "no record with this public key"
	}}
}

func dmarcRecord(domain string) Record {
	expected := "v=DMARC1; p=none; rua=mailto:postmaster@" + domain
	return Record{"DMARC", "_dmarc." + domain, "TXT", expected, func(found []string) string {
		var records []string
		for _, f := range found {
			if strings.HasPrefix(strings.TrimSpace(f), "v=DMARC1") {
				records = append(records, f)
			}
		}
		if len(records) != 1 {
			return "there must be exactly one DMARC record"
		}
		if p := tags(records[0])["p"]; p != "none" && p != "quarantine" && p != "reject" {
			return "p= must be none, quarantine or reject"
		}
		return ""
	}}
}

func exactRecord(label, name, kind, value string) Record {
	return Record{label, name, kind, value, func(found []string) string {
		clean := dnsHost
		if kind == "TXT" {
			clean = strings.TrimSpace
		}
		for _, f := range found {
			if clean(f) == clean(value) {
				return ""
			}
		}
		return "value not found"
	}}
}

func sesDKIMRecord(domain, token, region string) Record {
	target := token + ".dkim.amazonses.com"
	regional := token + ".dkim." + region + ".amazonses.com"
	return Record{"DKIM (SES)", token + "._domainkey." + domain, "CNAME", target, func(found []string) string {
		if len(found) == 1 && (dnsHost(found[0]) == target || dnsHost(found[0]) == regional) {
			return ""
		}
		return "value not found"
	}}
}

func missingSetting(label, name, why string) Record {
	return Record{label: label, name: name, expected: why}
}

type dkimKey struct{ name, value string }

// stalwartDKIM returns every DKIM key in Stalwart's zone file for the domain.
func stalwartDKIM(zone, domain string) []dkimKey {
	var records []dkimKey
	lines := strings.Split(strings.ReplaceAll(zone, "\r\n", "\n"), "\n")
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		if !strings.Contains(line, "._domainkey.") || !strings.Contains(line, " TXT ") {
			continue
		}
		name, value, _ := strings.Cut(line, " TXT ")
		if strings.TrimSpace(value) == "(" {
			value = ""
			for i++; i < len(lines) && strings.TrimSpace(lines[i]) != ")"; i++ {
				value += strings.TrimSpace(lines[i])
			}
		}
		fields := strings.Fields(name)
		if len(fields) == 0 {
			continue
		}
		name = dnsHost(fields[0])
		if strings.HasSuffix(name, "._domainkey."+domain) {
			value = strings.ReplaceAll(strings.ReplaceAll(value, `" "`, ""), `""`, "")
			records = append(records, dkimKey{name, strings.Trim(value, `" `)})
		}
	}
	return records
}

// buildRecords lists the records for one mail domain. dkimProblem, when set,
// says why the server's DKIM keys are not known.
func buildRecords(env map[string]string, s Settings, domain string, dkim []dkimKey, dkimProblem string,
	sesTokens []string) ([]Record, error) {
	ipv4, ipv6 := env["PUBLIC_IPV4"], env["PUBLIC_IPV6"]
	var records []Record
	for _, server := range [][2]string{{"Mail server", s.MailHostname}, {"Webmail", s.WebmailHostname}} {
		if ipv4 != "" {
			records = append(records, addressRecord(server[0], server[1], "A", ipv4))
		} else {
			records = append(records, missingSetting(server[0], server[1], "set PUBLIC_IPV4 in .env to the server's address"))
		}
		records = append(records, addressRecord(server[0], server[1], "AAAA", ipv6))
	}
	records = append(records, mxRecord("MX", domain, 10, s.MailHostname))

	ses := env["RELAY_PROVIDER"] == "ses"
	mechanisms := env["RELAY_SPF"]
	if ses {
		mechanisms = "include:amazonses.com"
	}
	if mechanisms != "" {
		records = append(records, spfRecord("SPF", domain, mechanisms))
	} else {
		records = append(records, missingSetting("SPF", domain,
			"set RELAY_SPF in .env to what your relay documents, such as include:spf.example.net"))
	}
	if dkimProblem != "" {
		records = append(records, missingSetting("DKIM (this server)", "_domainkey."+domain, dkimProblem))
	}
	for _, key := range dkim {
		records = append(records, dkimRecord(key.name, key.value))
	}
	if ses {
		region := env["SES_REGION"]
		for _, token := range sesTokens {
			records = append(records, sesDKIMRecord(domain, token, region))
		}
		if len(sesTokens) == 0 {
			records = append(records, missingSetting("DKIM (SES)", "_domainkey."+domain,
				"set SES_DKIM_TOKENS in .env: the three names SES shows for this domain (see docs/dns.md)"))
		}
		mailFrom := "bounce." + domain
		if domain == s.MailDomain {
			mailFrom = or(dnsHost(env["SES_MAIL_FROM"]), mailFrom)
		}
		if !strings.HasSuffix(mailFrom, "."+domain) {
			return nil, failf("SES_MAIL_FROM must be a subdomain of %s", domain)
		}
		records = append(records,
			mxRecord("SES MAIL FROM", mailFrom, 10, "feedback-smtp."+region+".amazonses.com"),
			spfRecord("SES MAIL FROM", mailFrom, "include:amazonses.com"))
	} else {
		// Records the relay asks for: "name TYPE value | name TYPE value"
		for _, item := range strings.Split(env["RELAY_DNS_RECORDS"], "|") {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			fields := strings.Fields(item)
			var kind string
			if len(fields) >= 3 {
				kind = strings.ToUpper(fields[1])
			}
			if kind != "CNAME" && kind != "TXT" && kind != "MX" {
				return nil, failf("RELAY_DNS_RECORDS entry is not 'name TYPE value': %s", item)
			}
			// The value is everything after the second word, spaces kept.
			rest := strings.TrimSpace(item[len(fields[0]):])
			value := strings.TrimSpace(rest[len(fields[1]):])
			records = append(records, exactRecord("Relay", dnsHost(fields[0]), kind, value))
		}
	}
	return append(records, dmarcRecord(domain)), nil
}

func readDKIM(s Settings, domain string) ([]dkimKey, string) {
	zone, problem, err := func() (string, string, error) {
		stalwart, err := adminClient(s)
		if err != nil {
			return "", "", err
		}
		found, err := stalwart.query("Domain", "id", "name="+domain)
		if err != nil {
			return "", "", err
		}
		if len(found) == 0 {
			return "", domain + " is not a domain on this server; add it in the admin pages first", nil
		}
		var details struct {
			DNSZoneFile string `json:"dnsZoneFile"`
		}
		err = stalwart.get(&details, "Domain", found[0].ID)
		return details.DNSZoneFile, "", err
	}()
	if err != nil {
		first, _, _ := strings.Cut(err.Error(), "\n")
		return nil, "could not read the keys from Stalwart: " + first
	}
	if problem != "" {
		return nil, problem
	}
	if keys := stalwartDKIM(zone, domain); len(keys) > 0 {
		return keys, ""
	}
	return nil, "Stalwart has not generated keys yet; try again in a minute"
}

// checkRecords prints pass or fail for each record and returns how many failed.
func checkRecords(out io.Writer, records []Record, resolver string) int {
	failed := 0
	for _, record := range records {
		var found []string
		var reason string
		if record.check == nil {
			reason = record.expected
		} else if values, err := lookup(record.name, record.kind, resolver); err != nil {
			reason = err.Error()
		} else {
			found, reason = values, record.check(values)
		}
		verdict := "PASS"
		if reason != "" {
			verdict = "FAIL"
			failed++
		}
		fmt.Fprintf(out, "%s  %s: %s %s\n", verdict, record.label, record.name, record.kind)
		if reason != "" && record.check != nil {
			fmt.Fprintf(out, "      expected: %s\n      found:    %s\n      %s\n",
				record.expected, or(strings.Join(found, "; "), "nothing"), reason)
		} else if reason != "" {
			fmt.Fprintf(out, "      %s\n", reason)
		}
	}
	return failed
}

func runDNS(args []string) error {
	flags := newFlags("dns", "Print the DNS records your mail needs, then check that they are published.\n"+
		"It only reads DNS. Exits 1 if any record fails. See docs/dns.md.")
	chosen := flags.String("domain", "", "another mail domain on this server (default: MAIL_DOMAIN)")
	given := flags.String("ses-dkim-tokens", "", "SES DKIM names for that domain, comma-separated")
	printOnly := flags.Bool("print", false, "print the records, do not check")
	resolver := flags.String("resolver", or(os.Getenv("DNS_RESOLVER"), "1.1.1.1"),
		"IPv4 DNS server to ask, as address[:port]")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	env, err := readEnv(filepath.Join(rootDir, ".env"))
	if err != nil {
		return err
	}
	settings, err := validate(env)
	if err != nil {
		return err
	}
	domain := dnsHost(or(*chosen, settings.MailDomain))
	list := *given
	explicit := false
	flags.Visit(func(f *flag.Flag) { explicit = explicit || f.Name == "ses-dkim-tokens" })
	if !explicit && domain == settings.MailDomain {
		list = env["SES_DKIM_TOKENS"]
	}
	var tokens []string
	for _, token := range strings.Split(list, ",") {
		if token = strings.ToLower(strings.TrimSpace(token)); token != "" {
			tokens = append(tokens, token)
		}
	}
	// Before an install there are no keys to read, and no password to ask for.
	var dkim []dkimKey
	problem := "not known yet: install has not finished on this server. Run sudo ./parewa install, then dns again"
	// restore uses the same file to tell. Without sudo it cannot be seen: carry on.
	if _, err := os.Stat(filepath.Join(secretsDir, "applied")); !errors.Is(err, fs.ErrNotExist) {
		dkim, problem = readDKIM(settings, domain)
	}
	records, err := buildRecords(env, settings, domain, dkim, problem, tokens)
	if err != nil {
		return err
	}
	fmt.Printf("DNS records for %s. Add them where the domain's DNS is managed:\n\n", domain)
	for _, record := range records {
		if record.check == nil {
			fmt.Printf("  ? %s: %s\n", record.name, record.expected)
		} else if record.expected != noRecord {
			fmt.Printf("  %s.  %s  %s\n", record.name, record.kind, record.expected)
		}
	}
	if *printOnly {
		return nil
	}
	fmt.Printf("\nChecking with %s:\n\n", *resolver)
	failed := checkRecords(os.Stdout, records, *resolver)
	fmt.Printf("\n%d passed, %d failed.\n", len(records)-failed, failed)
	if failed > 0 {
		return errExit(1)
	}
	return nil
}
