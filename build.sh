#!/bin/sh
# Builds parewa with Go inside Docker, so the server needs no Go. See docs/binary.md.
#   sudo ./build.sh        ./parewa, for this machine
#   sudo ./build.sh all    dist/parewa-linux-amd64 and dist/parewa-linux-arm64
set -eu
cd "$(dirname "$0")"
IMAGE=golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa

build() { # processor ("" for this machine's), output file
	docker run --rm -v "$PWD:/src" -w /src -e CGO_ENABLED=0 -e GOOS=linux -e GOARCH="$1" "$IMAGE" \
		go build -trimpath -buildvcs=false -ldflags="-s -w" -o "$2" ./cmd/parewa
}

case "${1-}" in
"") build "" parewa && echo "Built ./parewa" ;;
all)
	for arch in amd64 arm64; do build "$arch" "dist/parewa-linux-$arch"; done
	echo "Built dist/parewa-linux-amd64 and dist/parewa-linux-arm64"
	;;
*)
	echo "usage: $0 [all]" >&2
	exit 2
	;;
esac
