# Start9 (StartOS 0.4+) package

Packs NoMoXcel's own server ([`server/`](../../server/)) and its web app ([`apps/web/web/`](../../apps/web/web/))
into a `.s9pk` for **StartOS 0.4.x**. Up to 0.2.4 the package held the relay
app, whose code is no longer here.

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

3. **Docker**. Only `make x86` and `make arm` also need **buildx**:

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
npm ci
make x86-import     # build the image and pack nomoxcel-utxo_x86_64.s9pk. No sudo, no buildx
make test-image     # run that image on made-up data (see below)
make verify         # inspects the .s9pk (does not rebuild)
npm test            # the package's own tests
```

`make x86-pack` packs an image that already exists. `make x86` builds through `docker buildx` instead,
from `image/Dockerfile`.

`scripts/test-image.sh` runs the image the way StartOS does: over the files of a real 0.2.4, with a change
saved at five kinds of address, the import, the price, a backup and a restore, then back to 0.2.4 and
forward again. The way back needs the old image, `start9/nomoxcel-utxo/main:0.2.4`, and is skipped
without it.

Install **start-cli 0.4+** (not the old `start-sdk` 0.3.x from `~/.cargo/bin`):

```bash
curl -fsSL -L -o ~/.local/bin/start-cli \
  https://github.com/Start9Labs/start-os/releases/download/v0.4.0-beta.9/start-cli_x86_64-linux
chmod +x ~/.local/bin/start-cli
export PATH="$HOME/.local/bin:$PATH"
start-cli init-key
```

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

## Layout

| Path | Purpose |
|------|---------|
| `startos/` | TypeScript package (manifest, main, actions, interfaces, backups) |
| `image/` | The image: `Dockerfile` (buildx), `Dockerfile.runtime` (`make x86-import`), and the wrapper around the server |
| `instructions.md` | Shown at install time in StartOS |
| `icon.svg` | Service icon |
| `assets/` | Required supplementary files |
| `s9pk.mk` | Shared Start9 build logic (from hello-world template) |

The data volume holds the server's folder (`/data/server`) and `startos.json` (the chosen link address).
Files beside them from 0.2 are left alone until **Remove Old Key**.
