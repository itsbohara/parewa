package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

const wrongKey = "does not match the key"

func credential(name, prompt string, hidden bool) (string, error) {
	value := os.Getenv(name)
	if value == "" {
		if !interactive() {
			return "", failf("set %s", name)
		}
		ask := input
		if hidden {
			ask = password
		}
		var err error
		if value, err = ask(prompt); err != nil {
			return "", err
		}
	}
	return strings.TrimSpace(value), nil
}

// completeBackups lists the backups that have a manifest (it is written last), newest first.
func completeBackups(keys []string, prefix string) []string {
	pattern := regexp.MustCompile(`^` + regexp.QuoteMeta(prefix) + `(backup-[0-9]{8}T[0-9]{6}Z)/manifest\.json$`)
	var names []string
	for _, key := range keys {
		if match := pattern.FindStringSubmatch(key); match != nil {
			names = append(names, match[1])
		}
	}
	slices.Sort(names)
	slices.Reverse(names)
	return names
}

func download(bucket *Bucket, keys []string, prefix, name, staging string) (string, error) {
	for _, key := range keys {
		if !strings.HasPrefix(key, prefix+name+"/") {
			continue
		}
		relative := key[len(prefix):]
		if path.IsAbs(relative) || slices.Contains(strings.Split(relative, "/"), "..") {
			return "", failf("unsafe object name in the bucket: %s", key)
		}
		target := filepath.Join(staging, filepath.FromSlash(relative))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return "", err
		}
		data, err := bucket.get(key)
		if err != nil {
			return "", err
		}
		if err := os.WriteFile(target, data, 0o644); err != nil {
			return "", err
		}
	}
	return filepath.Join(staging, name), nil
}

// unpack returns the regular files of a .tar.gz.
func unpack(data []byte) (map[string][]byte, error) {
	compressed, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	files := map[string][]byte{}
	reader := tar.NewReader(compressed)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			return files, nil
		}
		if err != nil {
			return nil, err
		}
		if header.Typeflag != tar.TypeReg {
			continue
		}
		if files[header.Name], err = io.ReadAll(reader); err != nil {
			return nil, err
		}
	}
}

// webmailArchive returns the newest webmail archive that the key opens, or "".
func webmailArchive(bucket *Bucket, keys []string, prefix, key string) (string, map[string][]byte, error) {
	var names []string
	for _, k := range keys {
		if strings.HasPrefix(k, prefix+"webmail/") {
			names = append(names, k)
		}
	}
	slices.Sort(names)
	slices.Reverse(names)
	for _, name := range names {
		blob, err := bucket.get(name)
		if err != nil {
			return "", nil, err
		}
		data, err := decrypt(blob, key)
		if errors.Is(err, errWrongKey) {
			continue // made with another server's key
		}
		if err != nil {
			return "", nil, err
		}
		files, err := unpack(data)
		if err != nil {
			return "", nil, failf("%s: %v", name, err)
		}
		if files["snappymail.tar"] == nil || files["env"] == nil {
			return "", nil, failf("%s does not hold webmail data and .env", name)
		}
		return name, files, nil
	}
	return "", nil, nil
}

// restoreDatabase is Stalwart's own restore. It checks the key and every chunk
// before replacing anything.
func restoreDatabase(stack *Stack, call call, folder, keyFile string) (result, error) {
	// Read by the unprivileged container; all encrypted.
	err := filepath.WalkDir(folder, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return os.Chmod(path, 0o755)
		}
		return os.Chmod(path, 0o644)
	})
	if err != nil {
		return result{}, err
	}
	name := filepath.Base(folder)
	return stack.try(call, "run", "--rm", "--no-deps", "-T",
		"-v", folder+":/restore/"+name+":ro", "-v", keyFile+":/restore-key:ro",
		"stalwart", "--config", "/etc/stalwart/config.json",
		"--restore-backup", "/restore/"+name, "--backup-key-file", "/restore-key",
		"--force")
}

// copyTree copies a folder, following symlinks.
func copyTree(source, target string) error {
	info, err := os.Stat(source)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		data, err := os.ReadFile(source)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o644)
	}
	if err := os.Mkdir(target, 0o755); err != nil {
		return err
	}
	entries, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := copyTree(filepath.Join(source, entry.Name()), filepath.Join(target, entry.Name())); err != nil {
			return err
		}
	}
	return nil
}

type restoreJob struct {
	settings    Settings
	stack       *Stack
	bucket      *Bucket
	keys, names []string
	source, key string
}

// replace stops the mail services and puts the backup in their place. If that
// goes wrong, it starts them again, says so when it cannot, and says what to run
// next if data was touched. If it succeeds, they stay stopped for the caller to
// start.
func (j *restoreJob) replace() (err error) {
	staging := filepath.Join(rootDir, ".cache", "restore")
	if err := os.RemoveAll(staging); err != nil {
		return err
	}
	if err := os.MkdirAll(staging, 0o755); err != nil {
		return err
	}
	keyFile := filepath.Join(secretsDir, "restore_key")
	defer func() {
		_ = os.Remove(keyFile)
		_ = os.RemoveAll(staging)
	}()
	ctx, stop := guard()
	defer stop()

	var archiveName string
	var webmail map[string][]byte
	if j.source == "" {
		archiveName, webmail, err = webmailArchive(j.bucket, j.keys, j.settings.BackupPrefix, j.key)
		if err != nil {
			return err
		}
	}
	if err := writeSecret(keyFile, j.key, true); err != nil {
		return err
	}
	// This server's settings stop being applied once the database is replaced.
	// The marker says so before that starts, so that if anything from there on
	// fails, the next install does not report that there is nothing to change.
	state := filepath.Join(secretsDir, "applied")
	applied, err := readSecret(state)
	if err != nil {
		return err
	}
	done, touched, restored := false, false, false
	// Printed here because an interrupted run exits without a message.
	defer func() {
		if done {
			return
		}
		j.stack.startMail()
		switch {
		case restored:
			missing := "this server's settings may not have been reapplied"
			if webmail != nil {
				missing = "webmail data may not have been restored, and " + missing + ". " +
					"Only restore brings webmail data back; `parewa install` does not"
			}
			fmt.Fprintf(os.Stderr, "The restore did not finish: mail, accounts and configuration were replaced, but %s.\n", missing)
		case touched:
			fmt.Fprintln(os.Stderr, "The restore did not finish: mail, accounts and configuration may be partly replaced.")
		default:
			return
		}
		fmt.Fprintln(os.Stderr, "Fix the error, then run `sudo ./parewa restore` again with the same options. "+
			"It replaces the data again, including mail received in the meantime.")
	}()
	interruptible := call{ctx: ctx}
	if _, err := j.stack.run(interruptible, "stop", "stalwart", "snappymail"); err != nil {
		return err
	}
	for _, name := range j.names {
		var folder string
		if j.source != "" {
			folder = filepath.Join(staging, name)
			if err := copyTree(j.source, folder); err != nil {
				return err
			}
		} else {
			fmt.Println("Downloading " + name)
			if folder, err = download(j.bucket, j.keys, j.settings.BackupPrefix, name, staging); err != nil {
				return err
			}
		}
		if ctx.Err() != nil {
			return errInterrupted
		}
		if err := os.WriteFile(state, nil, 0o644); err != nil {
			return err
		}
		touched = true
		r, err := restoreDatabase(j.stack, interruptible, folder, keyFile)
		if err != nil {
			return err
		}
		output := string(r.stdout) + string(r.stderr)
		if !r.failed {
			restored = true
			fmt.Println("Restored mail, accounts and configuration from " + name)
			// The restored configuration names this file, so put the old key in it now.
			if err := writeSecret(filepath.Join(secretsDir, "backup_key"), j.key, true); err != nil {
				return err
			}
			// The old server's password applies.
			if err := os.Remove(filepath.Join(secretsDir, "admin_password")); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			break
		}
		if !strings.Contains(output, wrongKey) {
			return failf("restoring %s failed:\n%s", name, strings.TrimSpace(output))
		}
		// Stalwart checks the key before it replaces anything.
		touched = false
		if err := os.WriteFile(state, []byte(applied), 0o644); err != nil {
			return err
		}
		fmt.Printf("%s was made with another key; trying an older one\n", name)
	}
	if !restored {
		return failf("this key opens none of the backups; nothing was changed")
	}
	if webmail != nil {
		if _, err := j.stack.run(call{ctx: ctx, data: webmail["snappymail.tar"]}, "run", "--rm", "--no-deps", "-T",
			"--entrypoint", "tar", "snappymail", "-x", "-C", "/var/lib/snappymail"); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(rootDir, ".env.restored"), webmail["env"], 0o644); err != nil {
			return err
		}
		fmt.Printf("Restored webmail data from %s; the old .env is in .env.restored\n", archiveName)
	} else {
		fmt.Println("WARNING: webmail data was NOT restored: no webmail archive in the bucket " +
			"could be opened with this key.")
	}
	done = true
	return nil
}

func runRestore(args []string) error {
	flags := newFlags("restore", "Restore mail, accounts, configuration and webmail data from a backup.\n"+
		"Run `parewa install` on this server first. Reading the bucket needs credentials that\n"+
		"can list and download (RESTORE_ACCESS_KEY_ID and RESTORE_SECRET_ACCESS_KEY, or\n"+
		"asked). They are not stored. See docs/backup.md.")
	keyPath := flags.String("key-file", "", "your off-server copy of secrets/backup_key")
	chosen := flags.String("backup", "", "restore this backup (default: the newest this key opens)")
	source := flags.String("from", "", "a backup folder already downloaded, instead of the bucket (mail only)")
	list := flags.Bool("list", false, "list complete backups and stop")
	yes := flags.Bool("yes", false, "do not ask before replacing this server's data")
	if err := parseFlags(flags, args); err != nil {
		return err
	}
	if !*list && !exists(filepath.Join(secretsDir, "applied")) {
		return failf("run sudo ./parewa install on this server first (and use sudo here)")
	}
	env, err := readEnv(filepath.Join(rootDir, ".env"))
	if err != nil {
		return err
	}
	job := &restoreJob{source: *source}
	if job.settings, err = validate(env); err != nil {
		return err
	}
	prefix := job.settings.BackupPrefix
	if job.source == "" {
		if job.settings.BackupBucket == "" {
			return failf("set the BACKUP_* settings in .env and run parewa install, or use --from")
		}
		id, err := credential("RESTORE_ACCESS_KEY_ID", "Access key ID that can read", false)
		if err != nil {
			return err
		}
		secret, err := credential("RESTORE_SECRET_ACCESS_KEY", "Its secret key (not shown)", true)
		if err != nil {
			return err
		}
		job.bucket = job.settings.bucket(id, secret)
		if job.keys, err = job.bucket.list(prefix); err != nil {
			return err
		}
	}
	if *list {
		fmt.Println(or(strings.Join(completeBackups(job.keys, prefix), "\n"), "No complete backup found."))
		return nil
	}
	if *keyPath == "" {
		return failf("--key-file is required")
	}
	data, err := os.ReadFile(*keyPath)
	if err != nil {
		return err
	}
	job.key = strings.TrimSpace(string(data))
	if decoded, err := base64.StdEncoding.Strict().DecodeString(job.key); err != nil || len(decoded) != 32 ||
		strings.ContainsAny(job.key, "\r\n") {
		return failf("the key file does not hold a backup key (32 bytes, base64)")
	}

	if job.source != "" {
		resolved, err := filepath.Abs(job.source)
		if err == nil {
			resolved, err = filepath.EvalSymlinks(resolved)
		}
		if err != nil {
			return err
		}
		job.source, job.names = resolved, []string{filepath.Base(resolved)}
	} else {
		job.names = completeBackups(job.keys, prefix)
		if *chosen != "" {
			job.names = slices.DeleteFunc(job.names, func(n string) bool { return n != *chosen })
		}
		if len(job.names) == 0 {
			return failf("no complete backup found under %s", prefix)
		}
	}
	if !*yes {
		answer := ""
		if interactive() {
			fmt.Print("This REPLACES all mail and accounts on this server. Type restore to continue: ")
			if answer, err = readLine(); err != nil {
				return err
			}
		}
		if answer != "restore" {
			return failf("not confirmed; nothing was changed")
		}
	}
	job.stack = newStack(env)
	// Held until the mail services run again, so that Ctrl-C or a lost session
	// between the steps does not end the program with them stopped.
	_, stop := guard()
	defer stop()
	if err := job.replace(); err != nil {
		return err
	}

	fmt.Println("Reapplying this server's settings")
	if err := runInstall([]string{"--force"}); err != nil {
		// Install may have failed before it got to starting anything.
		job.stack.startMail()
		fmt.Fprintln(os.Stderr, "The data was restored, but reapplying this server's settings did not finish. "+
			"Fix the error, then run `sudo ./parewa install`.")
		return err
	}
	fmt.Println("Sign in with the passwords from the old server. Mail that was queued when the backup " +
		"was taken will be sent again.")
	return nil
}
