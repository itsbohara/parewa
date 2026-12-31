package main

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/ulikunitz/xz"
)

const cliVersion = "2.0.2"

var cliSHA256 = map[string]string{ // from the release's sha256.sum; static (musl) builds
	"x86_64":  "71027ee7205085bb88994668fba018866de0620a4185ae758ef25ef405d694d5",
	"aarch64": "66b9129d36288396934a5296b49c595280e91dd1d323100f205e26bc21fbf51c",
}

var secretVariables = []string{"RELAY_PASSWORD", "BACKUP_SECRET_ACCESS_KEY", "RESTORE_ACCESS_KEY_ID",
	"RESTORE_SECRET_ACCESS_KEY", "PAREWA_ADMIN_PASSWORD", "STALWART_TOKEN"}

// guard turns Ctrl-C, SIGTERM and a lost SSH session into a cancelled context,
// so that cleanup still runs.
func guard() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
}

// environment is the process environment, then overrides, without secrets.
func environment(overrides map[string]string) []string {
	values := map[string]string{}
	for _, item := range os.Environ() {
		key, value, _ := strings.Cut(item, "=")
		values[key] = value
	}
	for key, value := range overrides {
		values[key] = value
	}
	for _, key := range secretVariables {
		delete(values, key)
	}
	list := make([]string, 0, len(values))
	for key, value := range values {
		list = append(list, key+"="+value)
	}
	slices.Sort(list)
	return list
}

// shellSplit splits a command the way a shell splits words and quotes.
func shellSplit(text string) []string {
	var words []string
	var word strings.Builder
	var quote rune
	started, escaped := false, false
	for _, r := range text {
		switch {
		case escaped:
			word.WriteRune(r)
			escaped = false
		case r == '\\' && quote != '\'':
			escaped, started = true, true
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				word.WriteRune(r)
			}
		case r == '\'' || r == '"':
			quote, started = r, true
		case r == ' ' || r == '\t' || r == '\n':
			if started {
				words = append(words, word.String())
				word.Reset()
				started = false
			}
		default:
			word.WriteRune(r)
			started = true
		}
	}
	if started {
		words = append(words, word.String())
	}
	return words
}

type result struct {
	stdout, stderr []byte
	failed         bool
}

// execute runs a program. A non-zero exit is reported in the result.
func execute(ctx context.Context, argv, env []string, data []byte) (result, error) {
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Env = env
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 10 * time.Second
	if data != nil {
		cmd.Stdin = bytes.NewReader(data)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		return result{}, errInterrupted
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return result{}, err
	}
	return result{stdout.Bytes(), stderr.Bytes(), err != nil}, nil
}

// Stack runs `docker compose` on this project.
type Stack struct {
	command []string
	env     map[string]string
}

type call struct {
	ctx      context.Context // nil: not interruptible
	recovery string          // password: add compose.recovery.yaml
	data     []byte
}

func newStack(env map[string]string) *Stack {
	command := shellSplit(or(os.Getenv("PAREWA_COMPOSE"), "docker compose"))
	return &Stack{command, env}
}

// try runs compose and leaves a non-zero exit to the caller.
func (s *Stack) try(c call, args ...string) (result, error) {
	if c.ctx == nil {
		c.ctx = context.Background()
	}
	argv := append(slices.Clone(s.command), "-f", filepath.Join(rootDir, "compose.yaml"))
	env := environment(s.env)
	if c.recovery != "" {
		argv = append(argv, "-f", filepath.Join(rootDir, "compose.recovery.yaml"))
		env = append(env, "PAREWA_RECOVERY_PASSWORD="+c.recovery)
	}
	return execute(c.ctx, append(argv, args...), env, c.data)
}

func (s *Stack) run(c call, args ...string) (result, error) {
	r, err := s.try(c, args...)
	if err == nil && r.failed {
		err = failf("docker compose %s failed:\n%s", strings.Join(args, " "), strings.TrimSpace(string(r.stderr)))
	}
	return r, err
}

// startMail starts the mail services and waits for them to be healthy. It is
// called while cleaning up, so it cannot be interrupted, and it prints its
// warning itself: an interrupted run exits without a message.
func (s *Stack) startMail() {
	if _, err := s.run(call{}, "up", "-d", "--wait"); err != nil {
		fmt.Fprintf(os.Stderr, "WARNING: the mail services did not start again, so mail may be down. "+
			"Run `sudo docker compose up -d --wait` in %s.\n%v\n", rootDir, err)
	}
}

func cliBinary() (string, error) {
	if override := os.Getenv("PAREWA_CLI"); override != "" {
		return override, nil
	}
	arch := map[string]string{"amd64": "x86_64", "arm64": "aarch64"}[runtime.GOARCH]
	if arch == "" {
		return "", failf("unsupported processor: %s", runtime.GOARCH)
	}
	target := filepath.Join(rootDir, ".cache", "stalwart-cli-"+cliVersion+"-"+arch)
	if _, err := os.Stat(target); err == nil {
		return target, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	url := fmt.Sprintf("https://github.com/stalwartlabs/cli/releases/download/v%s/stalwart-cli-%s-unknown-linux-musl.tar.xz",
		cliVersion, arch)
	fmt.Println("Downloading stalwart-cli " + cliVersion)
	client := &http.Client{Timeout: 5 * time.Minute}
	response, err := client.Get(url)
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return "", failf("downloading stalwart-cli: HTTP %d", response.StatusCode)
	}
	archive, err := io.ReadAll(response.Body)
	if err != nil {
		return "", err
	}
	return target, installCLI(archive, cliSHA256[arch], target)
}

// installCLI unpacks stalwart-cli from a .tar.xz that matches the pinned checksum.
func installCLI(archive []byte, checksum, target string) error {
	sum := sha256.Sum256(archive)
	if hex.EncodeToString(sum[:]) != checksum {
		return failf("stalwart-cli download does not match its pinned checksum")
	}
	decompressed, err := xz.NewReader(bytes.NewReader(archive))
	if err != nil {
		return err
	}
	files := tar.NewReader(decompressed)
	for {
		header, err := files.Next()
		if err != nil {
			return failf("no stalwart-cli in the archive: %v", err)
		}
		if header.Typeflag != tar.TypeReg || path.Base(header.Name) != "stalwart-cli" {
			continue
		}
		binary, err := io.ReadAll(files)
		if err != nil {
			return err
		}
		if err := os.Mkdir(filepath.Dir(target), 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
		partial := target + ".partial"
		if err := os.WriteFile(partial, binary, 0o755); err != nil {
			return err
		}
		if err := os.Chmod(partial, 0o755); err != nil {
			return err
		}
		return os.Rename(partial, target)
	}
}
