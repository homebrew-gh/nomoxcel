#!/usr/bin/env bash
# One-time setup: create a stable debug keystore so every debug build is signed
# with the same key. You can then install new builds as updates without uninstalling.
# Run from apps/android: ./create-debug-keystore.sh

set -e
KEYSTORE="app/debug.keystore"
if [[ -f "$KEYSTORE" ]]; then
  echo "Already exists: $KEYSTORE (delete it first to recreate)"
  exit 0
fi
keytool -genkey -v -keystore "$KEYSTORE" -storepass android -alias androiddebugkey -keypass android \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -dname "CN=Android Debug,O=Android,C=US"
echo "Created $KEYSTORE — debug builds will now install as updates."
