# Start9 (StartOS 0.4+) package

Bundles [`apps/web/`](../../apps/web/) into a `.s9pk` for **StartOS 0.4.x**.

StartOS **0.4.0 deprecated** the old YAML manifest + `start-sdk` 0.3.x format
(`manifest.yaml.deprecated`). This directory now uses the TypeScript SDK
([packaging guide](https://docs.start9.com/packaging/0.4.0.x/)).

## Prereqs

1. **start-cli** (StartOS 0.4 dev tools):

   ```bash
   curl -fsSL https://github.com/Start9Labs/start-cli/releases/latest/download/start-cli_x86_64-linux -o ~/.local/bin/start-cli
   chmod +x ~/.local/bin/start-cli
   start-cli init-key
   ```

2. **Node.js 20+** and npm

3. **Docker** with **BuildKit/buildx** (for `make x86`), or use the import fallback below:

   ```bash
   sudo apt install docker-buildx-plugin
   docker buildx version   # should print a version, not "unknown command"
   ```

4. **squashfs-tools** + **squashfs-tools-ng** (`mksquashfs` and `tar2sqfs` — required by `start-cli s9pk pack`):

   ```bash
   sudo apt install squashfs-tools squashfs-tools-ng
   ```

## Build

```bash
sudo apt install mmdebstrap debian-archive-keyring squashfs-tools squashfs-tools-ng
npm ci
make x86-import              # build image + pack → nomoxcel-utxo_x86_64.s9pk
# or, if the Docker image already exists:
make x86-pack
make verify                  # inspects existing .s9pk (does not rebuild)
```

If `make x86` fails with `unknown shorthand flag: 'f' in -f`, install
`docker-buildx-plugin` (see Prereqs) or stick with `make x86-import` /
`make x86-pack`, which use a pre-built local image instead of `docker buildx`.

Install **start-cli 0.4+** (not the old `start-sdk` 0.3.x from `~/.cargo/bin`):

```bash
curl -fsSL -L -o ~/.local/bin/start-cli \
  https://github.com/Start9Labs/start-os/releases/download/v0.4.0-beta.9/start-cli_x86_64-linux
chmod +x ~/.local/bin/start-cli
export PATH="$HOME/.local/bin:$PATH"
start-cli init-key
```

If `docker build` works on your machine, you can use `make x86` instead of `make x86-import`.

For **aarch64** Start9 hardware: `make arm` → `nomoxcel-utxo_aarch64.s9pk`

## Sideload

StartOS → **Sideload** → upload the `.s9pk` matching your server CPU
(`x86_64` or `aarch64`).

Or from the build machine:

```yaml
# ~/.startos/config.yaml
host: http://your-start9.local
```

```bash
make x86 install
```

## Docker build fails on your PC?

Use the import + pack path (same rootfs workaround as before):

```bash
sudo apt install mmdebstrap debian-archive-keyring squashfs-tools squashfs-tools-ng
make x86-import
```

See `scripts/` and `manifest.yaml.deprecated` for the legacy 0.3 YAML workflow.

## Layout

| Path | Purpose |
|------|---------|
| `startos/` | TypeScript package (manifest, main, interfaces, backups) |
| `instructions.md` | Shown at install time in StartOS |
| `icon.svg` | Service icon |
| `assets/` | Required supplementary files |
| `s9pk.mk` | Shared Start9 build logic (from hello-world template) |

The web app image is built from [`apps/web/Dockerfile`](../../apps/web/Dockerfile)
via `dockerBuild` in `startos/manifest/index.ts`.
