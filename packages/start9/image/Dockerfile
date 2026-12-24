# Context is the NoMoXcel repo root (see startos/manifest dockerBuild.workdir).
FROM node:22-bookworm-slim AS web
WORKDIR /src/apps/web/web
COPY apps/web/web/package.json apps/web/web/package-lock.json ./
RUN npm ci
COPY apps/web/web/ ./
RUN npm run build

# The version server/rust-toolchain.toml pins.
FROM rust:1.93.1-bookworm AS server
WORKDIR /src/server
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/assets ./assets
COPY server/src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*
COPY --from=server /src/server/target/release/nomoxcel /usr/local/bin/nomoxcel
COPY packages/start9/image/entrypoint.sh /usr/local/bin/nomoxcel-run
RUN chmod 755 /usr/local/bin/nomoxcel /usr/local/bin/nomoxcel-run
COPY --from=web /src/apps/web/web/dist /srv/dist
RUN chmod -R a+rX /srv/dist
ENV NOMOXCEL_DATA=/data/server \
    NOMOXCEL_LISTEN=0.0.0.0:3000 \
    NOMOXCEL_WEB_ROOT=/srv/dist
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/nomoxcel-run"]
CMD ["serve"]
