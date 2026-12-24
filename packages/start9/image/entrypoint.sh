#!/bin/sh
# Run the NoMoXcel server CLI with the data folder on the package volume.
# `nomoxcel-run serve` is the daemon; the StartOS actions use the same wrapper for
# bootstrap, reclaim, backup and restore (those need the server stopped: one process per folder).
set -eu
: "${NOMOXCEL_DATA:=/data/server}"
mkdir -p "$NOMOXCEL_DATA"
chmod 700 "$NOMOXCEL_DATA"
export NOMOXCEL_DATA
exec /usr/local/bin/nomoxcel "$@"
