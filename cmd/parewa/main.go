// Command parewa installs and looks after a Parewa Mail server.
//
// The binary lives in the Parewa Mail folder, next to compose.yaml: .env,
// secrets/ and .cache/ are read and written there.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

const usage = `Usage: sudo ./parewa <command> [options]

  install   install or reconfigure the mail server (safe to run again)
  dns       print the DNS records your mail needs, then check them
  backup    back up webmail data and .env, and check Stalwart's mail backup
            (--status: how the last run went)
  restore   restore mail, accounts, configuration and webmail data

./parewa <command> -h lists the options.
`

// Set by setRoot: the folder that holds the binary, and its secrets/.
var rootDir, secretsDir, executable string

// errExit ends the program with a status after the message has been printed.
type errExit int

func (e errExit) Error() string { return fmt.Sprintf("exit status %d", int(e)) }

var errInterrupted = errExit(130)

func failf(format string, args ...any) error { return fmt.Errorf(format, args...) }

func setRoot() error {
	path, err := os.Executable()
	if err != nil {
		return err
	}
	if path, err = filepath.EvalSymlinks(path); err != nil {
		return err
	}
	executable, rootDir = path, filepath.Dir(path)
	secretsDir = filepath.Join(rootDir, "secrets")
	if _, err := os.Stat(filepath.Join(rootDir, "compose.yaml")); err != nil {
		return failf("no compose.yaml next to %s; put parewa in the Parewa Mail folder (docs/binary.md)", path)
	}
	return nil
}

// parseFlags accepts no positional arguments. Usage errors exit 2.
func parseFlags(flags *flag.FlagSet, args []string) error {
	err := flags.Parse(args)
	if errors.Is(err, flag.ErrHelp) {
		return errExit(0)
	}
	if err != nil {
		return errExit(2)
	}
	if flags.NArg() > 0 {
		fmt.Fprintf(flags.Output(), "unexpected argument: %s\n", flags.Arg(0))
		return errExit(2)
	}
	return nil
}

func newFlags(name, summary string) *flag.FlagSet {
	flags := flag.NewFlagSet("parewa "+name, flag.ContinueOnError)
	flags.Usage = func() {
		fmt.Fprintf(flags.Output(), "Usage: parewa %s [options]\n\n%s\n\n", name, summary)
		flags.PrintDefaults()
	}
	return flags
}

func run(args []string, stderr io.Writer) int {
	commands := map[string]func([]string) error{
		"install": runInstall, "dns": runDNS, "backup": runBackup, "restore": runRestore,
	}
	if len(args) == 0 || commands[args[0]] == nil {
		fmt.Fprint(stderr, usage)
		if len(args) > 0 && (args[0] == "-h" || args[0] == "--help" || args[0] == "help") {
			return 0
		}
		return 2
	}
	err := setRoot()
	if err == nil {
		err = commands[args[0]](args[1:])
		if (args[0] == "install" || args[0] == "dns") && err != errExit(0) && err != errExit(2) {
			defer warnBackup(stderr) // after the command's own error, if any
		}
	}
	var status errExit
	switch {
	case err == nil:
		return 0
	case errors.As(err, &status):
		return int(status)
	}
	fmt.Fprintf(stderr, "Error: %v\n", err)
	return 1
}

func main() { os.Exit(run(os.Args[1:], os.Stderr)) }
