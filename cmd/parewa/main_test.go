package main

// The test program also stands in for `docker compose` (PAREWA_COMPOSE="<it>
// fake-compose"): it runs a native Stalwart. SnappyMail is a directory of
// files; its program is not run. State lives in $FAKE_DIR.

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestMain(t *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "fake-compose" {
		os.Exit(fakeCompose(os.Args[2:]))
	}
	os.Exit(t.Run())
}

type fake struct{ dir string }

func (f fake) pid() int {
	data, _ := os.ReadFile(filepath.Join(f.dir, "stalwart.pid"))
	pid, _ := strconv.Atoi(string(data))
	if pid > 0 && syscall.Kill(pid, 0) == nil {
		// A dead process that has not been collected yet is not running. While
		// other threads are still exiting, they hold the database lock.
		status, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
		if err == nil && !(strings.Contains(string(status), "State:\tZ") && strings.Contains(string(status), "Threads:\t1\n")) {
			return pid
		}
	}
	return 0
}

func (f fake) mode() string {
	data, _ := os.ReadFile(filepath.Join(f.dir, "stalwart.mode"))
	return string(data)
}

func (f fake) stop() {
	if pid := f.pid(); pid != 0 {
		syscall.Kill(pid, syscall.SIGTERM)
		for i := 0; f.pid() != 0; i++ {
			if i == 200 {
				syscall.Kill(pid, syscall.SIGKILL)
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	os.Remove(filepath.Join(f.dir, "stalwart.pid"))
}

func (f fake) start(mode, password string) error {
	// Recovery mode gets a new password each time, so Compose recreates it.
	if f.pid() != 0 && f.mode() == mode && mode != "recovery" {
		return nil
	}
	f.stop()
	log, err := os.OpenFile(filepath.Join(f.dir, "stalwart.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer log.Close()
	cmd := exec.Command(os.Getenv("STALWART"), "--config", filepath.Join(f.dir, "config.json"))
	cmd.Env = append(os.Environ(), "STALWART_HOSTNAME="+os.Getenv("MAIL_HOSTNAME"))
	if mode == "recovery" {
		cmd.Env = append(cmd.Env, "STALWART_RECOVERY_MODE=1", "STALWART_RECOVERY_ADMIN=admin:"+password)
	}
	// No internet: Stalwart fetches its web UI from GitHub before it opens any
	// listener, so a slow download delays mail by as long. A closed proxy port
	// makes it fail at once.
	cmd.Env = append(cmd.Env, "HTTPS_PROXY=http://127.0.0.1:1", "NO_PROXY=localhost,127.0.0.1")
	cmd.Stdout, cmd.Stderr = log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	os.WriteFile(filepath.Join(f.dir, "stalwart.pid"), []byte(strconv.Itoa(cmd.Process.Pid)), 0o600)
	return os.WriteFile(filepath.Join(f.dir, "stalwart.mode"), []byte(mode), 0o600)
}

func passthrough(argv []string) int {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			return exit.ExitCode()
		}
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func (f fake) local(path string) string {
	return strings.ReplaceAll(path, "/var/lib/", f.dir+"/var/lib/")
}

// interruptParent is Ctrl-C while parewa waits for us.
func interruptParent() int {
	syscall.Kill(os.Getppid(), syscall.SIGINT)
	time.Sleep(200 * time.Millisecond)
	return 1
}

// failsWait reports whether `up --wait` fails: always, or "once".
func (f fake) failsWait() bool {
	switch os.Getenv("FAKE_WAIT_FAILS") {
	case "":
		return false
	case "once":
		file, err := os.OpenFile(filepath.Join(f.dir, "wait-failed"), os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return false
		}
		file.Close()
	}
	return true
}

// run is `run`: the service's program (or --entrypoint) here, with -v paths mapped.
func (f fake) run(rest []string) int {
	mounts := map[string]string{"/etc/stalwart/config.json": filepath.Join(f.dir, "config.json")}
	entrypoint := os.Getenv("STALWART")
	for strings.HasPrefix(rest[0], "-") {
		flag := rest[0]
		rest = rest[1:]
		switch flag {
		case "-v":
			parts := strings.Split(rest[0], ":")
			mounts[parts[1]], rest = parts[0], rest[1:]
		case "--entrypoint":
			entrypoint, rest = rest[0], rest[1:]
		}
	}
	argv := []string{entrypoint}
	for _, arg := range rest[1:] {
		if source, ok := mounts[arg]; ok {
			arg = source
		}
		argv = append(argv, f.local(arg))
	}
	if rest[0] == "stalwart" && f.pid() != 0 {
		fmt.Fprintln(os.Stderr, "stalwart must be stopped first")
		return 1
	}
	return passthrough(argv)
}

func fakeCompose(args []string) int {
	f := fake{os.Getenv("FAKE_DIR")}
	recovery := false
	for len(args) > 0 && args[0] == "-f" {
		recovery = recovery || strings.HasSuffix(args[1], "compose.recovery.yaml")
		args = args[2:]
	}
	command, rest := args[0], args[1:]
	log, err := os.OpenFile(filepath.Join(f.dir, "calls.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	prefix := ""
	if recovery {
		prefix = "recovery "
	}
	fmt.Fprintf(log, "%s%s %s\n", prefix, command, strings.Join(rest, " "))
	for _, name := range secretVariables {
		if _, set := os.LookupEnv(name); set {
			fmt.Fprintf(log, "LEAKED %s\n", name)
		}
	}
	log.Close()
	switch {
	case command == "version" && os.Getenv("FAKE_VERSION_FAILS") != "":
		if os.Getenv("FAKE_VERSION_FAILS") == "interrupt" {
			return interruptParent()
		}
		fmt.Fprintln(os.Stderr, "Cannot connect to the Docker daemon")
		return 1
	case command == "up" && os.Getenv("FAKE_UP_FAILS") != "":
		fmt.Fprintln(os.Stderr, "port is already allocated")
		return 1
	case command == "up" && slices.Contains(rest, "--wait") && f.failsWait():
		fmt.Fprintln(os.Stderr, "container is unhealthy")
		return 1
	case command == "up":
		mode := "normal"
		if recovery {
			mode = "recovery"
		}
		if err := f.start(mode, os.Getenv("PAREWA_RECOVERY_PASSWORD")); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		if slices.Contains(rest, "--wait") { // until healthy, as Docker does
			if err := newStalwart(context.Background(), "", "", "").wait(time.Minute); err != nil {
				fmt.Fprintln(os.Stderr, err)
				return 1
			}
		}
	case command == "rm" || command == "stop" && slices.Contains(rest, "stalwart"):
		f.stop()
	case command == "logs":
		data, _ := os.ReadFile(filepath.Join(f.dir, "stalwart.log"))
		// --since (a time or an age) keeps the lines stamped then or later.
		since := ""
		if len(rest) > 2 && rest[0] == "--since" {
			if age, err := time.ParseDuration(rest[1]); err == nil {
				since = time.Now().UTC().Add(-age).Format("2006-01-02T15:04:05Z")
			} else {
				since = rest[1]
			}
		}
		for _, line := range strings.SplitAfter(string(data), "\n") {
			if stamp, _, _ := strings.Cut(line, " "); since == "" || stamp >= since {
				fmt.Print(line)
			}
		}
	case command == "run" && slices.Contains(rest, "--restore-backup") && os.Getenv("FAKE_RESTORE_FAILS") != "":
		fmt.Fprintln(os.Stderr, "no space left on device")
		return 1
	case command == "run" && slices.Contains(rest, "tar") && os.Getenv("FAKE_UNPACK_FAILS") != "":
		if os.Getenv("FAKE_UNPACK_FAILS") == "interrupt" {
			return interruptParent()
		}
		fmt.Fprintln(os.Stderr, "no space left on device")
		return 1
	case command == "run":
		return f.run(rest)
	case command == "exec":
		rest = slices.DeleteFunc(rest, func(a string) bool { return a == "-T" })
		if rest[0] == "-u" {
			rest = rest[2:]
		}
		argv := []string{rest[1]}
		for _, arg := range rest[2:] {
			argv = append(argv, f.local(arg))
		}
		return passthrough(argv)
	}
	return 0
}
