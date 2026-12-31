package main

// How the last `parewa backup` went, kept so that a failure of the scheduled run
// shows in parewa's own output and not only in systemd's.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// The run is daily; the margin covers the time a backup takes.
const backupStale = 26 * time.Hour

type backupStatus struct {
	Ran       time.Time `json:"ran"`
	Error     string    `json:"error,omitempty"`
	Succeeded time.Time `json:"succeeded"` // zero: never
}

func statusPath() string { return filepath.Join(secretsDir, "backup_status") }

func readStatus() (status backupStatus, err error) {
	data, err := os.ReadFile(statusPath())
	if err == nil {
		err = json.Unmarshal(data, &status)
	}
	return
}

// recordBackup saves the outcome of a run. It only warns if it cannot: the run's
// own result matters more.
func recordBackup(result error, warnings io.Writer) {
	status, _ := readStatus()
	status.Ran, status.Error = time.Now().UTC().Truncate(time.Second), ""
	if result == nil {
		status.Succeeded = status.Ran
	} else {
		text := []rune(strings.Join(strings.Fields(result.Error()), " "))
		status.Error = string(text[:min(len(text), 500)])
	}
	data, err := json.Marshal(status)
	if err == nil {
		err = os.WriteFile(statusPath(), data, 0o600)
	}
	// Not installed, or not run with sudo: the run has already said what is wrong.
	if err != nil && !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, fs.ErrPermission) {
		fmt.Fprintf(warnings, "Could not record the backup's result: %v\n", err)
	}
}

func when(t time.Time) string {
	if t.IsZero() {
		return "never"
	}
	return t.UTC().Format("2006-01-02 15:04 UTC")
}

// problem says why backups need attention, or "".
func (s backupStatus) problem(now time.Time) string {
	switch {
	case s.Error != "":
		return fmt.Sprintf("the last backup FAILED (%s; last success: %s): %s", when(s.Ran), when(s.Succeeded), s.Error)
	case now.Sub(s.Succeeded) > backupStale:
		return fmt.Sprintf("no backup has succeeded since %s; see: systemctl status parewa-backup.timer",
			when(s.Succeeded))
	}
	return ""
}

// printStatus is `parewa backup --status`. It fails unless the backups are known to be fine.
func printStatus() error {
	status, err := readStatus()
	if errors.Is(err, fs.ErrNotExist) {
		return failf("no backup has run yet; run: sudo ./parewa backup --now")
	}
	if err != nil {
		return failf("cannot read %s: %v", statusPath(), err)
	}
	if problem := status.problem(time.Now()); problem != "" {
		return errors.New(problem)
	}
	fmt.Println("The last backup succeeded: " + when(status.Succeeded))
	return nil
}

// warnBackup adds a warning to other commands' output. It says nothing when
// backups are off, have not run yet, or the status is not readable.
func warnBackup(out io.Writer) {
	env, err := readEnv(filepath.Join(rootDir, ".env"))
	if err != nil || env["BACKUP_BUCKET"] == "" {
		return
	}
	status, err := readStatus()
	if err != nil {
		return
	}
	if problem := status.problem(time.Now()); problem != "" {
		fmt.Fprintf(out, "\nWARNING: %s\nFix the cause, then run: sudo ./parewa backup --now\n", problem)
	}
}
