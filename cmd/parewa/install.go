package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

//go:embed install.go
var installSource string

//go:embed plan.go
var planSource string

const marker = "/var/lib/stalwart/.parewa-applied"

// verifyApplied reads the safety settings back before mail services start.
func verifyApplied(stalwart *Stalwart, s Settings) error {
	var strategy struct {
		TLS struct {
			Match any    `json:"match"`
			Else  string `json:"else"`
		} `json:"tls"`
	}
	if err := stalwart.get(&strategy, "MtaOutboundStrategy"); err != nil {
		return err
	}
	matches := false
	switch match := strategy.TLS.Match.(type) {
	case map[string]any:
		matches = len(match) > 0
	case []any:
		matches = len(match) > 0
	case nil:
	default:
		matches = true
	}
	if matches || strategy.TLS.Else != "'relay'" {
		return failf("outbound TLS strategy was not applied")
	}
	var encryption struct {
		AtRestEnable *bool `json:"atRestEnable"`
	}
	if err := stalwart.get(&encryption, "Encryption"); err != nil {
		return err
	}
	if encryption.AtRestEnable == nil || *encryption.AtRestEnable {
		return failf("encryption at rest is still enabled")
	}
	for _, kind := range []string{"MtaTlsStrategy", "MtaRoute"} {
		found, err := stalwart.query(kind, "id", "name=relay")
		if err != nil {
			return err
		}
		var checked struct {
			AllowInvalidCerts *bool `json:"allowInvalidCerts"`
		}
		if len(found) == 1 {
			if err := stalwart.get(&checked, kind, found[0].ID); err != nil {
				return err
			}
		}
		if checked.AllowInvalidCerts == nil || *checked.AllowInvalidCerts {
			return failf("%s relay does not enforce certificate checking", kind)
		}
	}
	if s.BackupBucket != "" {
		var retention struct {
			BackupTarget struct {
				Type string `json:"@type"`
			} `json:"backupTarget"`
			BackupEncryptionKey any `json:"backupEncryptionKey"`
		}
		if err := stalwart.get(&retention, "DataRetention"); err != nil {
			return err
		}
		if key := retention.BackupEncryptionKey; retention.BackupTarget.Type != "S3" || key == nil || key == "" {
			return failf("encrypted backups were not configured")
		}
	}
	return nil
}

func apply(ctx context.Context, stack *Stack, s Settings, stalwart *Stalwart, recovery string) error {
	fmt.Println("Starting Stalwart in recovery mode (mail is paused)")
	if _, err := stack.run(call{ctx: ctx, recovery: recovery}, "up", "-d", "--no-deps", "stalwart"); err != nil {
		return err
	}
	if err := stalwart.wait(120 * time.Second); err != nil {
		return err
	}
	var have existing
	domains, err := stalwart.query("Domain", "id", "name="+s.MailDomain)
	if err != nil {
		return err
	}
	if len(domains) > 0 {
		have.domainID = domains[0].ID
	}
	// A provider's directory cannot be changed, so another directory gets its own.
	providers, err := stalwart.query("AcmeProvider", "id,description,directory")
	if err != nil {
		return err
	}
	for _, p := range providers {
		if p.Description == "parewa" && p.Directory == s.ACMEDirectory {
			have.acmeID = p.ID
			break
		}
	}
	var accounts []object
	if have.domainID != "" {
		accounts, err = stalwart.query("Account", "id", "name="+s.AdminUser, "domainId="+have.domainID)
		if err != nil {
			return err
		}
	}
	var adminPassword string
	if len(accounts) == 0 {
		path := filepath.Join(secretsDir, "admin_password")
		if adminPassword, err = readSecret(path); err != nil {
			return err
		}
		if !exists(path) {
			random := make([]byte, 15)
			rand.Read(random)
			adminPassword = strings.ToLower(base32.StdEncoding.EncodeToString(random))
			if err := writeSecret(path, adminPassword, false); err != nil {
				return err
			}
		}
	}
	keys, err := stalwart.query("SymmetricKey", "id,description")
	if err != nil {
		return err
	}
	for _, k := range keys {
		if k.Description == backupKeyName {
			have.keyID = k.ID
			break
		}
	}
	fmt.Println("Applying configuration")
	var lines strings.Builder
	encoder := json.NewEncoder(&lines)
	encoder.SetEscapeHTML(false)
	for _, step := range buildPlan(s, have, adminPassword) {
		if err := encoder.Encode(step); err != nil {
			return err
		}
	}
	if _, err := stalwart.run([]byte(lines.String()), "apply", "--stdin", "--quiet"); err != nil {
		return err
	}
	return verifyApplied(stalwart, s)
}

// recoveryPassword is hex: Stalwart takes a password that starts with "_", "$"
// or "{" for a password hash and refuses the sign-in.
func recoveryPassword() string {
	random := make([]byte, 32)
	rand.Read(random)
	return hex.EncodeToString(random)
}

// configure applies the plan in recovery mode, then starts the normal stack.
func configure(stack *Stack, s Settings, fingerprint string, installed bool) (err error) {
	binary, err := cliBinary()
	if err != nil {
		return err
	}
	ctx, stop := guard()
	defer stop()
	recovery := recoveryPassword()
	applied := false
	// Never leave recovery mode on. A server that was never configured stays
	// stopped; one that was goes back to serving mail. Deferred, so a panic
	// cleans up too.
	defer func() {
		if applied {
			return
		}
		_, _ = stack.try(call{}, "rm", "--stop", "--force", "stalwart")
		if installed {
			_, _ = stack.try(call{}, "up", "-d")
		}
	}()
	if err := apply(ctx, stack, s, newStalwart(ctx, binary, recovery, "admin"), recovery); err != nil {
		return err
	}
	applied = true
	fmt.Println("Starting the mail services")
	if _, err := stack.run(call{ctx: ctx}, "up", "-d", "--wait"); err != nil {
		if errors.Is(err, errInterrupted) {
			// The recovery container may not have been replaced yet.
			_, _ = stack.try(call{}, "up", "-d")
		}
		return err
	}
	_, err = stack.run(call{ctx: ctx, data: []byte(fingerprint)}, "exec", "-T", "stalwart", "sh", "-c", "cat > "+marker)
	return err
}

func quote(text string) string { return "'" + strings.ReplaceAll(text, "'", `'"'"'`) + "'" }

// configureWebmail points SnappyMail at Stalwart for the mail domain, with certificate checking.
func configureWebmail(stack *Stack, s Settings) error {
	const directory = "/var/lib/snappymail/_data_/_default_/domains"
	path := directory + "/" + s.MailDomain + ".json"
	current, err := stack.try(call{}, "exec", "-T", "snappymail", "cat", path)
	if err != nil {
		return err
	}
	var found struct {
		IMAP struct {
			Host string `json:"host"`
		}
	}
	if json.Unmarshal(current.stdout, &found) == nil && found.IMAP.Host == s.MailHostname {
		return nil
	}
	server := func(extra m) m {
		values := m{"host": s.MailHostname, "type": 1, "shortLogin": false, "lowerLogin": true,
			"ssl": m{"verify_peer": true, "verify_peer_name": true, "allow_self_signed": false, "SNI_enabled": true}}
		for key, value := range extra {
			values[key] = value
		}
		return values
	}
	domain, err := json.MarshalIndent(m{"IMAP": server(m{"port": 993}),
		"SMTP":  server(m{"port": 465, "useAuth": true, "setSender": false, "usePhpMail": false}),
		"Sieve": server(m{"port": 4190, "type": 0, "enabled": false}), "whiteList": ""}, "", "    ")
	if err != nil {
		return err
	}
	_, err = stack.run(call{data: domain}, "exec", "-T", "-u", "www-data", "snappymail", "sh", "-c",
		"mkdir -p "+directory+" && cat > "+quote(path))
	return err
}

// backupTimer installs a daily systemd timer for `parewa backup` (webmail data,
// and a check on the mail backup).
func backupTimer(s Settings) error {
	override := os.Getenv("PAREWA_SYSTEMD_DIR")
	directory := or(override, "/etc/systemd/system")
	const timer = "parewa-backup.timer"
	info, err := os.Stat("/run/systemd/system")
	live := override == "" && err == nil && info.IsDir()
	systemctl := func(args ...string) error {
		cmd := exec.Command("systemctl", args...)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		return cmd.Run()
	}
	if s.BackupBucket == "" {
		if !exists(filepath.Join(directory, timer)) {
			return nil
		}
		if live {
			_ = systemctl("disable", "--now", timer)
		}
		if err := os.Remove(filepath.Join(directory, timer)); err != nil {
			return err
		}
		err := os.Remove(filepath.Join(directory, "parewa-backup.service"))
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	if override == "" && !live {
		fmt.Println("No systemd here: run `parewa backup` daily yourself, after 03:00 UTC.")
		return nil
	}
	service := "[Unit]\nDescription=Parewa Mail backup\nAfter=docker.service\n\n" +
		"[Service]\nType=oneshot\nExecStart=\"" + executable + "\" backup\n"
	schedule := "[Unit]\nDescription=Daily Parewa Mail backup\n\n" +
		"[Timer]\nOnCalendar=*-*-* 03:30:00 UTC\nPersistent=true\n\n" +
		"[Install]\nWantedBy=timers.target\n"
	if err := os.WriteFile(filepath.Join(directory, "parewa-backup.service"), []byte(service), 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(directory, timer), []byte(schedule), 0o644); err != nil {
		return err
	}
	if live {
		for _, command := range [][]string{{"daemon-reload"}, {"enable", "--now", timer}} {
			if err := systemctl(command...); err != nil {
				return failf("systemctl %s failed", command[0])
			}
		}
	}
	return nil
}

func runInstall(args []string) error {
	flags := newFlags("install", "Install or reconfigure Parewa Mail. Safe to run again. See docs/install.md.")
	newRelay := flags.Bool("new-relay-password", false, "replace the stored relay password (RELAY_PASSWORD, or asked)")
	newSecret := flags.Bool("new-backup-secret", false,
		"replace the stored bucket secret key (BACKUP_SECRET_ACCESS_KEY, or asked)")
	force := flags.Bool("force", false, "reapply even if nothing changed")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	compose := shellSplit(or(os.Getenv("PAREWA_COMPOSE"), "docker"))
	if len(compose) == 0 {
		return failf("PAREWA_COMPOSE is empty")
	}
	if _, err := exec.LookPath(compose[0]); err != nil {
		return failf("Docker Engine with the Compose plugin is required: https://docs.docker.com/engine/install/")
	}
	env, settings, err := loadSettings(filepath.Join(rootDir, ".env"))
	if err != nil {
		return err
	}
	if err := os.Mkdir(secretsDir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	if err := os.Chmod(secretsDir, 0o700); err != nil {
		return err
	}
	relay, err := relayPassword(*newRelay)
	if err != nil {
		return err
	}
	key, secret, err := backupSecrets(settings, *newSecret)
	if err != nil {
		return err
	}
	for _, path := range []string{"config/stalwart/config.json", "config/caddy/Caddyfile"} {
		// Read by unprivileged containers.
		if err := os.Chmod(filepath.Join(rootDir, path), 0o644); err != nil {
			return err
		}
	}

	stack := newStack(env)
	if _, err := stack.run(call{}, "version"); err != nil {
		return err
	}
	inputs, err := json.Marshal([]any{settings, relay, key, secret, installSource, planSource})
	if err != nil {
		return err
	}
	sum := sha256.Sum256(inputs)
	fingerprint := hex.EncodeToString(sum[:])
	state := filepath.Join(secretsDir, "applied")
	previous, err := readSecret(state)
	if err != nil {
		return err
	}
	current := !*force && previous == fingerprint
	if current {
		if _, err := stack.run(call{}, "up", "-d", "--wait"); err != nil {
			return err
		}
		// The data volume has its own copy, so a recreated volume is configured again.
		copied, err := stack.try(call{}, "exec", "-T", "stalwart", "cat", marker)
		if err != nil {
			return err
		}
		current = string(copied.stdout) == fingerprint
	}
	if current {
		fmt.Println("Already configured; nothing to change.")
	} else {
		installed := exists(state) // written by an earlier successful run
		if installed {
			// An interrupted run is applied again next time.
			if err := os.WriteFile(state, nil, 0o644); err != nil {
				return err
			}
		}
		if err := configure(stack, settings, fingerprint, installed); err != nil {
			return err
		}
	}
	if err := configureWebmail(stack, settings); err != nil {
		return err
	}
	if err := os.WriteFile(state, []byte(fingerprint), 0o644); err != nil {
		return err
	}
	if err := backupTimer(settings); err != nil {
		return err
	}

	fmt.Printf("\nWebmail:  https://%s\nAdmin:    https://%s/admin\nUser:     %s@%s\n",
		settings.WebmailHostname, settings.MailHostname, settings.AdminUser, settings.MailDomain)
	if path := filepath.Join(secretsDir, "admin_password"); exists(path) {
		fmt.Printf("Password: sudo cat %s   (first password; change it after signing in)\n", path)
	}
	fmt.Printf("DNS A records for %s and %s must point here before certificates can be issued.\n"+
		"All DNS records: sudo ./parewa dns\n", settings.MailHostname, settings.WebmailHostname)
	if settings.BackupBucket != "" {
		fmt.Printf("Backups: daily. COPY %s OFF THIS SERVER NOW: without it no backup can be restored.\n",
			filepath.Join(secretsDir, "backup_key"))
	} else {
		fmt.Println("Backups are OFF: set BACKUP_BUCKET in .env (docs/backup.md) and run this again.")
	}
	return nil
}
