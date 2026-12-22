#!/usr/bin/env bash
# Build an installable .deb package for NoMoXcel (Linux).
# Run from repo root or from apps/linux. Output: apps/linux/target/debian/*.deb
#
# Prerequisites (one-time):
#   cargo install cargo-deb
#   sudo apt install librsvg2-bin   # optional; icons use scripts/gen-icons.sh (Node + npm)
#
# Install the built package on this machine:
#   sudo dpkg -i apps/linux/target/debian/nomoxcel-utxo_*.deb
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LINUX_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$LINUX_DIR"

echo "==> Building release GUI binary (nomoxcel-utxo-gui)..."
cargo build --release --bin nomoxcel-utxo-gui --features gui

echo "==> Ensuring icons exist for .deb..."
if [[ ! -f assets/icon-256.png ]] || [[ ! -f assets/icon-48.png ]]; then
  if [[ -x scripts/gen-icons.sh ]]; then
    ./scripts/gen-icons.sh
  else
    chmod +x scripts/gen-icons.sh
    ./scripts/gen-icons.sh
  fi
else
  echo "    Icons present, skipping gen-icons.sh"
fi

if [[ ! -f assets/nomoxcel-utxo.desktop ]]; then
  echo "Error: assets/nomoxcel-utxo.desktop is missing." >&2
  exit 1
fi

echo "==> Creating .deb package..."
cargo deb --no-build

DEB="$(ls -1 target/debian/nomoxcel-utxo_*.deb 2>/dev/null | head -1)"
if [[ -z "$DEB" ]]; then
  echo "Error: .deb not found under target/debian/" >&2
  exit 1
fi

DEB_FULL="$LINUX_DIR/$DEB"
DEB_BASE="$(basename "$DEB")"
echo ""
echo "Done. Package: $DEB_FULL"
echo ""
echo "To install or update (run this exact line; use the real filename):"
echo "  sudo dpkg -i $DEB_FULL"
echo ""
echo "Or from apps/linux:"
echo "  sudo dpkg -i target/debian/$DEB_BASE"
echo ""
