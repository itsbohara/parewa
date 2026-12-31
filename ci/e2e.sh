#!/usr/bin/env bash
# The v0.1 end-to-end test with real Docker. FOR A THROWAWAY MACHINE ONLY: it
# runs as root, edits /etc/hosts and the trust store, and deletes the Parewa
# volumes and secrets/. GitHub Actions runs it (.github/workflows/v01.yml).
set -euo pipefail

[[ ${GITHUB_ACTIONS-} == true ]] || { echo "refusing to run outside GitHub Actions: this destroys data" >&2; exit 1; }
[[ $EUID == 0 ]] || { echo "run with sudo --preserve-env=GITHUB_ACTIONS" >&2; exit 1; }

cd "$(dirname "$0")/.."
root=$PWD
run=$root/ci/run
compose=$root/ci/compose
export PAREWA_COMPOSE=$compose MAIL_HOST=mail.example.test
webmail=https://webmail.example.test
# Outside secrets/, which the test destroys: the "off the server" copy of the key.
offline=$(mktemp -d)

step() { printf '\n=== %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
random() { openssl rand -hex 16; }

diagnose() {
	status=$?
	if [[ $status != 0 ]]; then
		step "diagnostics"
		# Who holds the public ports, should Docker have found one in use.
		ss -tuanp '( sport = :25 or sport = :80 or sport = :443 or sport = :465 or sport = :993 )' || true
		"$compose" ps -a || true
		"$compose" logs --no-color --tail 200 || true
	fi
	rm -rf "$offline"
}
trap diagnose EXIT

# retry SECONDS COMMAND...
retry() {
	local end=$((SECONDS + $1))
	shift
	until "$@" >/dev/null 2>&1; do
		((SECONDS < end)) || { "$@" || true; fail "gave up waiting for: $*"; }
		sleep 3
	done
}

cli() { STALWART_URL=http://127.0.0.1:8080 STALWART_USER=$1 STALWART_PASSWORD=$2 "$root"/.cache/stalwart-cli-* "${@:3}"; }
admin_cli() { cli admin@example.test "$PASSWORD_ADMIN" "$@"; }
mail() { python3 -B "$root/ci/mailtest.py" "$@"; }
field() { python3 -c 'import json,sys; print(json.loads(sys.stdin.readline())[sys.argv[1]])' "$1"; }

# A certificate for the name, on this port, that verifies against the system store.
certificate() {
	openssl s_client -connect "$MAIL_HOST:$1" -servername "$MAIL_HOST" -verify_hostname "$MAIL_HOST" \
		-verify_return_error </dev/null
}

healthy() {
	local service id
	for service in stalwart caddy snappymail; do
		id=$("$compose" ps -q "$service")
		[[ -n $id && $(docker inspect -f '{{.State.Status}} {{.State.Health.Status}} {{.RestartCount}}' "$id") == "running healthy 0" ]] ||
			{ echo "$service: $(docker inspect -f '{{.State.Status}} {{.State.Health.Status}} restarts={{.RestartCount}}' "$id")"; return 1; }
	done
}

state() {
	local service
	for service in stalwart caddy snappymail; do
		docker inspect -f '{{.Name}} {{.Id}} {{.State.StartedAt}}' "$("$compose" ps -q "$service")"
	done
	sha256sum .env secrets/*
	stat -c '%n %a %u' secrets secrets/*
	local kind ids
	for kind in Domain Account DkimSignature MtaRoute MtaTlsStrategy AcmeProvider SymmetricKey; do
		# Assigned first, so a failed query stops the test instead of comparing as empty.
		ids=$(admin_cli query "$kind" --json --fields id)
		echo "$kind $(sort <<<"$ids" | tr '\n' ' ')"
	done
}

step "versions"
uname -m
docker version --format 'Docker {{.Server.Version}}'
docker compose version

step "test certificate authority, names and settings (test-only)"
[[ ! -e .env && ! -e secrets ]] || fail ".env or secrets/ already exist: not a clean machine"
mkdir -p "$run"
chmod 755 "$run"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Parewa CI test CA" \
	-addext keyUsage=critical,keyCertSign,cRLSign -keyout "$offline/ca.key" -out "$run/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj /CN=ci-services -keyout "$run/server.key" -out "$offline/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:pebble,DNS:s3.ci.test,DNS:localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nauthorityKeyIdentifier=keyid\n' >"$offline/ext"
openssl x509 -req -in "$offline/server.csr" -CA "$run/ca.pem" -CAkey "$offline/ca.key" -CAcreateserial -days 2 \
	-extfile "$offline/ext" -out "$run/server.pem" 2>/dev/null
# Throwaway key, read by the unprivileged test containers.
chmod 644 "$run/server.key"
cat >"$run/pebble.json" <<'JSON'
{"pebble": {"listenAddress": "0.0.0.0:14000", "managementListenAddress": "0.0.0.0:15000",
  "certificate": "/ci/server.pem", "privateKey": "/ci/server.key", "httpPort": 80, "tlsPort": 443}}
JSON
sed 's|^\temail {$ACME_EMAIL}$|&\n\tacme_ca https://pebble:14000/dir\n\tacme_ca_root /ci/ca.pem|' config/caddy/Caddyfile >"$run/Caddyfile"
grep -q acme_ca_root "$run/Caddyfile" || fail "could not point Caddy at the test CA"
cp /etc/ssl/certs/ca-certificates.crt "$run/bundle.pem"

relay_password=$(random)
cat >.env <<ENV
MAIL_DOMAIN=example.test
MAIL_HOSTNAME=mail.example.test
WEBMAIL_HOSTNAME=webmail.example.test
ACME_EMAIL=admin@example.test
ACME_DIRECTORY=https://pebble:14000/dir
RELAY_PROVIDER=smtp
RELAY_HOST=relay.ci.test
RELAY_PORT=587
RELAY_USERNAME=ci-relay-user
ENV
echo "127.0.0.1 mail.example.test webmail.example.test" >>/etc/hosts
echo "172.30.25.40 s3.ci.test" >>/etc/hosts

step "build.sh"
./build.sh
[[ -x parewa ]] || fail "no ./parewa"
./parewa help

step "start the test CA and the S3 stand-in"
"$compose" up -d challtestsrv pebble s3
retry 90 curl -sS --cacert "$run/ca.pem" --resolve pebble:15000:172.30.25.14 -f https://pebble:15000/roots/0
curl -sSf --cacert "$run/ca.pem" --resolve pebble:15000:172.30.25.14 https://pebble:15000/roots/0 >"$offline/pebble-root.pem"
# Trust on this machine (Python, curl, parewa) and in the containers.
cp "$run/ca.pem" /usr/local/share/ca-certificates/parewa-ci.crt
cp "$offline/pebble-root.pem" /usr/local/share/ca-certificates/parewa-ci-pebble.crt
update-ca-certificates >/dev/null
# Written in place: containers already mounting the file see the new content.
cat /etc/ssl/certs/ca-certificates.crt >"$run/bundle.pem"
chmod 644 "$run"/bundle.pem "$run"/ca.pem "$run"/server.pem "$run"/Caddyfile "$run"/pebble.json
retry 90 curl -sS https://s3.ci.test:9000/moto-api/
keys=$("$compose" exec -T s3 python3 - setup <ci/s3.py)
upload_id=$(echo "$keys" | python3 -c 'import json,sys; print(json.load(sys.stdin)["uploader"][0])')
upload_secret=$(echo "$keys" | python3 -c 'import json,sys; print(json.load(sys.stdin)["uploader"][1])')
cat >>.env <<ENV
BACKUP_BUCKET=parewa-ci
BACKUP_REGION=us-east-1
BACKUP_ENDPOINT=https://s3.ci.test:9000
BACKUP_ACCESS_KEY_ID=$upload_id
ENV

parewa_install() { RELAY_PASSWORD=$relay_password BACKUP_SECRET_ACCESS_KEY=$upload_secret ./parewa install "$@"; }

step "parewa install"
parewa_install </dev/null
PASSWORD_ADMIN=$(cat secrets/admin_password)
export PASSWORD_ADMIN

step "containers healthy"
retry 120 healthy
"$compose" ps
for f in relay_password backup_key backup_secret_key; do
	[[ $(stat -c '%a %u' "secrets/$f") == "400 2000" ]] || fail "secrets/$f is not 400, uid 2000"
	"$compose" exec -T stalwart test -r "/run/secrets/$f" || fail "Stalwart cannot read $f"
done
systemctl is-enabled parewa-backup.timer

step "certificates verify on 465, 993 and 443"
retry 300 certificate 465
retry 60 certificate 993
retry 120 curl -sS -o /dev/null "https://$MAIL_HOST/"
retry 120 curl -sS -o /dev/null "$webmail/"
[[ $(curl -sS -o /dev/null -w '%{http_code}' "$webmail/?admin") == 403 ]] || fail "SnappyMail's admin panel is public"

step "web UI on /admin and /account (downloaded from GitHub at first start)"
for page in admin account; do
	code=$(curl -sSL -o /dev/null -w '%{http_code}' "https://$MAIL_HOST/$page")
	[[ $code == 200 ]] || fail "/$page answered $code"
	echo "/$page: 200"
done

step "second install changes nothing"
state >"$offline/before"
output=$(parewa_install </dev/null)
echo "$output"
grep -q "Already configured; nothing to change." <<<"$output" || fail "the second run applied something"
state >"$offline/after"
diff "$offline/before" "$offline/after" || fail "the second run changed something"
echo "containers, start times, secrets, .env and server objects are identical"

step "a second user"
PASSWORD_BOB=$(random)
export PASSWORD_BOB
domain=$(admin_cli query Domain --json --fields id | field id)
printf '{"@type":"create","object":"Account","value":{"bob":{"@type":"User","name":"bob","domainId":"%s","credentials":{"0":{"@type":"Password","secret":"%s"}}}}}\n' \
	"$domain" "$PASSWORD_BOB" | admin_cli apply --stdin --quiet

step "local send and receive"
mail send admin@example.test bob@example.test ci-admin-to-bob
mail wait bob@example.test ci-admin-to-bob
mail send bob@example.test admin@example.test ci-bob-to-admin
mail wait admin@example.test ci-bob-to-admin
mail refused bob@example.test

step "SnappyMail: sign in, read, send"
mail webmail "$webmail" bob@example.test admin@example.test ci-from-webmail ci-admin-to-bob
mail wait admin@example.test ci-from-webmail
mail wait bob@example.test ci-from-webmail "Sent Items"
mail webmail-refused "$webmail" bob@example.test

step "encryption at rest is off"
encryption=$(admin_cli get Encryption --json)
echo "$encryption"
[[ $encryption == *'"atRestEnable":false'* ]] || fail "encryption at rest is on"
# A user can still save the preference. It must have no effect.
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=bob -addext 'subjectAltName=email:bob@example.test' \
	-addext keyUsage=keyEncipherment -addext extendedKeyUsage=emailProtection \
	-keyout "$offline/bob.key" -out "$offline/bob.pem" 2>/dev/null
python3 -c 'import json,sys; print(json.dumps({"@type":"create","object":"PublicKey","value":{"bob":{"description":"ci","key":open(sys.argv[1]).read()}}}))' \
	"$offline/bob.pem" | cli bob@example.test "$PASSWORD_BOB" apply --stdin --quiet
public_key=$(cli bob@example.test "$PASSWORD_BOB" query PublicKey --json --fields id | field id)
cli bob@example.test "$PASSWORD_BOB" update AccountSettings --json \
	"{\"encryptionAtRest\":{\"@type\":\"Enabled\",\"publicKey\":\"$public_key\",\"encryptOnAppend\":true,\"allowSpamTraining\":true}}"
cli bob@example.test "$PASSWORD_BOB" get AccountSettings --json
mail send admin@example.test bob@example.test ci-after-opt-in
mail wait bob@example.test ci-after-opt-in
mail webmail "$webmail" bob@example.test admin@example.test ci-sent-after-opt-in ci-after-opt-in
mail wait bob@example.test ci-sent-after-opt-in "Sent Items"

step "back up"
"$compose" exec -T -u www-data snappymail sh -c 'echo ci-webmail-only-data >/var/lib/snappymail/_data_/ci-marker'
./parewa backup --now </dev/null
# The unit the timer starts, as installed.
systemctl start parewa-backup.service || { journalctl -u parewa-backup.service --no-pager; fail "the backup unit failed"; }
echo "$keys" | "$compose" exec -T s3 python3 -c "$(cat ci/s3.py)" check ci-webmail-only-data ci-admin-to-bob example.test
cp secrets/backup_key "$offline/backup_key"
chmod 600 "$offline/backup_key"
old_admin=$PASSWORD_ADMIN

step "destroy the server: containers, volumes, secrets"
"$compose" rm --stop --force stalwart caddy snappymail
docker volume rm parewa_stalwart-etc parewa_stalwart-data parewa_caddy-data parewa_caddy-config parewa_snappymail-data
rm -rf secrets
parewa_install </dev/null
PASSWORD_ADMIN=$(cat secrets/admin_password)
[[ $PASSWORD_ADMIN != "$old_admin" ]] || fail "not a new server"
retry 300 certificate 993
mail refused bob@example.test
[[ -z $(admin_cli query Account --json --fields id --where name=bob) ]] || fail "the new server already has bob"

step "restore"
RESTORE_ACCESS_KEY_ID=$(echo "$keys" | python3 -c 'import json,sys; print(json.load(sys.stdin)["reader"][0])') \
	RESTORE_SECRET_ACCESS_KEY=$(echo "$keys" | python3 -c 'import json,sys; print(json.load(sys.stdin)["reader"][1])') \
	./parewa restore --key-file "$offline/backup_key" --yes </dev/null
PASSWORD_ADMIN=$old_admin
retry 120 healthy
retry 300 certificate 993
retry 300 certificate 465
cmp -s secrets/backup_key "$offline/backup_key" || fail "the old backup key was not put back"
[[ ! -e secrets/admin_password && ! -e secrets/restore_key && ! -e .cache/restore ]] || fail "restore left files behind"
[[ $("$compose" exec -T snappymail cat /var/lib/snappymail/_data_/ci-marker) == ci-webmail-only-data ]] || fail "webmail data is missing"
mail wait bob@example.test ci-admin-to-bob
mail wait bob@example.test ci-sent-after-opt-in "Sent Items"
mail wait admin@example.test ci-bob-to-admin
encryption=$(admin_cli get Encryption --json)
[[ $encryption == *'"atRestEnable":false'* ]] || fail "encryption at rest is on after restore"

step "the restored server still works"
retry 120 curl -sS -o /dev/null "$webmail/"
mail send admin@example.test bob@example.test ci-after-restore
mail wait bob@example.test ci-after-restore
mail webmail "$webmail" bob@example.test admin@example.test ci-webmail-after-restore ci-after-restore
mail wait admin@example.test ci-webmail-after-restore

step "PASSED"
