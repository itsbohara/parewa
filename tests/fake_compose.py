#!/usr/bin/env python3
"""Stands in for `docker compose` in test_install.py: runs a native Stalwart.

Only the subcommands install.py uses. SnappyMail is a directory of files; its
program is not run. State lives in $FAKE_DIR.
"""
import os, signal, subprocess, sys, time
from pathlib import Path

DIR = Path(os.environ["FAKE_DIR"])
PID, MODE = DIR / "stalwart.pid", DIR / "stalwart.mode"


def running():
    try:
        os.kill(int(PID.read_text()), 0)
        return True
    except (OSError, ValueError):
        return False


def stop():
    if running():
        pid = int(PID.read_text())
        os.kill(pid, signal.SIGTERM)
        for _ in range(200):
            if not running():
                break
            time.sleep(0.05)
        else:
            os.kill(pid, signal.SIGKILL)
    PID.unlink(missing_ok=True)


def start(mode, password):
    if running() and MODE.read_text() == mode:
        return
    stop()
    env = dict(os.environ, STALWART_HOSTNAME=os.environ["MAIL_HOSTNAME"])
    if mode == "recovery":
        env.update(STALWART_RECOVERY_MODE="1", STALWART_RECOVERY_ADMIN=f"admin:{password}")
    with (DIR / "stalwart.log").open("a") as log:
        process = subprocess.Popen(
            [os.environ["STALWART"], "--config", str(DIR / "config.json")],
            env=env, stdout=log, stderr=log, start_new_session=True)
    PID.write_text(str(process.pid))
    MODE.write_text(mode)


def run(rest):
    """`run`: the service's program (or --entrypoint) on this machine, with -v paths mapped."""
    mounts, entrypoint = {}, None
    while rest[0].startswith("-"):
        flag = rest.pop(0)
        if flag == "-v":
            source, target, _ = rest.pop(0).split(":")
            mounts[target] = source
        elif flag == "--entrypoint":
            entrypoint = rest.pop(0)
    service, args = rest[0], rest[1:]
    mounts["/etc/stalwart/config.json"] = str(DIR / "config.json")
    args = [mounts.get(a, a).replace("/var/lib/", f"{DIR}/var/lib/") for a in args]
    if service == "stalwart":
        assert not running(), "stalwart must be stopped first"
    sys.exit(subprocess.run([entrypoint or os.environ["STALWART"], *args]).returncode)


def main(args):
    recovery = False
    while args and args[0] == "-f":
        recovery |= args[1].endswith("compose.recovery.yaml")
        args = args[2:]
    command, rest = args[0], args[1:]
    with (DIR / "calls.log").open("a") as log:
        log.write(f"{'recovery ' if recovery else ''}{command} {' '.join(rest)}\n")
    if command == "up":
        start("recovery" if recovery else "normal", os.environ.get("PAREWA_RECOVERY_PASSWORD"))
    elif command == "rm" or (command == "stop" and "stalwart" in rest):
        stop()
    elif command == "logs":
        print((DIR / "stalwart.log").read_text())  # ignores --since
    elif command == "run":
        run(rest)
    elif command == "exec":
        rest = [a for a in rest if a != "-T"]
        if rest[0] == "-u":
            rest = rest[2:]
        inside = [a.replace("/var/lib/", f"{DIR}/var/lib/") for a in rest[1:]]
        sys.exit(subprocess.run(inside).returncode)


if __name__ == "__main__":
    main(sys.argv[1:])
