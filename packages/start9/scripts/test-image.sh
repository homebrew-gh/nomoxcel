#!/usr/bin/env bash
# Run the package's image the way StartOS does, on made-up data: over the old version's files, first
# account, a change saved at every address, the import, the price, a backup, a restore, and the way
# back to the old version. Usage: test-image.sh [image] [old image]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
ZIP="$ROOT/server/tests/golden/export.zip"
IMAGE="${1:-start9/nomoxcel-utxo/main:local}"
OLD_IMAGE="${2:-start9/nomoxcel-utxo/main:0.2.4}"
NAME="nomoxcel-image-test-$$"
VOL="$NAME"
NET="$NAME"
TMP="$(mktemp -d)"
PASSWORD="a made-up test password"
PORT=18199
docker() { "$HERE/docker.sh" "$@"; }
trap 'docker rm -f "$NAME" "$NAME-mempool" "$NAME-relay" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT

ok() { echo "ok    $1"; }
fail() { echo "FAIL  $1" >&2; docker logs --tail 20 "$NAME" >&2 2>/dev/null || true; exit 1; }
is() { [[ "$2" == "$3" ]] && ok "$1" || fail "$1: got '$2', want '$3'"; }

# The addresses a box has at once: .local, a LAN IP with a port, StartTunnel or a domain, Tor.
MAIN="https://box.local:49443"
OTHERS=("https://192.168.1.50:49443" "https://10.59.0.2:49443" "https://coins.example.com" "http://abcdefexample.onion")
ALSO="$(IFS=,; echo "${OTHERS[*]}")"
# As startos/main.ts sets them, with Mempool installed.
ENV=(-e NOMOXCEL_PUBLIC_URL="$MAIN" -e NOMOXCEL_ALSO_URLS="$ALSO" -e NOMOXCEL_TIMEZONE=UTC)
ENV+=(-e NOMOXCEL_MEMPOOL_URL=http://mempool.startos:8080 -e NOMOXCEL_OUTBOUND_ALLOW=mempool.startos)

run() { docker run --rm -i -v "$VOL:/data" "${ENV[@]}" "$IMAGE" "$@"; }
shell() { docker run --rm -v "$VOL:/data" "${ENV[@]}" --entrypoint /bin/sh "$IMAGE" -c "$1"; }
# up <health path> <docker run args…>
up() {
  local health="$1"; shift
  docker run -d --name "$NAME" --network "$NET" -v "$VOL:/data" -p "127.0.0.1:$PORT:3000" "$@" >/dev/null
  for _ in $(seq 60); do curl -fsS "http://127.0.0.1:$PORT$health" >/dev/null 2>&1 && return; sleep 0.5; done
  fail "the server started"
}
start() { up /api/v1/health "${ENV[@]}" "$IMAGE" serve; }
stop() { docker stop -t 20 "$NAME" >/dev/null; docker rm "$NAME" >/dev/null; }
# The cookies are for https; they are passed on by hand, as curl won't over http.
cookies() { sed -n 's/^[Ss]et-[Cc]ookie: \([^;]*\).*/\1/p' "$TMP/head" | paste -sd';' | sed 's/^/Cookie: /' > "$TMP/cookies"; }
# call <address> <method> <path> [curl args…]: as a browser on that address; sets $code and $body.
call() {
  local at="$1" method="$2" path="$3"; shift 3
  curl -sS -X "$method" -H "Origin: $at" -H "@$TMP/cookies" -w '\n%{http_code}' "$@" "http://127.0.0.1:$PORT/api/v1$path" > "$TMP/out"
  code="$(tail -1 "$TMP/out")"; body="$(sed '$d' "$TMP/out")"
}
JSON=(-H 'Content-Type: application/json')
login() {
  local status
  status="$(curl -sS -o /dev/null -D "$TMP/head" -w '%{http_code}' -H "Origin: $1" "${JSON[@]}" \
    -d "{\"username\":\"owner\",\"password\":\"$PASSWORD\",\"remember_device\":false}" "http://127.0.0.1:$PORT/api/v1/auth/login")"
  cookies
  is "sign in at $1" "$status" 200
}
# old <method> <path> [json]: the old version's API, with its cookie; prints the answer.
old() { curl -sS -D "$TMP/head" -X "$1" -H "@$TMP/cookies" "${JSON[@]}" ${3:+-d "$3"} "http://127.0.0.1:$PORT/api$2"; }
start_old() { up /api/health -e NMX_INTERNAL_RELAY_URL=ws://nostr-rs-relay.startos:8080 "$OLD_IMAGE"; }
record() { old GET /nostr/app-data | jq -r '.[] | select(.d_tag == "io.nomoxcel.utxo.wallets") | .plaintext'; }

docker volume create "$VOL" >/dev/null
docker network create "$NET" >/dev/null
# A pretend Mempool, at a private address as on StartOS.
docker run -d --name "$NAME-mempool" --network "$NET" --network-alias mempool.startos python:3.12-alpine sh -c \
  'mkdir -p /w/api/v1 && echo "{\"USD\": 12345}" > /w/api/v1/prices && cd /w && python3 -m http.server 8080' >/dev/null

HAVE_OLD=0; docker image inspect "$OLD_IMAGE" >/dev/null 2>&1 && HAVE_OLD=1
if [[ $HAVE_OLD == 1 ]]; then
  docker run -d --name "$NAME-relay" --network "$NET" --network-alias nostr-rs-relay.startos \
    -v "$HERE/test-relay.mjs:/relay.mjs:ro" -v "$ROOT/apps/web/web/node_modules/ws:/ws:ro" node:20-bookworm-slim node /relay.mjs >/dev/null
  NSEC="$(cd "$ROOT/apps/web/web" && node --input-type=module -e 'import { generateSecretKey, nip19 } from "nostr-tools"; process.stdout.write(nip19.nsecEncode(generateSecretKey()))')"
  WALLETS='{"wallets":[{"id":"w1","name":"Made up"}]}'
  : > "$TMP/cookies"
  start_old
  is "the old version is set up" "$(old POST /auth/setup "{\"nsec\":\"$NSEC\",\"passphrase\":\"$PASSWORD\",\"relay_url\":\"ws://nostr-rs-relay.startos:8080\"}" | jq -r .unlocked)" true
  cookies
  old POST /nostr/app-data "$(jq -nc --arg p "$WALLETS" '{d_tag: "io.nomoxcel.utxo.wallets", plaintext: $p}')" >/dev/null
  is "and keeps a record on its relay" "$(record)" "$WALLETS"
  stop
else
  echo "SKIP  the way back to the old version: no image $OLD_IMAGE"
  shell 'echo "{\"old\":true}" > /data/state.json; echo old > /data/cookie.key'
fi
old_files() { shell 'cd /data && find . -maxdepth 1 -type f | sort | xargs sha256sum'; }
OLD_FILES="$(old_files)"
[[ "$OLD_FILES" == *state.json* && "$OLD_FILES" == *cookie.key* ]] && ok "the old version's files are there" || fail "old files: $OLD_FILES"

key="$(unzip -p "$ZIP" manifest.json | jq -r .pubkey)"
echo "$PASSWORD" | run bootstrap --username owner --npub "$key" --password-stdin --household home --title Home >/dev/null
ok "create the first account"
start
is "the web app is served" "$(curl -s "http://127.0.0.1:$PORT/app" | grep -c '<div id="root"')" 1
is "and it is the one for this server" "$(docker exec "$NAME" sh -c 'grep -l "Check the zip" /srv/dist/assets/*.js | wc -l')" 1

n=0
for at in "$MAIN" "${OTHERS[@]}"; do
  login "$at"; n=$((n + 1))
  call "$at" POST /households/home/funds "${JSON[@]}" -d "{\"name\":\"fund $n\",\"visibility\":\"household\"}"
  is "save a change at $at" "$code" 201
done
call "https://evil.example" POST /households/home/funds "${JSON[@]}" -d '{"name":"no","visibility":"household"}'
is "another website can't save" "$code" 403

IMPORT=(-H 'Content-Type: application/zip' --data-binary "@$ZIP")
result() { echo "$code $(jq -r '"\(.status) \(.totals.status)"' <<< "$body")"; }
login "$MAIN"
call "$MAIN" POST "/households/home/import/export-zip?dry_run=true" "${IMPORT[@]}"
is "the dry run's totals agree" "$(result)" "200 ok agree"
call "$MAIN" POST "/households/home/import/export-zip" "${IMPORT[@]}"
is "the import's totals agree" "$(result)" "200 ok agree"
call "$MAIN" POST "/households/home/import/export-zip" "${IMPORT[@]}"
is "importing again adds nothing" "$code $(jq '[.rows[]] | add // 0' <<< "$body")" "200 0"
coins() { call "$MAIN" GET "/households/home/utxos?limit=200"; jq -c '[.utxos[] | select(.status == "held") | .amount_sats] | [length, add]' <<< "$body"; }
before="$(coins)"; is "every coin came in" "$before" "[21,67834404]"
for _ in $(seq 90); do call "$MAIN" GET /btc/price; [[ "$code" == 200 ]] && break; sleep 1; done
is "the bitcoin price comes from Mempool" "$(jq -r '"\(.usd) \(.source)"' <<< "$body")" "12345.00 your mempool"
call "$MAIN" GET "/households/home/changes?limit=1"; cursor="$(jq -r .next_cursor <<< "$body")"
stop

# The same commands as startos/backups.ts.
shell 'set -e; p=$(/usr/local/bin/nomoxcel-run backup); mv -f "$p" /data/server/backups/startos-backup.db'
ok "back up"
start; login "$MAIN"
call "$MAIN" POST /households/home/funds "${JSON[@]}" -d '{"name":"after the backup","visibility":"household"}'
is "a change after the backup" "$code" 201
stop
run restore --from /data/server/backups/startos-backup.db >/dev/null
start; login "$MAIN"
is "the restore has every coin" "$(coins)" "$before"
call "$MAIN" GET "/households/home/funds?limit=200"
is "and nothing from after it" "$(jq -c '[.funds[].name] | [index("after the backup"), index("fund 1") != null]' <<< "$body")" "[null,true]"
call "$MAIN" GET "/households/home/changes?limit=1&cursor=$cursor"
is "devices are told to reload" "$code" 410
stop
is "the old version's files were left alone" "$(old_files)" "$OLD_FILES"
is "the data folder is private" "$(shell 'stat -c %a /data/server')" 700
link="$(run reclaim owner | grep -o 'https://[^ ]*' | head -1)"
[[ "$link" == "$MAIN"/* ]] && ok "an account reset gives a link at the chosen address" || fail "reset link: $link"
start
call "$MAIN" GET /me/profile
is "and signs the account out" "$code" 401
stop
run check >/dev/null && ok "the server's own check passes"

if [[ $HAVE_OLD == 1 ]]; then
  : > "$TMP/cookies"
  start_old
  is "back on the old version, it unlocks" "$(old POST /auth/unlock "{\"passphrase\":\"$PASSWORD\"}" | jq -r .unlocked)" true
  cookies
  is "and reads its record from the relay" "$(record)" "$WALLETS"
  stop
  start; login "$MAIN"
  is "forward again, every coin is there" "$(coins)" "$before"
  stop
fi
echo "all ok"
