package main

// Backup, upload-only credentials and restore, against a real Stalwart and a
// local S3 stand-in. The stand-in checks which access key is used, not request
// signatures (TestS3Signature covers those).

import (
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type s3Call struct{ user, method, key string }

// fakeS3: key "uploader" may only PUT; key "reader" may also list and download.
type fakeS3 struct {
	*httptest.Server
	mu      sync.Mutex
	objects map[string][]byte
	log     []s3Call
}

func newFakeS3(t *testing.T) *fakeS3 {
	s := &fakeS3{objects: map[string][]byte{}}
	credential := regexp.MustCompile(`Credential=([^/]+)/`)
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := ""
		if found := credential.FindStringSubmatch(r.Header.Get("Authorization")); found != nil {
			user = found[1]
		}
		key := strings.TrimLeft(strings.TrimPrefix(r.URL.Path, "/parewa-test"), "/")
		body, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		defer s.mu.Unlock()
		s.log = append(s.log, s3Call{user, r.Method, key})
		switch {
		case r.Method == "PUT" && r.Header.Get("Content-Type") == "application/x-www-form-urlencoded":
			w.WriteHeader(400) // moto decodes such a body and stores something else
		case user == "uploader" && r.Method == "PUT":
			s.objects[key] = body
			w.Header().Set("ETag", `"0"`)
		case user == "reader" && r.Method == "GET" && key != "":
			if data, ok := s.objects[key]; ok {
				w.Write(data)
			} else {
				w.WriteHeader(404)
			}
		case user == "reader" && r.Method == "GET":
			var items []string
			for name := range s.objects {
				if strings.HasPrefix(name, r.URL.Query().Get("prefix")) {
					items = append(items, name)
				}
			}
			slices.Sort(items)
			io.WriteString(w, "<ListBucketResult>")
			for _, name := range items {
				io.WriteString(w, "<Contents><Key>"+html.EscapeString(name)+"</Key></Contents>")
			}
			io.WriteString(w, "</ListBucketResult>")
		default:
			w.WriteHeader(403)
			io.WriteString(w, "<Error><Code>AccessDenied</Code></Error>")
		}
	}))
	t.Cleanup(s.Close)
	return s
}

func (s *fakeS3) count(match string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for key := range s.objects {
		if strings.Contains(key, match) {
			n++
		}
	}
	return n
}

// subjects reads the INBOX over IMAP.
func (h *harness) subjects() []string {
	h.t.Helper()
	var conn *tls.Conn
	h.until(func() bool { // `up -d` does not wait for the listener
		var err error
		conn, err = tls.Dial("tcp", "127.0.0.1:993", &tls.Config{InsecureSkipVerify: true})
		return err == nil
	}, "IMAP")
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(20 * time.Second))
	var buffer []byte
	chunk := make([]byte, 4096)
	command := func(tag, line string) string {
		if line != "" {
			io.WriteString(conn, tag+" "+line+"\r\n")
		}
		done := regexp.MustCompile(`(?m)^` + regexp.QuoteMeta(tag) + ` (OK|NO|BAD)[^\n]*\n`)
		for {
			if at := done.FindSubmatchIndex(buffer); at != nil {
				reply := string(buffer[:at[1]])
				if string(buffer[at[2]:at[3]]) != "OK" {
					h.t.Fatal("IMAP:", reply)
				}
				buffer = buffer[at[1]:]
				return reply
			}
			n, err := conn.Read(chunk)
			if err != nil {
				h.t.Fatal(err)
			}
			buffer = append(buffer, chunk[:n]...)
		}
	}
	command("a", `LOGIN "admin@example.test" "`+h.admin()+`"`)
	selected := command("b", "SELECT INBOX")
	exists := regexp.MustCompile(`\* ([0-9]+) EXISTS`).FindStringSubmatch(selected)
	if exists == nil {
		h.t.Fatal(selected)
	}
	if n, _ := strconv.Atoi(exists[1]); n == 0 {
		return []string{}
	}
	fetched := command("c", "FETCH 1:* (BODY[HEADER.FIELDS (SUBJECT)])")
	return regexp.MustCompile(`Subject: [^\r\n]*`).FindAllString(fetched, -1)
}

const uploadDummy = "dummy-upload-secret"

func TestBackupAndRestore(t *testing.T) {
	h := newHarness(t)
	s3 := newFakeS3(t)
	h.write(".env", h.read(".env")+"BACKUP_BUCKET=parewa-test\nBACKUP_REGION=us-east-1\n"+
		"BACKUP_ACCESS_KEY_ID=uploader\nBACKUP_ENDPOINT="+s3.URL+"\n")
	h.env = append(h.env, "BACKUP_SECRET_ACCESS_KEY="+uploadDummy)
	read := []string{"RESTORE_ACCESS_KEY_ID=reader", "RESTORE_SECRET_ACCESS_KEY=dummy-read-secret"}
	oldKey := filepath.Join(h.tmp, "offline_key")
	step := func(name string, test func(t *testing.T)) {
		if !t.Run(name, func(t *testing.T) { h.t = t; test(t) }) {
			t.FailNow()
		}
	}

	step("install configures encrypted upload-only backups", func(t *testing.T) {
		out := h.ok(nil, "install")
		if !strings.Contains(out, "OFF THIS SERVER") {
			t.Error(out)
		}
		if strings.Contains(out+h.fakeFile("calls.log")+h.read(".env"), uploadDummy) {
			t.Error("the upload secret shows")
		}
		service, _ := os.ReadFile(h.tmp + "/parewa-backup.service")
		timer, _ := os.ReadFile(h.tmp + "/parewa-backup.timer")
		binary, _ := filepath.EvalSymlinks(h.path("parewa"))
		if !strings.Contains(string(service), `ExecStart="`+binary+`" backup`+"\n") ||
			!strings.Contains(string(timer), "03:30:00 UTC") {
			t.Errorf("%s\n%s", service, timer)
		}
		var retention struct {
			BackupTarget        map[string]any `json:"backupTarget"`
			BackupEncryptionKey any            `json:"backupEncryptionKey"`
		}
		json.Unmarshal([]byte(h.cli("get", "DataRetention", "--json")), &retention)
		if retention.BackupTarget["@type"] != "S3" || retention.BackupEncryptionKey == nil {
			t.Error(retention)
		}
		h.ok(nil, "install", "--force")
		if n := len(h.ids("SymmetricKey")); n != 1 {
			t.Error(n, "symmetric keys")
		}
	})

	step("backup now is encrypted and only uploads", func(t *testing.T) {
		h.send("admin@example.test")
		h.until(func() bool { return slices.Contains(h.subjects(), "Subject: test") }, "local delivery")
		os.MkdirAll(h.fake.dir+"/var/lib/snappymail/_data_", 0o755)
		os.WriteFile(h.fake.dir+"/var/lib/snappymail/_data_/contacts.txt", []byte("webmail-only-data"), 0o600)
		h.ok(nil, "backup", "--now")
		if s3.count("/manifest.json") == 0 || s3.count("/webmail/") == 0 {
			t.Error("missing uploads")
		}
		for _, c := range s3.log {
			if c.user != "uploader" || c.method != "PUT" {
				t.Error("unexpected request", c)
			}
		}
		for name, data := range s3.objects {
			if bytes.Contains(data, []byte("webmail-only-data")) {
				t.Error("plain text in", name)
			}
		}
	})

	step("a failed backup shows until one succeeds", func(t *testing.T) {
		if out := h.ok(nil, "backup", "--status"); !strings.Contains(out, "succeeded") {
			t.Error(out)
		}
		env := h.read(".env")
		defer h.write(".env", env)
		h.write(".env", strings.ReplaceAll(env, "BACKUP_ACCESS_KEY_ID=uploader", "BACKUP_ACCESS_KEY_ID=revoked"))
		if r := h.parewa(nil, "backup"); r.code != 1 || !strings.Contains(r.stderr, "403") {
			t.Fatal(r)
		}
		h.write(".env", env)
		for _, args := range [][]string{{"backup", "--status"}, {"dns", "--print"}, {"install"}} {
			r := h.parewa(nil, args...)
			if !strings.Contains(r.stderr, "the last backup FAILED") || !strings.Contains(r.stderr, "403") {
				t.Error(args, r)
			}
		}
		h.ok(nil, "backup")
		h.ok(nil, "backup", "--status")
		if r := h.parewa(nil, "install"); r.code != 0 || strings.Contains(r.stderr, "WARNING") {
			t.Error(r)
		}
	})

	step("without a terminal a changed admin password comes from the environment", func(t *testing.T) {
		current := h.admin()
		os.Chmod(h.path("secrets/admin_password"), 0o600)
		h.write("secrets/admin_password", "no-longer-the-password") // as after a change
		defer h.write("secrets/admin_password", current)
		given := []string{"PAREWA_ADMIN_PASSWORD=" + current}
		if r := h.parewa(nil, "backup", "--now"); r.code != 1 || !strings.Contains(r.stderr, "set PAREWA_ADMIN_PASSWORD") {
			t.Error(r)
		}
		if out := h.ok(nil, "dns", "--print"); !strings.Contains(out, "set PAREWA_ADMIN_PASSWORD") {
			t.Error(out)
		}
		h.ok(given, "backup", "--now")
		if out := h.ok(given, "dns", "--print"); !strings.Contains(out, "v=DKIM1") {
			t.Error(out)
		}
	})

	step("yesterday's mail backup does not hide today's failure", func(t *testing.T) {
		log := h.fake.dir + "/stalwart.log"
		saved, err := os.ReadFile(log)
		if err != nil {
			t.Fatal(err)
		}
		defer os.WriteFile(log, saved, 0o600)
		// What the 03:30 run sees when 03:00 failed: the last success is 24.5 hours old.
		stamp := time.Now().UTC().Add(-24*time.Hour - 30*time.Minute).Format("2006-01-02T15:04:05Z")
		os.WriteFile(log, []byte(stamp+" INFO ("+success+")\n"), 0o600)
		if r := h.parewa(nil, "backup"); r.code != 1 || !strings.Contains(r.stderr, "last 24 hours") {
			t.Error(r)
		}
		if r := h.parewa(nil, "backup", "--status"); r.code != 1 {
			t.Error(r)
		}
	})

	step("restore onto a clean server", func(t *testing.T) {
		os.WriteFile(oldKey, []byte(h.read("secrets/backup_key")), 0o600)
		oldPassword := h.admin()
		// Lose the server: data, webmail data and every secret.
		h.fake.stop()
		for _, dir := range []string{h.fake.dir + "/db", h.fake.dir + "/var", h.path("secrets")} {
			os.RemoveAll(dir)
		}
		os.MkdirAll(h.fake.dir+"/var/lib/stalwart", 0o755)
		os.MkdirAll(h.fake.dir+"/var/lib/snappymail", 0o755)
		h.ok(nil, "install")
		if h.admin() == oldPassword || len(h.subjects()) != 0 {
			t.Fatal("not a clean server")
		}
		// The new server uploads its own, newer backup with another key. Restore must skip it.
		time.Sleep(time.Second)
		h.ok(nil, "backup", "--now")
		if listed := strings.Fields(h.ok(read, "restore", "--list")); len(listed) < 2 {
			t.Fatal(listed)
		}

		wrong := filepath.Join(h.tmp, "wrong_key")
		os.WriteFile(wrong, []byte(strings.Repeat("A", 43)+"="), 0o600)
		newKey, newPassword := h.read("secrets/backup_key"), h.admin()
		stuck := h.parewa(append(slices.Clone(read), "FAKE_UP_FAILS=yes"), "restore", "--key-file", wrong, "--yes")
		if stuck.code != 1 || !strings.Contains(stuck.stderr, "opens none") ||
			!strings.Contains(stuck.stderr, "did not start again") ||
			!strings.Contains(stuck.stderr, "port is already allocated") || h.fake.pid() != 0 {
			t.Fatal("a failed restart was not reported", stuck)
		}
		marker := h.read("secrets/applied")
		refused := h.parewa(read, "restore", "--key-file", wrong, "--yes")
		if refused.code == 0 || !strings.Contains(refused.stderr, "opens none") {
			t.Fatal(refused)
		}
		if h.read("secrets/applied") != marker || strings.Contains(refused.stderr, "did not finish") {
			t.Error("nothing was replaced, so settings are still applied", refused)
		}
		if strings.Contains(refused.stderr, "did not start") {
			t.Error(refused)
		}
		if h.fake.mode() != "normal" || h.fake.pid() == 0 || h.read("secrets/backup_key") != newKey ||
			h.admin() != newPassword || len(h.subjects()) != 0 {
			t.Fatal("a wrong key changed the server")
		}
		if exists(h.path("secrets/restore_key")) || exists(h.path(".cache/restore")) {
			t.Error("left the key or the staging folder behind")
		}

		out := h.ok(read, "restore", "--key-file", oldKey, "--yes")
		if !strings.Contains(out, "made with another key") {
			t.Error(out)
		}
		os.Remove(h.path("secrets/admin_password"))
		h.write("secrets/admin_password", oldPassword)
		if got := h.subjects(); !slices.Equal(got, []string{"Subject: test"}) {
			t.Error(got)
		}
		if h.fakeFile("var/lib/snappymail/_data_/contacts.txt") != "webmail-only-data" {
			t.Error("webmail data is missing")
		}
		old, _ := os.ReadFile(oldKey)
		if h.read("secrets/backup_key") != string(old) || h.read(".env.restored") == "" {
			t.Error("backup key or .env.restored")
		}
		if exists(h.path("secrets/restore_key")) || exists(h.path(".cache/restore")) {
			t.Error("left the key or the staging folder behind")
		}
	})

	// The data is replaced with the mail services stopped, then install runs again.
	// Here it fails before it gets as far as starting them.
	step("mail comes back when reapplying settings fails after a restore", func(t *testing.T) {
		password := h.admin() // each restore removes the file
		defer h.write("secrets/admin_password", password)
		for _, failure := range []string{"yes", "interrupt"} {
			r := h.parewa(append(slices.Clone(read), "FAKE_VERSION_FAILS="+failure),
				"restore", "--key-file", oldKey, "--yes")
			if r.code == 0 || h.fake.pid() == 0 || h.fake.mode() != "normal" {
				t.Fatal(failure, "mail was left down", r)
			}
			if !strings.Contains(r.stderr, "sudo ./parewa install") || strings.Contains(r.stderr, "WARNING: the mail") {
				t.Error(failure, r)
			}
		}
		down := h.parewa(append(slices.Clone(read), "FAKE_VERSION_FAILS=yes", "FAKE_UP_FAILS=yes"),
			"restore", "--key-file", oldKey, "--yes")
		if down.code == 0 || h.fake.pid() != 0 || !strings.Contains(down.stderr, "mail may be down") ||
			!strings.Contains(down.stderr, "port is already allocated") {
			t.Fatal("mail is down without a warning", down)
		}
		// A plain install must not take the restored server for a configured one.
		calls := len(h.calls())
		if out := h.ok(nil, "install"); strings.Contains(out, "nothing to change") ||
			!slices.ContainsFunc(h.calls()[calls:], func(c string) bool { return strings.HasPrefix(c, "recovery up") }) {
			t.Error("the settings were not reapplied", out)
		}
	})

	step("a restore that stops after replacing data says to restore again", func(t *testing.T) {
		password := h.admin() // each restore removes the file
		defer h.write("secrets/admin_password", password)
		contacts := h.fake.dir + "/var/lib/snappymail/_data_/contacts.txt"
		for _, failure := range []string{"FAKE_RESTORE_FAILS=yes", "FAKE_UNPACK_FAILS=yes", "FAKE_UNPACK_FAILS=interrupt"} {
			h.write("secrets/applied", "applied before this restore")
			os.Remove(contacts)
			r := h.parewa(append(slices.Clone(read), failure), "restore", "--key-file", oldKey, "--yes")
			if r.code == 0 || h.fake.pid() == 0 || h.fake.mode() != "normal" {
				t.Fatal(failure, "mail was left down", r)
			}
			if !strings.Contains(r.stderr, "`sudo ./parewa restore` again") {
				t.Error(failure, "does not say what to run", r)
			}
			webmail := strings.Contains(r.stderr, "webmail data may not have been restored")
			if webmail != strings.HasPrefix(failure, "FAKE_UNPACK") {
				t.Error(failure, r)
			}
			if h.read("secrets/applied") != "" {
				t.Error(failure, "a plain install would say there is nothing to change")
			}
		}
		h.ok(read, "restore", "--key-file", oldKey, "--yes")
		if h.fakeFile("var/lib/snappymail/_data_/contacts.txt") != "webmail-only-data" {
			t.Error("running restore again did not bring webmail data back")
		}
	})

	step("mail that is unhealthy after the settings were applied", func(t *testing.T) {
		for _, failure := range []string{"once", "always"} {
			r := h.parewa([]string{"FAKE_WAIT_FAILS=" + failure}, "install", "--force")
			if r.code == 0 || !strings.Contains(r.stdout, "Starting the mail services") ||
				!strings.Contains(r.stderr, "container is unhealthy") {
				t.Fatal(failure, "did not fail after applying", r)
			}
			if warned := strings.Contains(r.stderr, "mail may be down"); warned != (failure == "always") {
				t.Error(failure, "wrong warning", r)
			}
			if failure == "once" && (h.fake.pid() == 0 || h.fake.mode() != "normal") {
				t.Error("mail was not started again", r)
			}
			if h.read("secrets/applied") != "" {
				t.Error(failure, "the settings count as applied")
			}
		}
		if out := h.ok(nil, "install"); strings.Contains(out, "nothing to change") || h.fake.mode() != "normal" {
			t.Error(out)
		}
	})

	step("a failed reconfiguration says when mail did not restart", func(t *testing.T) {
		r := h.parewa([]string{"FAKE_UP_FAILS=yes"}, "install", "--force")
		if r.code == 0 || h.fake.pid() != 0 || !strings.Contains(r.stderr, "mail may be down") {
			t.Fatal("mail is down without a warning", r)
		}
		h.ok(nil, "install")
		if h.fake.pid() == 0 || h.fake.mode() != "normal" {
			t.Error("mail did not come back")
		}
	})

	step("restore needs confirmation", func(t *testing.T) {
		calls := len(h.calls())
		r := h.parewa(nil, "restore", "--key-file", oldKey, "--from", h.tmp)
		if r.code == 0 || !strings.Contains(r.stderr, "not confirmed") || len(h.calls()) != calls {
			t.Error(r)
		}
	})

	step("turning backups off", func(t *testing.T) {
		h.write(".env", strings.ReplaceAll(h.read(".env"), "BACKUP_BUCKET=parewa-test", "BACKUP_BUCKET="))
		h.ok(nil, "install")
		if out := h.cli("get", "DataRetention", "--json"); !strings.Contains(out, `"Disabled"`) {
			t.Error(out)
		}
		if exists(h.tmp+"/parewa-backup.timer") || exists(h.tmp+"/parewa-backup.service") {
			t.Error("the timer is still there")
		}
	})
}

func TestTamperingAndWrongKeyAreRefused(t *testing.T) {
	secret := bytes.Repeat([]byte("secret mail "), 100)
	blob, err := encrypt(secret, "key-one")
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(blob, []byte("secret mail")) {
		t.Error("plain text")
	}
	if got, err := decrypt(blob, "key-one\n"); err != nil || !bytes.Equal(got, secret) {
		t.Fatal(err)
	}
	changed := bytes.Clone(blob)
	changed[40] ^= 1
	for _, c := range []struct {
		data []byte
		key  string
	}{{blob, "key-two"}, {changed, "key-one"}, {blob[:20], "key-one"}, {nil, "key-one"}} {
		if _, err := decrypt(c.data, c.key); !errors.Is(err, errWrongKey) {
			t.Error("accepted:", err)
		}
	}
}

// A webmail archive written by the Python backup.py (dummy key).
func TestOpensAPythonBackup(t *testing.T) {
	blob, err := os.ReadFile("testdata/python-backup.enc")
	if err != nil {
		t.Fatal(err)
	}
	data, err := decrypt(blob, strings.Repeat("A", 43)+"=")
	if err != nil {
		t.Fatal(err)
	}
	files, err := unpack(data)
	if err != nil {
		t.Fatal(err)
	}
	if string(files["env"]) != "MAIL_DOMAIN=example.test\n" ||
		!bytes.Contains(files["snappymail.tar"], []byte("webmail-only-data")) {
		t.Error(files)
	}
}

// The encrypted body is exactly what `openssl enc` reads and writes.
func TestBodyMatchesOpenssl(t *testing.T) {
	if _, err := exec.LookPath("openssl"); err != nil {
		t.Skip("no openssl")
	}
	secret := bytes.Repeat([]byte("secret mail "), 1000)
	blob, err := encrypt(secret, "key-one")
	if err != nil {
		t.Fatal(err)
	}
	passphrase, _ := deriveKeys("key-one")
	cmd := exec.Command("openssl", "enc", "-d", "-aes-256-ctr", "-pbkdf2", "-pass", "env:PAREWA_PASS")
	cmd.Env = append(os.Environ(), "PAREWA_PASS="+passphrase)
	cmd.Stdin = bytes.NewReader(blob[len(magic) : len(blob)-32])
	if out, err := cmd.Output(); err != nil || !bytes.Equal(out, secret) {
		t.Fatal("openssl cannot read it:", err)
	}
}

// Signatures made by the Python s3.py at the same moment.
func TestS3Signature(t *testing.T) {
	s3Now = func() time.Time { return time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC) }
	old := s3Client.Transport
	var seen []string
	s3Client.Transport = transport(func(r *http.Request) (*http.Response, error) {
		seen = append(seen, r.Method+" "+r.URL.String()+" "+r.Header.Get("Authorization"))
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("<ListBucketResult/>"))}, nil
	})
	defer func() { s3Now, s3Client.Transport = time.Now, old }()
	b := &Bucket{"https://s3.example.test:9000", "eu-west-1", "bkt", "AKEXAMPLE", "dummy-secret"}
	b.put("mail.example.test/webmail/a b+c.enc", []byte("hello"))
	b.get("mail.example.test/backup-1/manifest.json")
	b.request("GET", "", []pair{{"list-type", "2"}, {"prefix", "mail.example.test/"},
		{"continuation-token", "a+/=b"}}, nil)

	const credential = " AWS4-HMAC-SHA256 Credential=AKEXAMPLE/20260102/eu-west-1/s3/aws4_request, SignedHeaders="
	const read = "host;x-amz-content-sha256;x-amz-date, Signature="
	want := []string{
		"PUT https://s3.example.test:9000/bkt/mail.example.test/webmail/a%20b%2Bc.enc" + credential +
			"content-type;" + read + "d44589c3d323e28893b5d49663387686ab890d462eb3521e38dda1d31ad55706",
		"GET https://s3.example.test:9000/bkt/mail.example.test/backup-1/manifest.json" + credential +
			read + "feaaaf25254f82b556ad4fee65aae33951704624b4f9eab914834dd6d3c9c321",
		"GET https://s3.example.test:9000/bkt?continuation-token=a%2B%2F%3Db&list-type=2&prefix=mail.example.test%2F" +
			credential + read + "f46b2dd816a3554735170dd838dcd97b7628c78621ac600ac08945649aece32c",
	}
	if !slices.Equal(seen, want) {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(seen, "\n"), strings.Join(want, "\n"))
	}
}

type transport func(*http.Request) (*http.Response, error)

func (t transport) RoundTrip(r *http.Request) (*http.Response, error) { return t(r) }

func TestUnsafeObjectNamesAreRefused(t *testing.T) {
	staging := t.TempDir()
	_, err := download(nil, []string{"p/backup-20260101T000000Z/../../../x"}, "p/", "backup-20260101T000000Z", staging)
	if err == nil || !strings.Contains(err.Error(), "unsafe object name") {
		t.Error(err)
	}
}

func TestStalwartCLIDownloadMustMatchItsChecksum(t *testing.T) {
	archive, err := os.ReadFile("testdata/cli.tar.xz")
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), ".cache", "stalwart-cli")
	if err := installCLI(archive, strings.Repeat("0", 64), target); err == nil || exists(target) {
		t.Fatal("an unexpected download was installed", err)
	}
	sum := sha256.Sum256(archive)
	if err := installCLI(archive, hex.EncodeToString(sum[:]), target); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(target)
	data, _ := os.ReadFile(target)
	if info.Mode().Perm() != 0o755 || !strings.Contains(string(data), "echo fake") {
		t.Error(info.Mode(), string(data))
	}
}
