package main

import (
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func merged(base map[string]string, changes ...string) map[string]string {
	out := maps.Clone(base)
	for i := 0; i < len(changes); i += 2 {
		out[changes[i]] = changes[i+1]
	}
	return out
}

func TestRelaySettings(t *testing.T) {
	base := map[string]string{"MAIL_DOMAIN": "example.com", "MAIL_HOSTNAME": "mail.example.com",
		"WEBMAIL_HOSTNAME": "webmail.example.com", "RELAY_USERNAME": "user"}
	ses, err := validate(merged(base, "RELAY_PROVIDER", "ses", "SES_REGION", "eu-west-1"))
	if err != nil || ses.RelayHost != "email-smtp.eu-west-1.amazonaws.com" || ses.RelayPort != 587 || ses.RelayImplicit {
		t.Fatal(ses, err)
	}
	smtp := merged(base, "RELAY_PROVIDER", "smtp", "RELAY_HOST", "smtp.example.net", "RELAY_PORT", "465")
	if s, err := validate(smtp); err != nil || !s.RelayImplicit {
		t.Fatal(s, err)
	}
	for _, bad := range [][2]string{{"RELAY_TLS", "none"}, {"RELAY_HOST", ""}, {"RELAY_PORT", "99999"},
		{"RELAY_PORT", "+25"}, {"WEBMAIL_HOSTNAME", "mail.example.com"}, {"MAIL_DOMAIN", "a b.com"},
		{"RELAY_USERNAME", ""}} {
		if _, err := validate(merged(smtp, bad[0], bad[1])); err == nil {
			t.Error("accepted", bad)
		}
	}
	backup := merged(smtp, "BACKUP_BUCKET", "bkt", "BACKUP_REGION", "eu-west-1", "BACKUP_ACCESS_KEY_ID", "id")
	if s, err := validate(backup); err != nil || s.BackupPrefix != "mail.example.com/" ||
		s.BackupEndpoint != "https://s3.eu-west-1.amazonaws.com" {
		t.Fatal(s, err)
	}
	for _, bad := range [][2]string{{"BACKUP_ENDPOINT", "http://s3.example.net"}, {"BACKUP_PREFIX", "no-slash"}} {
		if _, err := validate(merged(backup, bad[0], bad[1])); err == nil {
			t.Error("accepted", bad)
		}
	}
}

func TestEnvFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	os.WriteFile(path, []byte("# A=1\r\n B = \"two words\" \r\nC='x=y'\nD=\nnot a setting\nLAST=1"), 0o600)
	env, err := readEnv(path)
	want := map[string]string{"B": "two words", "C": "x=y", "D": "", "LAST": "1"}
	if err != nil || !reflect.DeepEqual(env, want) {
		t.Fatal(env, err)
	}
	// Appending to a file without a final newline must not join two settings.
	if err := appendEnv(path, []string{"E"}, map[string]string{"E": "5"}); err != nil {
		t.Fatal(err)
	}
	if env, _ = readEnv(path); env["LAST"] != "1" || env["E"] != "5" {
		t.Error(env)
	}
}

func TestShellSplit(t *testing.T) {
	got := shellSplit(`'/a dir/x' fake\ one  "two three" ''`)
	if want := []string{"/a dir/x", "fake one", "two three", ""}; !reflect.DeepEqual(got, want) {
		t.Errorf("%q", got)
	}
}

func TestSecretsAreNotPassedOn(t *testing.T) {
	t.Setenv("RELAY_PASSWORD", "dummy")
	for _, item := range environment(map[string]string{"STALWART_TOKEN": "dummy", "A": "1"}) {
		if item == "RELAY_PASSWORD=dummy" || item == "STALWART_TOKEN=dummy" {
			t.Error("passed on:", item)
		}
	}
}

func TestAnUnreadableKeyIsNotReplaced(t *testing.T) {
	// A directory where the key should be: reading fails, but not with "missing".
	if _, err := readSecret(t.TempDir()); err == nil {
		t.Error("an unreadable secret read as absent")
	}
}
