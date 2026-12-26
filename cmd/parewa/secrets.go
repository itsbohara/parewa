package main

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func serviceUID() (int, error) {
	// "stalwart" in the image.
	return strconv.Atoi(or(os.Getenv("PAREWA_SERVICE_UID"), "2000"))
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// readSecret returns "" for a missing file. Any other error is returned, so an
// unreadable key is never mistaken for none and replaced.
func readSecret(path string) (string, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	return string(data), err
}

// writeSecret writes in place, so a container that mounts the file sees the new
// value. With giveToService the file is owned by the mail service.
func writeSecret(path, value string, giveToService bool) error {
	if exists(path) {
		if err := os.Chmod(path, 0o600); err != nil {
			return err
		}
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(value)
	if err := errors.Join(err, f.Close()); err != nil {
		return err
	}
	if giveToService {
		uid, err := serviceUID()
		if err != nil {
			return failf("PAREWA_SERVICE_UID is not a number")
		}
		if err := os.Chown(path, uid, uid); errors.Is(err, fs.ErrPermission) {
			return failf("run the installer with sudo: it gives the relay password to the mail service only")
		} else if err != nil {
			return err
		}
	}
	return os.Chmod(path, 0o400)
}

// askSecret takes a secret from the environment, or asks for it.
func askSecret(variable, prompt, missing string) (string, error) {
	if value := os.Getenv(variable); value != "" {
		return value, nil
	}
	if !interactive() {
		return "", errors.New(missing)
	}
	return password(prompt)
}

func relayPassword(replace bool) (string, error) {
	path := filepath.Join(secretsDir, "relay_password")
	var value string
	var err error
	if !replace {
		if value, err = readSecret(path); err != nil {
			return "", err
		}
	}
	if value == "" {
		value, err = askSecret("RELAY_PASSWORD", "Relay SMTP password (not shown)",
			"set RELAY_PASSWORD in the environment for this first run")
		if err != nil {
			return "", err
		}
		if value = strings.TrimRight(value, "\r\n"); value == "" {
			return "", failf("the relay password is empty")
		}
	}
	return value, writeSecret(path, value, true)
}

// backupSecrets returns the encryption key (made once) and the bucket's secret
// key. Both files always exist, because compose.yaml mounts them.
func backupSecrets(s Settings, replace bool) (key, secret string, err error) {
	keyPath, secretPath := filepath.Join(secretsDir, "backup_key"), filepath.Join(secretsDir, "backup_secret_key")
	if key, err = readSecret(keyPath); err != nil {
		return
	}
	if key == "" {
		random := make([]byte, 32)
		rand.Read(random)
		key = base64.StdEncoding.EncodeToString(random)
	}
	if err = writeSecret(keyPath, key, true); err != nil {
		return
	}
	if !replace {
		if secret, err = readSecret(secretPath); err != nil {
			return
		}
	}
	if s.BackupBucket != "" && secret == "" {
		secret, err = askSecret("BACKUP_SECRET_ACCESS_KEY", "Secret access key for backup uploads (not shown)",
			"set BACKUP_SECRET_ACCESS_KEY in the environment for this run")
		if err != nil {
			return
		}
		if secret = strings.TrimSpace(secret); secret == "" {
			err = failf("the backup secret access key is empty")
			return
		}
	}
	err = writeSecret(secretPath, secret, true)
	return
}
