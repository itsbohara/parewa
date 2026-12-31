package main

// Runs the built parewa program against a real Stalwart and stalwart-cli,
// without Docker. Needs openssl, the Stalwart 1.3.2 and stalwart-cli 2.0.2
// programs for this machine, Pebble (a small ACME test server), and free ports
// 25, 143-995, 8080:
//   STALWART=/path/stalwart STALWART_CLI=/path/stalwart-cli PEBBLE=/path/pebble go test ./cmd/parewa
// Those tests are skipped when the variables are not set.
// Stalwart asks the system resolver for DNSSEC keys before it listens: a
// resolver that does not answer adds about 15 s to each start (ci/dns-stub.py).

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const relayDummy = "dummy-relay-password"

// relay accepts anything and records what reaches it.
type relay struct {
	port     int
	starttls bool
	config   *tls.Config
	mu       sync.Mutex
	lines    []string
}

func newRelay(t *testing.T, cert, key string, starttls bool) *relay {
	certificate, err := tls.LoadX509KeyPair(cert, key)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	r := &relay{port: listener.Addr().(*net.TCPAddr).Port, starttls: starttls,
		config: &tls.Config{Certificates: []tls.Certificate{certificate}}}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go r.session(conn)
		}
	}()
	return r
}

func (r *relay) record(line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, line)
}

func (r *relay) seen() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.lines)
}

func (r *relay) saw(word string) bool {
	return slices.ContainsFunc(r.seen(), func(l string) bool { return strings.Contains(l, word) })
}

func (r *relay) session(conn net.Conn) {
	defer conn.Close()
	stream, secure := bufio.NewReader(conn), false
	send := func(text string) { io.WriteString(conn, text+"\r\n") }
	send("220 relay")
	for {
		line, err := stream.ReadString('\n') // fails when the client refuses our certificate
		if line = strings.TrimSpace(line); err != nil || line == "" {
			return
		}
		r.record(line)
		switch strings.ToUpper(strings.Fields(line)[0]) {
		case "EHLO":
			offer := ""
			if r.starttls && !secure {
				offer = "250-STARTTLS\r\n"
			}
			send("250-relay\r\n" + offer + "250 AUTH PLAIN")
		case "STARTTLS":
			send("220 go")
			conn = tls.Server(conn, r.config)
			stream, secure = bufio.NewReader(conn), true
		case "AUTH":
			send("235 ok")
		case "DATA":
			send("354 go")
			for {
				data, err := stream.ReadString('\n')
				if err != nil || strings.TrimRight(data, "\r\n") == "." {
					break
				}
			}
			r.record("DELIVERED")
			send("250 ok")
		default:
			send("250 ok")
		}
	}
}

func openssl(t *testing.T, args ...string) {
	t.Helper()
	if out, err := exec.Command("openssl", args...).CombinedOutput(); err != nil {
		t.Fatalf("openssl %v: %v\n%s", args, err, out)
	}
}

// certificates makes a trusted CA with a localhost certificate, and a self-signed one.
func certificates(t *testing.T, tmp string) {
	at := func(name string) string { return filepath.Join(tmp, name) }
	san := "subjectAltName=DNS:localhost,IP:127.0.0.1"
	openssl(t, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Test CA",
		"-keyout", at("ca.key"), "-out", at("ca.pem"))
	openssl(t, "req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
		"-keyout", at("good.key"), "-out", at("good.csr"))
	os.WriteFile(at("ext"), []byte(san+"\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n"), 0o600)
	openssl(t, "x509", "-req", "-in", at("good.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"),
		"-CAcreateserial", "-days", "2", "-extfile", at("ext"), "-out", at("good.pem"))
	openssl(t, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost",
		"-addext", san, "-addext", "basicConstraints=critical,CA:FALSE",
		"-keyout", at("self.key"), "-out", at("self.pem"))
}

// harness is a copy of the project with the built program, a fake Docker, a
// test CA and relays.
type harness struct {
	t                *testing.T
	tmp, project     string
	fake             fake
	env              []string
	good, bad, plain *relay
}

func copyFile(t *testing.T, source, target string) {
	t.Helper()
	data, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	os.MkdirAll(filepath.Dir(target), 0o755)
	if err := os.WriteFile(target, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func newHarness(t *testing.T) *harness {
	stalwart, cli, pebble := os.Getenv("STALWART"), os.Getenv("STALWART_CLI"), os.Getenv("PEBBLE")
	if stalwart == "" || cli == "" || pebble == "" {
		t.Skip("set STALWART, STALWART_CLI and PEBBLE")
	}
	tmp := t.TempDir()
	h := &harness{t: t, tmp: tmp, project: filepath.Join(tmp, "project"), fake: fake{filepath.Join(tmp, "fake")}}
	certificates(t, tmp)
	for _, name := range []string{"compose.yaml", "compose.recovery.yaml", "config/stalwart/config.json",
		"config/caddy/Caddyfile"} {
		copyFile(t, filepath.Join("../..", name), filepath.Join(h.project, name))
	}
	build := exec.Command("go", "build", "-o", filepath.Join(h.project, "parewa"), ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}
	for _, dir := range []string{"var/lib/stalwart", "var/lib/snappymail"} {
		os.MkdirAll(filepath.Join(h.fake.dir, dir), 0o755)
	}
	os.WriteFile(filepath.Join(h.fake.dir, "config.json"),
		[]byte(fmt.Sprintf(`{"@type":"RocksDb","path":"%s/db/"}`, h.fake.dir)), 0o600)

	// Pebble, so that creating the ACME account needs no internet.
	config, _ := json.Marshal(m{"pebble": m{"listenAddress": "127.0.0.1:14000",
		"managementListenAddress": "127.0.0.1:15000", "certificate": tmp + "/good.pem",
		"privateKey": tmp + "/good.key", "httpPort": 5002, "tlsPort": 5001}})
	os.WriteFile(filepath.Join(tmp, "pebble.json"), config, 0o600)
	server := exec.Command(pebble, "-config", filepath.Join(tmp, "pebble.json"))
	server.Env = append(os.Environ(), "PEBBLE_WFE_NONCEREJECT=0")
	if err := server.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		server.Process.Kill()
		server.Wait()
	})
	// The installer registers an ACME account at once, so Pebble must be listening.
	for attempt := 0; ; attempt++ {
		conn, err := net.Dial("tcp", "127.0.0.1:14000")
		if err == nil {
			conn.Close()
			break
		}
		if attempt == 100 {
			t.Fatal("Pebble did not start:", err)
		}
		time.Sleep(100 * time.Millisecond)
	}

	h.good = newRelay(t, tmp+"/good.pem", tmp+"/good.key", true)
	h.bad = newRelay(t, tmp+"/self.pem", tmp+"/self.key", true)
	h.plain = newRelay(t, tmp+"/good.pem", tmp+"/good.key", false)

	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range os.Environ() {
		key, _, _ := strings.Cut(item, "=")
		if !strings.HasSuffix(strings.ToLower(key), "_proxy") {
			h.env = append(h.env, item)
		}
	}
	h.env = append(h.env, "PAREWA_COMPOSE='"+self+"' fake-compose", "PAREWA_CLI="+cli, "FAKE_DIR="+h.fake.dir,
		fmt.Sprintf("PAREWA_SERVICE_UID=%d", os.Getuid()),
		"PAREWA_RELAY_SECRET_PATH="+h.project+"/secrets/relay_password",
		"PAREWA_BACKUP_SECRET_PATH="+h.project+"/secrets/backup_secret_key",
		"PAREWA_BACKUP_KEY_PATH="+h.project+"/secrets/backup_key",
		"PAREWA_SYSTEMD_DIR="+tmp, "SSL_CERT_FILE="+tmp+"/ca.pem", "RELAY_PASSWORD="+relayDummy)
	h.settings(h.good)
	t.Cleanup(h.fake.stop)
	return h
}

func (h *harness) settings(r *relay) {
	h.write(".env", "MAIL_DOMAIN=example.test\nMAIL_HOSTNAME=mail.example.test\n"+
		"WEBMAIL_HOSTNAME=webmail.example.test\nACME_EMAIL=admin@example.test\n"+
		"ACME_DIRECTORY=https://localhost:14000/dir\nRELAY_PROVIDER=smtp\n"+
		fmt.Sprintf("RELAY_HOST=localhost\nRELAY_PORT=%d\nRELAY_USERNAME=relayuser\n", r.port))
}

func (h *harness) path(name string) string { return filepath.Join(h.project, name) }

func (h *harness) read(name string) string {
	h.t.Helper()
	data, err := os.ReadFile(h.path(name))
	if err != nil {
		h.t.Fatal(err)
	}
	return string(data)
}

func (h *harness) write(name, text string) {
	h.t.Helper()
	if err := os.WriteFile(h.path(name), []byte(text), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) fakeFile(name string) string {
	data, _ := os.ReadFile(filepath.Join(h.fake.dir, name))
	return string(data)
}

type ran struct {
	code           int
	stdout, stderr string
}

func (h *harness) command(env []string, args ...string) *exec.Cmd {
	cmd := exec.Command(h.path("parewa"), args...)
	cmd.Env = append(slices.Clone(h.env), env...)
	return cmd
}

func (h *harness) parewa(env []string, args ...string) ran {
	h.t.Helper()
	cmd := h.command(env, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil && cmd.ProcessState == nil {
		h.t.Fatal(err)
	}
	return ran{cmd.ProcessState.ExitCode(), stdout.String(), stderr.String()}
}

func (h *harness) ok(env []string, args ...string) string {
	h.t.Helper()
	r := h.parewa(env, args...)
	if r.code != 0 {
		h.t.Fatalf("parewa %v exited %d\n%s%s\n%s", args, r.code, r.stdout, r.stderr, h.log())
	}
	return r.stdout
}

func (h *harness) log() string {
	text := h.fakeFile("stalwart.log")
	return text[max(0, len(text)-3000):]
}

func (h *harness) admin() string { return h.read("secrets/admin_password") }

func (h *harness) cli(args ...string) string {
	h.t.Helper()
	cmd := exec.Command(os.Getenv("STALWART_CLI"), args...)
	cmd.Env = append(slices.Clone(h.env), "STALWART_URL="+api, "STALWART_USER=admin@example.test",
		"STALWART_PASSWORD="+h.admin())
	out, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		errors.As(err, &exit)
		h.t.Fatalf("stalwart-cli %v: %v %s%s", args, err, out, exit.Stderr)
	}
	return string(out)
}

func (h *harness) ids(kind string) []string {
	var ids []string
	for _, line := range strings.Split(h.cli("query", kind, "--json", "--fields", "id"), "\n") {
		var o object
		if strings.HasPrefix(line, "{") && json.Unmarshal([]byte(line), &o) == nil {
			ids = append(ids, o.ID)
		}
	}
	slices.Sort(ids)
	return ids
}

func (h *harness) calls() []string {
	return strings.Split(strings.TrimRight(h.fakeFile("calls.log"), "\n"), "\n")
}

func (h *harness) until(condition func() bool, what string) {
	h.t.Helper()
	for range 150 {
		if condition() {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	h.t.Fatalf("timed out waiting for %s\n%s", what, h.log())
}
