package main

import (
	"errors"
	"io/fs"
	"os"
	"regexp"
	"strconv"
	"strings"
)

const acmeDirectory = "https://acme-v02.api.letsencrypt.org/directory"

// Settings is .env after validation.
type Settings struct {
	MailDomain, MailHostname, WebmailHostname  string
	AdminUser, ACMEEmail, ACMEDirectory        string
	RelayHost                                  string
	RelayPort                                  int
	RelayImplicit                              bool
	RelayUsername                              string
	BackupBucket, BackupRegion, BackupEndpoint string
	BackupPrefix, BackupAccessKeyID            string
}

// readEnv reads KEY=value lines. A missing file is empty.
func readEnv(path string) (map[string]string, error) {
	values := map[string]string{}
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return values, nil
	}
	if err != nil {
		return nil, err
	}
	for _, line := range strings.FieldsFunc(string(data), func(r rune) bool { return r == '\n' || r == '\r' }) {
		key, value, found := strings.Cut(strings.TrimSpace(line), "=")
		if found && !strings.HasPrefix(key, "#") {
			values[strings.TrimSpace(key)] = strings.Trim(strings.TrimSpace(value), `"'`)
		}
	}
	return values, nil
}

type question struct{ key, prompt string }

// loadSettings asks for what .env lacks and appends the answers once they are valid.
func loadSettings(path string) (map[string]string, Settings, error) {
	var settings Settings
	env, err := readEnv(path)
	if err != nil {
		return nil, settings, err
	}
	var added []string
	ask := func(questions ...question) error {
		for _, q := range questions {
			if env[q.key] != "" {
				continue
			}
			if !interactive() {
				return failf("%s is not set in .env", q.key)
			}
			answer, err := input(q.prompt)
			if err != nil {
				return err
			}
			env[q.key] = strings.TrimSpace(answer)
			added = append(added, q.key)
		}
		return nil
	}
	if err := ask(
		question{"MAIL_DOMAIN", "Mail domain (the part after @)"},
		question{"MAIL_HOSTNAME", "Mail server name (e.g. mail.<domain>)"},
		question{"WEBMAIL_HOSTNAME", "Webmail name (e.g. webmail.<domain>)"},
		question{"ACME_EMAIL", "Contact address for Let's Encrypt"},
		question{"RELAY_PROVIDER", "Outbound relay: ses or smtp"},
	); err != nil {
		return nil, settings, err
	}
	var relay []question
	switch env["RELAY_PROVIDER"] {
	case "ses":
		relay = []question{{"SES_REGION", "SES region (e.g. eu-west-1)"}}
	case "smtp":
		relay = []question{{"RELAY_HOST", "Relay host name"}, {"RELAY_PORT", "Relay port (587 or 465)"}}
	default:
		return nil, settings, failf("RELAY_PROVIDER must be ses or smtp")
	}
	if err := ask(append(relay, question{"RELAY_USERNAME", "Relay SMTP user name"})...); err != nil {
		return nil, settings, err
	}
	if _, set := env["BACKUP_BUCKET"]; !set && interactive() {
		answer, err := input("S3 bucket for encrypted backups (empty: no backups yet)")
		if err != nil {
			return nil, settings, err
		}
		env["BACKUP_BUCKET"] = strings.TrimSpace(answer)
		added = append(added, "BACKUP_BUCKET")
	}
	if env["BACKUP_BUCKET"] != "" {
		if err := ask(question{"BACKUP_REGION", "Bucket region (e.g. eu-west-1)"},
			question{"BACKUP_ACCESS_KEY_ID", "Upload-only access key ID"}); err != nil {
			return nil, settings, err
		}
	}
	if settings, err = validate(env); err != nil { // before saving, so a typo is asked for again
		return nil, settings, err
	}
	if len(added) > 0 {
		err = appendEnv(path, added, env)
	}
	return env, settings, err
}

func appendEnv(path string, keys []string, env map[string]string) error {
	old, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	var text strings.Builder
	if len(old) > 0 && old[len(old)-1] != '\n' {
		text.WriteString("\n")
	}
	for _, key := range keys {
		text.WriteString(key + "=" + env[key] + "\n")
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o666)
	if err != nil {
		return err
	}
	_, err = f.WriteString(text.String())
	return errors.Join(err, f.Close())
}

var (
	domainName     = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$`)
	sesRegion      = regexp.MustCompile(`^[a-z]{2}(-[a-z]+)+-[0-9]$`)
	hostName       = regexp.MustCompile(`^[A-Za-z0-9.-]+$`)
	digits         = regexp.MustCompile(`^[0-9]+$`)
	bucketName     = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	regionName     = regexp.MustCompile(`^[A-Za-z0-9-]+$`)
	backupEndpoint = regexp.MustCompile(`^(https://[A-Za-z0-9.-]+(:[0-9]+)?|http://(127\.0\.0\.1|localhost)(:[0-9]+)?)/?$`)
	backupPrefix   = regexp.MustCompile(`^([A-Za-z0-9._-]+/)+$`)
)

func or(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}

func validate(env map[string]string) (Settings, error) {
	s := Settings{
		MailDomain:      strings.ToLower(env["MAIL_DOMAIN"]),
		MailHostname:    strings.ToLower(env["MAIL_HOSTNAME"]),
		WebmailHostname: strings.ToLower(env["WEBMAIL_HOSTNAME"]),
	}
	for _, f := range []struct{ key, value string }{
		{"MAIL_DOMAIN", s.MailDomain}, {"MAIL_HOSTNAME", s.MailHostname}, {"WEBMAIL_HOSTNAME", s.WebmailHostname},
	} {
		if len(f.value) > 253 || !domainName.MatchString(f.value) {
			return s, failf("%s is not a valid domain name: %q", f.key, f.value)
		}
	}
	if s.MailHostname == s.WebmailHostname {
		return s, failf("MAIL_HOSTNAME and WEBMAIL_HOSTNAME must differ")
	}
	s.AdminUser = or(env["ADMIN_USER"], "admin")
	s.ACMEEmail = env["ACME_EMAIL"]
	s.ACMEDirectory = or(env["ACME_DIRECTORY"], acmeDirectory)
	var host, port string
	if env["RELAY_PROVIDER"] == "ses" {
		region := env["SES_REGION"]
		if !sesRegion.MatchString(region) {
			return s, failf("SES_REGION is not a region name: %q", region)
		}
		host, port = "email-smtp."+region+".amazonaws.com", or(env["RELAY_PORT"], "587")
	} else {
		host, port = env["RELAY_HOST"], env["RELAY_PORT"]
	}
	if !hostName.MatchString(host) {
		return s, failf("RELAY_HOST is not a host name: %q", host)
	}
	number, err := strconv.Atoi(port)
	if !digits.MatchString(port) || err != nil || number <= 0 || number >= 65536 {
		return s, failf("RELAY_PORT is not a port: %q", port)
	}
	mode := env["RELAY_TLS"]
	if mode == "" {
		mode = "starttls"
		if port == "465" || port == "2465" {
			mode = "implicit"
		}
	}
	if mode != "starttls" && mode != "implicit" {
		return s, failf("RELAY_TLS must be starttls or implicit; unencrypted relaying is not offered")
	}
	if env["RELAY_USERNAME"] == "" {
		return s, failf("RELAY_USERNAME is not set in .env")
	}
	s.RelayHost, s.RelayPort, s.RelayImplicit = host, number, mode == "implicit"
	s.RelayUsername = env["RELAY_USERNAME"]
	return s, validateBackup(env, &s)
}

func validateBackup(env map[string]string, s *Settings) error {
	bucket := env["BACKUP_BUCKET"]
	if bucket == "" {
		return nil
	}
	if !bucketName.MatchString(bucket) {
		return failf("BACKUP_BUCKET is not a bucket name: %q", bucket)
	}
	region := env["BACKUP_REGION"]
	if !regionName.MatchString(region) {
		return failf("BACKUP_REGION is not a region name: %q", region)
	}
	endpoint := or(env["BACKUP_ENDPOINT"], "https://s3."+region+".amazonaws.com")
	if !backupEndpoint.MatchString(endpoint) {
		return failf("BACKUP_ENDPOINT must be https://host[:port]")
	}
	prefix := or(env["BACKUP_PREFIX"], s.MailHostname+"/")
	if !backupPrefix.MatchString(prefix) {
		return failf("BACKUP_PREFIX must end in / and use letters, digits, . _ -")
	}
	if env["BACKUP_ACCESS_KEY_ID"] == "" {
		return failf("BACKUP_ACCESS_KEY_ID is not set in .env")
	}
	s.BackupBucket, s.BackupRegion, s.BackupPrefix = bucket, region, prefix
	s.BackupEndpoint = strings.TrimRight(endpoint, "/")
	s.BackupAccessKeyID = env["BACKUP_ACCESS_KEY_ID"]
	return nil
}
