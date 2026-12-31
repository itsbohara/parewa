# The `parewa` program

One static Go program (x86-64 and ARM64) with the subcommands `install`, `dns`, `backup` and `restore`. It replaces the Python scripts. The server needs neither Python, Go nor the `openssl` command to run it.

| Command | Options | Details |
|---|---|---|
| `sudo ./parewa install` | `--force`, `--new-relay-password`, `--new-backup-secret` | [Installing](install.md) |
| `sudo ./parewa dns` | `--print`, `--domain`, `--ses-dkim-tokens`, `--resolver` | [DNS records](dns.md) |
| `sudo ./parewa backup` | `--now`, `--status` | [Backup](backup.md) |
| `sudo ./parewa restore` | `--key-file`, `--backup`, `--from`, `--list`, `--yes` | [Restore](backup.md#restore) |

`./parewa <command> -h` explains the options. It is written in Go, as the later admin API will be ([languages](architecture.md#languages)).

It lives in the Parewa Mail folder, next to `compose.yaml`, and keeps `.env`, `secrets/` and `.cache/` there.

## Getting it onto a server
Build it from the cloned source, with Go running inside Docker (already required):
```sh
sudo git clone https://github.com/itsbohara/parewa.git /opt/parewa
cd /opt/parewa
sudo ./build.sh
sudo ./parewa install
```
`build.sh` uses a Go image pinned by digest and writes `./parewa`. The first build downloads that image from Docker Hub and one Go module (`github.com/ulikunitz/xz`, checked against `go.sum`) from `proxy.golang.org`.

Why this way: the program always matches the `compose.yaml` and configuration files beside it, and nothing has to be published or trusted beyond the source and the pinned image. Downloading prebuilt binaries would need a release process, which the project does not have yet.

To build both processors' binaries (for example to copy one to another machine): `sudo ./build.sh all`, which writes `dist/parewa-linux-amd64` and `dist/parewa-linux-arm64`. A copied binary must go into a checkout of the same commit.

## Updating
```sh
cd /opt/parewa
sudo git pull
sudo ./build.sh
sudo ./parewa install
```

## Moving from the Python scripts
`.env`, `secrets/`, the downloaded `stalwart-cli` and existing backups are used as they are. After `git pull`, **run `sudo ./parewa install` straight away**: until then the daily backup timer still points at the deleted `backup.py`, and backups do not run. The first run applies the configuration once more (mail pauses briefly); accounts, keys and passwords are kept.

| Before | Now |
|---|---|
| `sudo ./install.py` (`--force`, `--new-relay-password`, `--new-backup-secret`) | `sudo ./parewa install` (same options) |
| `sudo ./check_dns.py` (`--print`, `--domain`, `--ses-dkim-tokens`, `--resolver`) | `sudo ./parewa dns` (same options) |
| `sudo ./backup.py` (`--now`) | `sudo ./parewa backup` (`--now`) |
| `sudo ./restore.py` (`--key-file`, `--backup`, `--from`, `--list`, `--yes`) | `sudo ./parewa restore` (same options) |

Environment variables (`RELAY_PASSWORD`, `BACKUP_SECRET_ACCESS_KEY`, `RESTORE_*`, `PAREWA_*`, `DNS_RESOLVER`) are unchanged.

Differences in behaviour:
- SIGTERM and a dropped SSH session are now handled like Ctrl-C: an interrupted install does not stay in recovery mode.
- Appending answers to a `.env` with no final newline no longer joins two settings.

## Tests
With Go 1.27 on a development machine:
```sh
go test ./cmd/parewa
```
Some tests are skipped unless their programs are available (`go test -v` shows which):

| Tests | Need |
|---|---|
| Installer, relay, backup and restore | `STALWART` (1.3.2), `STALWART_CLI` (2.0.2) and `PEBBLE` set to the programs; `openssl`; free ports 25, 143-995, 8080 |
| Compose file and Caddy routing | Docker Compose (or `COMPOSE`), `caddy` (or `CADDY`), `openssl` |

The test program stands in for `docker compose`, so none of this exercises real containers.

GitHub Actions ([v01.yml](../.github/workflows/v01.yml)) runs these tests and, with real Docker, [ci/e2e.sh](../ci/e2e.sh): build, install twice, mail, SnappyMail, backup and restore, using a test certificate authority and a local S3 stand-in. The script destroys data and only runs there.
