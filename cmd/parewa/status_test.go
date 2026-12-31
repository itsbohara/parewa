package main

// Needs no Stalwart or Docker: the built program in a folder that was never installed.

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func project(t *testing.T, env string) (dir string, parewa func(args ...string) ran) {
	t.Helper()
	dir = t.TempDir()
	copyFile(t, "../../compose.yaml", filepath.Join(dir, "compose.yaml"))
	os.WriteFile(filepath.Join(dir, ".env"), []byte(env), 0o600)
	build := exec.Command("go", "build", "-o", filepath.Join(dir, "parewa"), ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}
	return dir, func(args ...string) ran {
		cmd := exec.Command(filepath.Join(dir, "parewa"), args...)
		var stdout, stderr bytes.Buffer
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		if err := cmd.Run(); err != nil && cmd.ProcessState == nil {
			t.Fatal(err)
		}
		return ran{cmd.ProcessState.ExitCode(), stdout.String(), stderr.String()}
	}
}

const statusEnv = "MAIL_DOMAIN=example.test\nMAIL_HOSTNAME=mail.example.test\n" +
	"WEBMAIL_HOSTNAME=webmail.example.test\nACME_EMAIL=admin@example.test\n" +
	"RELAY_PROVIDER=ses\nSES_REGION=eu-west-1\nRELAY_USERNAME=u\nPUBLIC_IPV4=192.0.2.10\n"

func TestDNSBeforeInstall(t *testing.T) {
	dir, parewa := project(t, statusEnv)
	r := parewa("dns", "--print")
	if r.code != 0 || r.stderr != "" || !strings.Contains(r.stdout, "Run sudo ./parewa install") ||
		!strings.Contains(r.stdout, "10 mail.example.test") || strings.Contains(r.stdout, "Stalwart") {
		t.Error(r)
	}
	// Checking cannot pass without the server's keys. Port 9 answers no DNS query.
	r = parewa("dns", "--resolver", "127.0.0.1:9")
	if r.code != 1 || !strings.Contains(r.stdout, "FAIL  DKIM (this server)") {
		t.Error(r)
	}
	if exists(filepath.Join(dir, ".cache")) || exists(filepath.Join(dir, "secrets")) {
		t.Error("something was downloaded or written")
	}
}

func TestBackupStatus(t *testing.T) {
	dir, parewa := project(t, statusEnv+"BACKUP_BUCKET=parewa-test\nBACKUP_REGION=us-east-1\nBACKUP_ACCESS_KEY_ID=k\n")
	if r := parewa("backup", "--status"); r.code != 1 || !strings.Contains(r.stderr, "no backup has run yet") {
		t.Error(r)
	}
	if r := parewa("backup", "--status", "--now"); r.code != 2 {
		t.Error(r)
	}
	os.Mkdir(filepath.Join(dir, "secrets"), 0o700)
	secretsDir = filepath.Join(dir, "secrets")
	// A run that fails early (here: no bucket secret) is recorded.
	if r := parewa("backup"); r.code != 1 {
		t.Fatal(r)
	}
	if r := parewa("backup", "--status"); r.code != 1 || !strings.Contains(r.stderr, "FAILED") ||
		!strings.Contains(r.stderr, "last success: never") || !strings.Contains(r.stderr, "backup_secret_key") {
		t.Error(r)
	}
	now := time.Now()
	for _, c := range []struct {
		age  time.Duration
		want string
	}{{25 * time.Hour, ""}, {27 * time.Hour, "no backup has succeeded since"}} {
		got := backupStatus{Ran: now.Add(-c.age), Succeeded: now.Add(-c.age)}.problem(now)
		if (c.want == "") != (got == "") || !strings.Contains(got, c.want) {
			t.Error(c.age, got)
		}
	}
}
