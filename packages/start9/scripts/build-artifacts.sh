#!/usr/bin/env bash
# Build the web frontend and Rust server on the host (no Docker RUN steps).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WEB="$ROOT/apps/web/web"
SERVER="$ROOT/apps/web/server"
OUT="$ROOT/apps/web/.pack"

echo ">> npm run build (web)"
(cd "$WEB" && npm run build)

echo ">> cargo build --release (server)"
(cd "$SERVER" && cargo build --release)

mkdir -p "$OUT"
cp "$SERVER/target/release/nomoxcel-utxo-web" "$OUT/nomoxcel-utxo-web"
rm -rf "$OUT/dist"
cp -a "$WEB/dist" "$OUT/dist"
echo ">> wrote $OUT"
