package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	magic   = "PAREWA1\n"
	success = "store.data-store-backed-up"
)

func deriveKeys(key string) (encryption, mac string) {
	derive := func(label string) string {
		return hex.EncodeToString(hmacSHA256([]byte(strings.TrimSpace(key)), label))
	}
	return derive("parewa-encrypt"), derive("parewa-mac")
}

// The body is what `openssl enc -aes-256-ctr -pbkdf2` writes: "Salted__", an
// 8-byte salt, then the ciphertext (PBKDF2-SHA256, 10000 rounds, key then IV).
const saltHeader = "Salted__"

func crypt(data, salt []byte, passphrase string) ([]byte, error) {
	derived, err := pbkdf2.Key(sha256.New, passphrase, salt, 10000, 48)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(derived[:32])
	if err != nil {
		return nil, err
	}
	out := make([]byte, len(data))
	cipher.NewCTR(block, derived[32:]).XORKeyStream(out, data)
	return out, nil
}

// encrypt is AES-256-CTR, then HMAC-SHA256 over the result.
func encrypt(data []byte, key string) ([]byte, error) {
	encryption, mac := deriveKeys(key)
	salt := make([]byte, 8)
	rand.Read(salt)
	sealed, err := crypt(data, salt, encryption)
	if err != nil {
		return nil, err
	}
	body := append(append([]byte(magic+saltHeader), salt...), sealed...)
	return append(body, hmacSHA256([]byte(mac), string(body))...), nil
}

var errWrongKey = errors.New("wrong backup key, or the archive is damaged")

func decrypt(blob []byte, key string) ([]byte, error) {
	encryption, mac := deriveKeys(key)
	if len(blob) < len(magic)+32 {
		return nil, errWrongKey
	}
	body, tag := blob[:len(blob)-32], blob[len(blob)-32:]
	h := hmac.New(sha256.New, []byte(mac))
	h.Write(body)
	if !bytes.HasPrefix(body, []byte(magic)) || !hmac.Equal(tag, h.Sum(nil)) {
		return nil, errWrongKey
	}
	body = body[len(magic):]
	if len(body) < 16 || string(body[:8]) != saltHeader {
		return nil, errWrongKey
	}
	return crypt(body[16:], body[8:16], encryption)
}

func (s Settings) bucket(accessKey, secretKey string) *Bucket {
	return &Bucket{s.BackupEndpoint, s.BackupRegion, s.BackupBucket, accessKey, secretKey}
}

// pack makes a .tar.gz of SnappyMail's data (as a tar) and .env. No secrets from secrets/.
func pack(webmail, env []byte) ([]byte, error) {
	var output bytes.Buffer
	compressed := gzip.NewWriter(&output)
	files := tar.NewWriter(compressed)
	for _, f := range []struct {
		name string
		data []byte
	}{{"snappymail.tar", webmail}, {"env", env}} {
		header := &tar.Header{Name: f.name, Size: int64(len(f.data)), Mode: 0o600, ModTime: time.Now()}
		if err := files.WriteHeader(header); err != nil {
			return nil, err
		}
		if _, err := files.Write(f.data); err != nil {
			return nil, err
		}
	}
	if err := errors.Join(files.Close(), compressed.Close()); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

func archive(stack *Stack) ([]byte, error) {
	webmail, err := stack.run(call{}, "exec", "-T", "snappymail", "tar", "-c", "-C", "/var/lib/snappymail", ".")
	if err != nil {
		return nil, err
	}
	env, err := os.ReadFile(filepath.Join(rootDir, ".env"))
	if err != nil {
		return nil, err
	}
	return pack(webmail.stdout, env)
}

func backedUpSince(stack *Stack, since string) (bool, error) {
	logs, err := stack.run(call{}, "logs", "--since", since, "stalwart")
	return strings.Contains(string(logs.stdout), success), err
}

// stalwartBackupNow creates Stalwart's backup task and waits for it to report success.
func stalwartBackupNow(stack *Stack, s Settings) error {
	stalwart, err := adminClient(s)
	if err != nil {
		return err
	}
	since := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	if _, err := stalwart.run(nil, "create", "Task/StoreMaintenance", "--field", "maintenanceType=backup",
		"--field", `status={"@type":"Pending","due":"`+since+`"}`); err != nil {
		return err
	}
	for range 600 {
		if done, err := backedUpSince(stack, since); err != nil || done {
			return err
		}
		time.Sleep(time.Second)
	}
	return failf("Stalwart has not reported a finished backup; see: docker compose logs stalwart")
}

func runBackup(args []string) error {
	flags := newFlags("backup", "Back up what Stalwart's own backup does not hold (webmail data and .env), "+
		"and check\nthat Stalwart's ran. See docs/backup.md.")
	now := flags.Bool("now", false,
		"also back up mail now (asks for the admin password if the first one no longer works)")
	status := flags.Bool("status", false, "only say how the last backup went; exits 1 if it needs attention")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	if *now && *status {
		fmt.Fprintln(flags.Output(), "--status does not run a backup; leave out --now")
		return errExit(2)
	}
	env, err := readEnv(filepath.Join(rootDir, ".env"))
	var settings Settings
	if err == nil {
		settings, err = validate(env)
	}
	if err == nil && settings.BackupBucket == "" {
		return failf("backups are not configured: set BACKUP_BUCKET in .env and run parewa install")
	}
	if *status {
		if err != nil {
			return err
		}
		return printStatus()
	}
	if err == nil {
		err = backUp(env, settings, *now)
	}
	if !errors.Is(err, errInterrupted) {
		recordBackup(err, os.Stderr)
	}
	return err
}

func backUp(env map[string]string, settings Settings, now bool) error {
	stack := newStack(env)
	if now {
		if err := stalwartBackupNow(stack, settings); err != nil {
			return err
		}
		fmt.Println("Mail, accounts and configuration backed up.")
	}
	secret, err := os.ReadFile(filepath.Join(secretsDir, "backup_secret_key"))
	if err != nil {
		return err
	}
	name := settings.BackupPrefix + "webmail/webmail-" + time.Now().UTC().Format("20060102T150405Z") + ".enc"
	data, err := archive(stack)
	if err != nil {
		return err
	}
	key, err := os.ReadFile(filepath.Join(secretsDir, "backup_key"))
	if err != nil {
		return err
	}
	if strings.TrimSpace(string(key)) == "" {
		return failf("secrets/backup_key is empty; run parewa install")
	}
	sealed, err := encrypt(data, string(key))
	if err != nil {
		return err
	}
	if err := settings.bucket(settings.BackupAccessKeyID, string(secret)).put(name, sealed); err != nil {
		return err
	}
	fmt.Println("Webmail data backed up: " + name)
	// Stalwart only logs a failed backup, so failing here is what reports it. The
	// window must not reach yesterday's 03:00 backup from today's 03:30 run.
	if !now {
		done, err := backedUpSince(stack, "24h")
		if err != nil {
			return err
		}
		if !done {
			return failf("Stalwart reported no successful mail backup in the last 24 hours " +
				"(expected right after a new install); see: docker compose logs stalwart")
		}
	}
	return nil
}
