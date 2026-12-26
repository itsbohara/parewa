package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const api = "http://127.0.0.1:8080"

// Stalwart runs stalwart-cli. The password never goes on a command line.
type Stalwart struct {
	ctx      context.Context
	binary   string
	password string
	env      []string
}

func newStalwart(ctx context.Context, binary, password, user string) *Stalwart {
	env := environment(map[string]string{"STALWART_URL": api, "STALWART_USER": user, "STALWART_PASSWORD": password})
	return &Stalwart{ctx, binary, password, env}
}

func (s *Stalwart) run(data []byte, args ...string) (string, error) {
	r, err := execute(s.ctx, append([]string{s.binary}, args...), s.env, data)
	if err != nil {
		return "", err
	}
	if r.failed {
		return "", failf("stalwart-cli %s failed:\n%s", args[0],
			strings.TrimSpace(string(r.stdout)+string(r.stderr)))
	}
	return string(r.stdout), nil
}

type object struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	Directory   string `json:"directory"`
}

func (s *Stalwart) query(kind, fields string, where ...string) ([]object, error) {
	args := []string{"query", kind, "--json", "--fields", fields}
	for _, condition := range where {
		args = append(args, "--where", condition)
	}
	out, err := s.run(nil, args...)
	if err != nil {
		return nil, err
	}
	var found []object
	for _, line := range strings.Split(out, "\n") {
		if !strings.HasPrefix(line, "{") {
			continue
		}
		var o object
		if err := json.Unmarshal([]byte(line), &o); err != nil {
			return nil, failf("stalwart-cli query %s: %v", kind, err)
		}
		found = append(found, o)
	}
	return found, nil
}

// get decodes `stalwart-cli get` into value.
func (s *Stalwart) get(value any, args ...string) error {
	out, err := s.run(nil, append(append([]string{"get"}, args...), "--json")...)
	if err != nil {
		return err
	}
	if err := json.Unmarshal([]byte(out), value); err != nil {
		return failf("stalwart-cli get %s: %v", args[0], err)
	}
	return nil
}

func (s *Stalwart) wait(limit time.Duration) error {
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	deadline := time.Now().Add(limit)
	for {
		response, err := client.Get(api + "/healthz/live")
		if err == nil {
			response.Body.Close()
			if response.StatusCode < 400 {
				return nil
			}
		}
		if time.Now().After(deadline) {
			return failf("Stalwart did not start; see: docker compose logs stalwart")
		}
		select {
		case <-s.ctx.Done():
			return errInterrupted
		case <-time.After(time.Second):
		}
	}
}

// adminClient signs in to the running server as its administrator, for dns and backup.
func adminClient(settings Settings) (*Stalwart, error) {
	user := settings.AdminUser + "@" + settings.MailDomain
	stored, err := readSecret(filepath.Join(secretsDir, "admin_password"))
	if err != nil {
		return nil, err
	}
	binary, err := cliBinary()
	if err != nil {
		return nil, err
	}
	for _, candidate := range []string{os.Getenv("PAREWA_ADMIN_PASSWORD"), stored} {
		if candidate == "" {
			continue
		}
		client := newStalwart(context.Background(), binary, candidate, user)
		if _, err := client.query("Domain", "id"); err == nil {
			return client, nil
		}
	}
	if !interactive() {
		return nil, failf("could not sign in as the administrator; set PAREWA_ADMIN_PASSWORD")
	}
	typed, err := password("Password of " + user + " (not shown)")
	if err != nil {
		return nil, err
	}
	client := newStalwart(context.Background(), binary, typed, user)
	_, err = client.query("Domain", "id")
	return client, err
}
