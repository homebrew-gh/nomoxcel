#!/usr/bin/env bash
# Generate PNG icons from assets/icon-source.png for .deb packaging, web, and Android.
# Requires: Node.js + npm (run `npm install` once in scripts/ if node_modules is missing).
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASSETS_DIR="$(cd "$SCRIPT_DIR/../assets" && pwd)"
SOURCE="$ASSETS_DIR/icon-source.png"

if [[ ! -f "$SOURCE" ]]; then
  echo "Missing $SOURCE" >&2
  echo "Add a square master icon (1024×1024 recommended), then re-run." >&2
  exit 1
fi

if [[ ! -d "$SCRIPT_DIR/node_modules/jimp" ]]; then
  echo "Installing icon generator dependencies..."
  (cd "$SCRIPT_DIR" && npm install --silent)
fi

node "$SCRIPT_DIR/gen-icons.mjs"
