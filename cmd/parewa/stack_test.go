package main

// Checks of the Compose file and the Caddy routing, without starting
// containers. Needs Docker Compose, caddy and openssl. Override the commands
// with COMPOSE="docker-compose" CADDY=/path/to/caddy. Skipped without them.

import (
	"crypto/tls"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

const mailName, webName = "mail.example.com", "webmail.example.com"

func compose(t *testing.T, envFile string) ([]byte, string, error) {
	command := shellSplit(or(os.Getenv("COMPOSE"), "docker compose"))
	if _, err := exec.LookPath(command[0]); err != nil {
		t.Skip("no Docker Compose; set COMPOSE")
	}
	cmd := exec.Command(command[0], append(command[1:], "-f", "../../compose.yaml", "--env-file", envFile,
		"config", "--format", "json")...)
	cmd.Env = slices.DeleteFunc(os.Environ(), func(item string) bool {
		key, _, _ := strings.Cut(item, "=")
		return key == "MAIL_HOSTNAME" || key == "WEBMAIL_HOSTNAME" || key == "ACME_EMAIL"
	})
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	return out, stderr.String(), err
}

func TestPublishedPortsAndPins(t *testing.T) {
	out, stderr, err := compose(t, "../../.env.example")
	if err != nil {
		t.Fatal(err, stderr)
	}
	var config struct {
		Services map[string]struct {
			Image string
			Ports []struct {
				HostIP    string `json:"host_ip"`
				Published string
				Protocol  string
			}
		}
	}
	if err := json.Unmarshal(out, &config); err != nil {
		t.Fatal(err)
	}
	var public, loopback []string
	pinned := regexp.MustCompile(`:[^@:]+@sha256:[0-9a-f]{64}$`)
	for name, service := range config.Services {
		if !pinned.MatchString(service.Image) {
			t.Error("not pinned:", name)
		}
		for _, port := range service.Ports {
			entry := name + " " + port.Published + "/" + or(port.Protocol, "tcp")
			if port.HostIP == "127.0.0.1" {
				loopback = append(loopback, entry)
			} else {
				public = append(public, entry)
			}
		}
	}
	slices.Sort(public)
	slices.Sort(loopback)
	want := []string{"caddy 443/tcp", "caddy 443/udp", "caddy 80/tcp", "stalwart 25/tcp", "stalwart 465/tcp",
		"stalwart 993/tcp"}
	if !reflect.DeepEqual(public, want) {
		t.Error("public:", public)
	}
	// The setup wizard and webmail admin must never be public.
	if !reflect.DeepEqual(loopback, []string{"snappymail 8888/tcp", "stalwart 8080/tcp"}) {
		t.Error("loopback:", loopback)
	}
}

func TestMissingSettingsAreRefused(t *testing.T) {
	if _, stderr, err := compose(t, os.DevNull); err == nil || !strings.Contains(stderr, "in .env") {
		t.Error(err, stderr)
	}
}

func freePort(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return strconv.Itoa(l.Addr().(*net.TCPAddr).Port)
}

// Runs the real Caddyfile with stub upstreams and local certificates.
type routing struct {
	t    *testing.T
	mu   sync.Mutex
	seen [][2]string
}

func (r *routing) stub(name, cert, key string) string {
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		r.mu.Lock()
		r.seen = append(r.seen, [2]string{name, q.URL.RequestURI()})
		r.mu.Unlock()
		io.WriteString(w, name)
	}))
	if cert != "" {
		certificate, err := tls.LoadX509KeyPair(cert, key)
		if err != nil {
			r.t.Fatal(err)
		}
		server.TLS = &tls.Config{Certificates: []tls.Certificate{certificate}}
		server.StartTLS()
	} else {
		server.Start()
	}
	r.t.Cleanup(server.Close)
	return server.Listener.Addr().String()
}

func request(port, host, path string, secure bool) (int, string, error) {
	client := &http.Client{Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{DisableKeepAlives: true,
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true, ServerName: host}}}
	scheme := "http"
	if secure {
		scheme = "https"
	}
	req, err := http.NewRequest("GET", scheme+"://127.0.0.1:"+port+"/", nil)
	if err != nil {
		return 0, "", err
	}
	// Send the path exactly as written, dot segments and all.
	route, query, _ := strings.Cut(path, "?")
	req.URL.Opaque, req.URL.RawQuery, req.Host = route, query, host
	response, err := client.Do(req)
	if err != nil {
		return 0, "", err
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	return response.StatusCode, string(body), err
}

type ports struct{ http, https string }

func TestRouting(t *testing.T) {
	caddy := or(os.Getenv("CADDY"), "caddy")
	if _, err := exec.LookPath(caddy); err != nil {
		t.Skip("no caddy; set CADDY")
	}
	r := &routing{t: t}
	tmp := t.TempDir()
	selfSigned := func(name string) (string, string) {
		cert, key := filepath.Join(tmp, name+".crt"), filepath.Join(tmp, name+".key")
		openssl(t, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
			"-nodes", "-days", "1", "-subj", "/CN="+mailName, "-addext", "subjectAltName=DNS:"+mailName,
			"-keyout", key, "-out", cert)
		return cert, key
	}
	trusted, trustedKey := selfSigned("trusted")
	untrusted, untrustedKey := selfSigned("untrusted")
	setup, webmail := r.stub("setup-listener", "", ""), r.stub("webmail", "", "")
	good, bad := r.stub("stalwart-https", trusted, trustedKey), r.stub("impostor", untrusted, untrustedKey)

	// One Caddy per state of Stalwart's HTTPS listener.
	start := func(name, https string) ports {
		p := ports{freePort(t), freePort(t)}
		data, err := os.ReadFile("../../config/caddy/Caddyfile")
		if err != nil {
			t.Fatal(err)
		}
		config := string(data)
		for _, change := range [][2]string{{"stalwart:8080", setup}, {"stalwart:443", https},
			{"snappymail:8888", webmail}, {"email {$ACME_EMAIL}", "local_certs\n\tskip_install_trust\n\tadmin off\n\thttp_port " +
				p.http + "\n\thttps_port " + p.https}} {
			if !strings.Contains(config, change[0]) {
				t.Fatal("not in the Caddyfile:", change[0])
			}
			config = strings.ReplaceAll(config, change[0], change[1])
		}
		path := filepath.Join(tmp, name+".Caddyfile")
		os.WriteFile(path, []byte(config), 0o600)
		cmd := exec.Command(caddy, "run", "--config", path, "--adapter", "caddyfile")
		cmd.Env = append(os.Environ(), "MAIL_HOSTNAME="+mailName, "WEBMAIL_HOSTNAME="+webName,
			"SSL_CERT_FILE="+trusted, "XDG_DATA_HOME="+filepath.Join(tmp, name),
			"XDG_CONFIG_HOME="+filepath.Join(tmp, name))
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { cmd.Process.Signal(syscall.SIGTERM); cmd.Wait() })
		for range 100 {
			if _, _, err := request(p.https, mailName, "/", true); err == nil {
				return p
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("caddy did not start for", name)
		return p
	}
	up, impostor, setupMode := start("up", good), start("impostor", bad), start("setup", "127.0.0.1:"+freePort(t))
	reset := func() { r.mu.Lock(); r.seen = nil; r.mu.Unlock() }
	want := func(t *testing.T, port, host, path string, secure bool, status int, body string) {
		t.Helper()
		got, text, err := request(port, host, path, secure)
		if err != nil || got != status || body != "" && text != body {
			t.Error(host, path, got, text, err)
		}
	}
	const challenge = "/.well-known/acme-challenge/"

	t.Run("happy path", func(t *testing.T) {
		want(t, up.https, mailName, "/admin", true, 200, "stalwart-https")
		want(t, up.https, webName, "/", true, 200, "webmail")
		want(t, up.http, mailName, challenge+"token", false, 200, "setup-listener")
		want(t, up.http, mailName, "/admin", false, 301, "")
	})
	t.Run("setup listener is not public", func(t *testing.T) {
		reset()
		for _, path := range []string{"/", "/admin", "/api", "/jmap/"} {
			want(t, setupMode.https, mailName, path, true, 502, "")
		}
		for _, path := range []string{"/admin", challenge + "../../admin", challenge + "%2e%2e/%2e%2e/admin"} {
			if _, _, err := request(setupMode.http, mailName, path, false); err != nil {
				t.Error(err)
			}
		}
		for _, s := range r.seen {
			if !strings.HasPrefix(s[1], challenge) || strings.Contains(s[1], "..") {
				t.Error("reached the setup listener:", s)
			}
		}
	})
	t.Run("unverified upstream certificate is refused", func(t *testing.T) {
		reset()
		want(t, impostor.https, mailName, "/admin", true, 502, "")
		if len(r.seen) != 0 {
			t.Error(r.seen)
		}
	})
	t.Run("webmail admin is refused", func(t *testing.T) {
		reset()
		for _, path := range []string{"/?admin", "/?/admin", "/?//admin/", "/?admin&x=1", "/index.php?admin"} {
			want(t, up.https, webName, path, true, 403, "")
		}
		if len(r.seen) != 0 {
			t.Error(r.seen)
		}
	})
}

// Stalwart reads a leading "_", "$" or "{" as a password hash. A base64 password
// failed that way in 1 of 64 installs.
func TestRecoveryPasswordIsNeverReadAsAHash(t *testing.T) {
	for range 1000 {
		if password := recoveryPassword(); len(password) != 64 || strings.Trim(password, "0123456789abcdef") != "" {
			t.Fatalf("unsafe recovery password %q", password)
		}
	}
}
