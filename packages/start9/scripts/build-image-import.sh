#!/usr/bin/env bash
# Build a local runtime image from host-built artifacts.
# Avoids `docker buildx`, which start-cli uses for the manifest dockerBuild path.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
PACK="$ROOT/packages/start9/.pack"
IMAGE_TAG="${1:-start9/nomoxcel-utxo/main:local}"

echo ">> building web artifacts"
"$(dirname "$0")/build-artifacts.sh"

run_docker() {
  "$(dirname "$0")/docker.sh" "$@"
}

echo ">> docker build $IMAGE_TAG"
run_docker build --network=host -t "$IMAGE_TAG" "$PACK"
echo ">> built $IMAGE_TAG"
