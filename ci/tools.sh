#!/usr/bin/env bash
# CI only: download the programs the Go tests run against, checksum-pinned, into
# the folder $1 and print their variables for GITHUB_ENV.
set -euo pipefail
dir=$1
mkdir -p "$dir"
cd "$dir"

case $(uname -m) in
x86_64)
	arch=amd64 machine=x86_64
	stalwart_sum=93f67daa04f446db3ed077549e116f0aa8cd25e23fc8d26616fcfcdc5c56aa45 cli_sum=71027ee7205085bb88994668fba018866de0620a4185ae758ef25ef405d694d5 pebble_sum=4f2fcb5bca8c85c9cf73ad140fccfc0d2be40bd81ab99879c79b7b8a0b4f70ed caddy_sum=5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb
	;;
aarch64)
	arch=arm64 machine=aarch64
	stalwart_sum=b5d5b44c1280932595ca14d01ce7114dff4c6c5a51c52fc487ef7a63cbf916f9 cli_sum=66b9129d36288396934a5296b49c595280e91dd1d323100f205e26bc21fbf51c pebble_sum=b53fd072a69eb7692451de4e8b0667e0bdf5cccd7e36fc51b8eaf2fcc135ed9f caddy_sum=5e377cff994fc9362a6fcf695c53f226cfca3a3ef85bd3a3687cf252d6310165
	;;
*) echo "unsupported machine: $(uname -m)" >&2 && exit 1 ;;
esac

fetch() { # url, sha256
	curl -sSfL --retry 3 -o "${1##*/}" "$1"
	echo "$2  ${1##*/}" | sha256sum -c - >&2
}

fetch "https://github.com/stalwartlabs/stalwart/releases/download/v1.3.2/stalwart-$machine-unknown-linux-gnu.tar.gz" "$stalwart_sum"
fetch "https://github.com/stalwartlabs/cli/releases/download/v2.0.2/stalwart-cli-$machine-unknown-linux-musl.tar.xz" "$cli_sum"
fetch "https://github.com/letsencrypt/pebble/releases/download/v2.10.1/pebble-linux-$arch.tar.gz" "$pebble_sum"
fetch "https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_$arch.tar.gz" "$caddy_sum"
tar xzf stalwart-*.tar.gz
tar xJf stalwart-cli-*.tar.xz
tar xzf pebble-*.tar.gz
tar xzf caddy_*.tar.gz caddy

echo "STALWART=$PWD/stalwart"
echo "STALWART_CLI=$(find "$PWD" -type f -name stalwart-cli)"
echo "PEBBLE=$(find "$PWD" -type f -name pebble)"
echo "CADDY=$PWD/caddy"
chmod +x stalwart "$(find . -type f -name stalwart-cli)" "$(find . -type f -name pebble)" caddy
