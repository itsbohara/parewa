package main

import (
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"unsafe"
)

func termios(request uintptr, state *syscall.Termios) error {
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, os.Stdin.Fd(), request, uintptr(unsafe.Pointer(state)))
	if errno != 0 {
		return errno
	}
	return nil
}

// interactive reports whether questions can be asked.
func interactive() bool {
	var state syscall.Termios
	return termios(syscall.TCGETS, &state) == nil
}

// readLine reads byte by byte, so nothing meant for a later question is swallowed.
func readLine() (string, error) {
	var line []byte
	one := make([]byte, 1)
	for {
		n, err := os.Stdin.Read(one)
		if n == 1 {
			if one[0] == '\n' {
				return strings.TrimRight(string(line), "\r"), nil
			}
			line = append(line, one[0])
		}
		if err != nil {
			return "", failf("no answer: %v", err)
		}
	}
}

func input(prompt string) (string, error) {
	fmt.Print(prompt + ": ")
	return readLine()
}

// password asks without showing what is typed, and restores the terminal on Ctrl-C.
func password(prompt string) (string, error) {
	var old syscall.Termios
	if err := termios(syscall.TCGETS, &old); err != nil {
		return "", err
	}
	hidden := old
	hidden.Lflag &^= syscall.ECHO
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	if err := termios(syscall.TCSETS, &hidden); err != nil {
		return "", err
	}
	defer func() { _ = termios(syscall.TCSETS, &old); fmt.Println() }()
	fmt.Print(prompt + ": ")
	type answer struct {
		line string
		err  error
	}
	done := make(chan answer, 1)
	go func() {
		line, err := readLine()
		done <- answer{line, err}
	}()
	select {
	case a := <-done:
		return a.line, a.err
	case <-signals:
		return "", errInterrupted
	}
}
