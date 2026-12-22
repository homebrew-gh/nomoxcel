# syntax=docker/dockerfile:1.7

# ----- Stage 1: build the Vite/React frontend -----
FROM node:20-bookworm-slim AS web-build
WORKDIR /src
COPY web/package.json web/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install --no-audit --no-fund; fi
COPY web/ ./
RUN npm run build


# ----- Stage 2: build the Rust backend -----
FROM rust:1.83-bookworm AS server-build
WORKDIR /src
# Cache the dependency layer separately so iterating on source doesn't redownload
# the world. The dummy main.rs warms the registry/index + all deps.
COPY server/Cargo.toml server/Cargo.lock* ./
RUN mkdir -p src \
 && echo 'fn main() {}' > src/main.rs \
 && cargo build --release \
 && rm -rf src
COPY server/ ./
RUN touch src/main.rs && cargo build --release


# ----- Stage 3: minimal runtime -----
FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /data /srv

ENV NMX_DATA_DIR=/data \
    NMX_STATIC_DIR=/srv/dist \
    NMX_PORT=3000 \
    NMX_BIND=0.0.0.0 \
    NMX_LOG=info \
    NMX_INSECURE_RELAY_TLS=1

COPY --from=web-build /src/dist /srv/dist
COPY --from=server-build /src/target/release/nomoxcel-utxo-web /usr/local/bin/nomoxcel-utxo-web

VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

# Run as root so StartOS volume mounts at /data are always writable.
ENTRYPOINT ["/usr/local/bin/nomoxcel-utxo-web"]
