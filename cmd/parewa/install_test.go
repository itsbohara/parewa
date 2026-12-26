package main

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/smtp"
	"os"
	"reflect"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

func (h *harness) send(to string) {
	h.t.Helper()
	// No public certificate in this test.
	conn, err := tls.Dial("tcp", "127.0.0.1:465", &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		h.t.Fatal(err)
	}
	client, err := smtp.NewClient(conn, "localhost")
	if err != nil {
		h.t.Fatal(err)
	}
	defer client.Close()
	const from = "admin@example.test"
	if err := client.Auth(smtp.PlainAuth("", from, h.admin(), "localhost")); err != nil {
		h.t.Fatal(err)
	}
	if err := client.Mail(from); err != nil {
		h.t.Fatal(err)
	}
	if err := client.Rcpt(to); err != nil {
		h.t.Fatal(err)
	}
	body, err := client.Data()
	if err != nil {
		h.t.Fatal(err)
	}
	fmt.Fprintf(body, "To: %s\r\nSubject: test\r\n\r\nhello\r\n", to)
	if err := body.Close(); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) retry() {
	for _, queued := range h.ids("QueuedMessage") {
		h.cli("update", "QueuedMessage", queued, "--field",
			"nextRetry="+time.Now().UTC().Format("2006-01-02T15:04:05Z"))
	}
}

func (h *harness) snapshot() map[string][]string {
	all := map[string][]string{}
	for _, kind := range []string{"Domain", "Account", "MtaRoute", "MtaTlsStrategy", "AcmeProvider",
		"DkimSignature", "Tracer"} {
		all[kind] = h.ids(kind)
	}
	return all
}

func (h *harness) sendThrough(r *relay) {
	h.t.Helper()
	h.settings(r)
	h.ok(nil, "install")
	h.send("two@remote.test")
	h.until(func() bool { return r.saw("EHLO") }, "the first attempt")
}

func nothingSent(t *testing.T, r *relay) {
	t.Helper()
	for _, word := range []string{"AUTH", "MAIL FROM", "DELIVERED"} {
		for _, line := range r.seen() {
			// "250 AUTH" is ours; only what the client sends is recorded.
			if strings.Contains(line, word) {
				t.Errorf("the relay saw %q: %v", word, r.seen())
				return
			}
		}
	}
}

// One installation, exercised in order.
func TestInstall(t *testing.T) {
	h := newHarness(t)
	step := func(name string, test func(t *testing.T)) {
		if !t.Run(name, func(t *testing.T) { h.t = t; test(t) }) {
			t.FailNow()
		}
	}

	step("first install", func(t *testing.T) {
		r := h.parewa(nil, "install")
		if r.code != 0 {
			t.Fatal(r.stderr, h.log())
		}
		if strings.Contains(r.stdout+r.stderr+h.fakeFile("calls.log")+h.read(".env"), relayDummy) {
			t.Error("the relay password shows in output, calls or .env")
		}
		if strings.Contains(h.fakeFile("calls.log"), "LEAKED") {
			t.Error("a secret variable reached docker compose")
		}
		for name, mode := range map[string]os.FileMode{"secrets": 0o700, "secrets/relay_password": 0o400,
			"secrets/admin_password": 0o400, "secrets/backup_key": 0o400} {
			info, err := os.Stat(h.path(name))
			if err != nil {
				t.Fatal(err)
			}
			if info.Mode().Perm() != mode {
				t.Errorf("%s is %o, want %o", name, info.Mode().Perm(), mode)
			}
		}
		if h.fake.mode() != "normal" {
			t.Error("still in recovery mode")
		}
		if out := h.cli("get", "Encryption", "--json"); !strings.Contains(out, `"atRestEnable":false`) {
			t.Error("encryption at rest:", out)
		}
		var webmail map[string]any
		json.Unmarshal([]byte(h.fakeFile("var/lib/snappymail/_data_/_default_/domains/example.test.json")), &webmail)
		for _, protocol := range []string{"IMAP", "SMTP"} {
			section, _ := webmail[protocol].(map[string]any)
			ssl, _ := section["ssl"].(map[string]any)
			if ssl["verify_peer"] != true {
				t.Error(protocol, "does not verify certificates")
			}
		}
	})

	step("second run changes nothing", func(t *testing.T) {
		before, password, calls := h.snapshot(), h.admin(), len(h.calls())
		out := h.ok([]string{"RELAY_PASSWORD=ignored-without-the-flag"}, "install")
		if !strings.Contains(out, "nothing to change") {
			t.Error(out)
		}
		for _, call := range h.calls()[calls:] {
			if strings.HasPrefix(call, "recovery") || strings.HasPrefix(call, "rm") {
				t.Error("unexpected call:", call)
			}
		}
		if !reflect.DeepEqual(before, h.snapshot()) || password != h.admin() ||
			h.read("secrets/relay_password") != relayDummy {
			t.Error("something changed")
		}
	})

	step("forced reapply duplicates nothing", func(t *testing.T) {
		before, password := h.snapshot(), h.admin()
		h.ok(nil, "install", "--force")
		if !reflect.DeepEqual(before, h.snapshot()) || password != h.admin() {
			t.Error("something changed", before, h.snapshot())
		}
	})

	step("verified relay delivers", func(t *testing.T) {
		h.send("one@remote.test")
		h.until(func() bool { return h.good.saw("DELIVERED") }, "delivery")
		if !h.good.saw("AUTH PLAIN") {
			t.Error(h.good.seen())
		}
	})

	step("invalid certificate stops delivery on retries too", func(t *testing.T) {
		h.sendThrough(h.bad)
		// The stock Stalwart setting stops checking certificates on a retry.
		for attempt := 2; attempt <= 3; attempt++ {
			time.Sleep(time.Second)
			h.retry()
			h.until(func() bool {
				return len(slices.DeleteFunc(h.bad.seen(), func(l string) bool { return !strings.HasPrefix(l, "EHLO") })) >= attempt
			}, fmt.Sprintf("attempt %d", attempt))
		}
		time.Sleep(time.Second)
		nothingSent(t, h.bad)
		if len(h.ids("QueuedMessage")) == 0 {
			t.Error("the message should wait, not be dropped")
		}
	})

	// Stalwart bounces this one to the sender instead of retrying.
	step("relay without STARTTLS gets no password or mail", func(t *testing.T) {
		h.sendThrough(h.plain)
		time.Sleep(3 * time.Second)
		nothingSent(t, h.plain)
	})

	step("another ACME directory gets its own provider", func(t *testing.T) {
		before := len(h.ids("AcmeProvider"))
		h.write(".env", strings.ReplaceAll(h.read(".env"), "localhost:14000", "127.0.0.1:14000"))
		h.ok(nil, "install")
		if got := len(h.ids("AcmeProvider")); got != before+1 {
			t.Errorf("%d providers, want %d", got, before+1)
		}
	})

	step("failed apply leaves no recovery mode", func(t *testing.T) {
		if r := h.parewa([]string{"PAREWA_CLI=/bin/false"}, "install", "--force"); r.code == 0 {
			t.Fatal("succeeded")
		}
		if h.fake.mode() != "normal" || h.read("secrets/applied") != "" {
			t.Error("mode", h.fake.mode())
		}
	})

	for _, sig := range []syscall.Signal{syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP} {
		step("interrupted apply leaves no recovery mode: "+sig.String(), func(t *testing.T) {
			h.ok(nil, "install", "--force") // an installed server
			slow := h.path("slow-cli")
			os.WriteFile(slow, []byte("#!/bin/sh\nexec sleep 30\n"), 0o755)
			cmd := h.command([]string{"PAREWA_CLI=" + slow}, "install", "--force")
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			h.until(func() bool { return h.fake.mode() == "recovery" }, "recovery mode")
			time.Sleep(2 * time.Second)
			started := time.Now()
			cmd.Process.Signal(sig)
			cmd.Wait()
			if code := cmd.ProcessState.ExitCode(); code != 130 {
				t.Error("exit", code)
			}
			if time.Since(started) > 20*time.Second {
				t.Error("waited for the tool instead of stopping it")
			}
			h.until(func() bool { return h.fake.mode() == "normal" && h.fake.pid() != 0 }, "mail services")
		})
	}
}
