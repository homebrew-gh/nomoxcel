# Linux build and package (Pop!_OS / Ubuntu)

How to build release binaries and make them available for download (e.g. from GitHub).

## Prerequisites

- Rust toolchain: `rustup` (see [rustup.rs](https://rustup.rs)).
- For the GUI: same as CLI; no extra system deps on Pop!_OS (eframe uses system GL/libxcb).

## Build from source

From the repo root or `apps/linux`:

```bash
cd apps/linux
```

**CLI only (default):**

```bash
cargo build --release
# Binary: target/release/nomoxcel-utxo
```

**GUI (with purchases list + add):**

```bash
cargo build --release --bin nomoxcel-utxo-gui --features gui
# Binary: target/release/nomoxcel-utxo-gui
```

**Both:**

```bash
cargo build --release
cargo build --release --bin nomoxcel-utxo-gui --features gui
```

Run the GUI:

```bash
./target/release/nomoxcel-utxo-gui
```

## Pop!_OS / Intel

Pop!_OS (Ubuntu-based) on x86_64 is supported. The above commands produce native binaries; no extra steps needed.

## Checksums (for releases)

After building:

```bash
cd apps/linux
sha256sum target/release/nomoxcel-utxo target/release/nomoxcel-utxo-gui
```

Publish these with the release so users can verify downloads.

## GitHub release (downloadable Linux binary)

1. **Tag and push** (see [RELEASE.md](RELEASE.md)):
   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

2. **Create a release on GitHub**: Repo → Releases → “Draft a new release” → choose tag `v0.1.0`.

3. **Upload artifacts**:
   - Build the binaries as above.
   - In the release draft, attach:
     - `nomoxcel-utxo` (CLI)
     - `nomoxcel-utxo-gui` (GUI)
   - Or zip them, e.g.:
     ```bash
     cd apps/linux/target/release
     zip nomoxcel-utxo-linux-x86_64.zip nomoxcel-utxo nomoxcel-utxo-gui
     ```
   - Attach `nomoxcel-utxo-linux-x86_64.zip` and the `sha256sum` output.

4. **User download**: From the release page, download the zip (or single binary), extract, and run:
   ```bash
   chmod +x nomoxcel-utxo-gui
   ./nomoxcel-utxo-gui
   ```

## .deb package (add to applications on Pop!_OS)

A `.deb` package lets you install the app so it appears in your applications menu (Pop!_OS/Ubuntu) and can be launched like any other app.

### One-command build (recommended)

From the repo root or from `apps/linux`:

```bash
./apps/linux/scripts/build-package.sh
```

This builds the release GUI, generates icons if needed, and creates the `.deb`. Output is under `apps/linux/target/debian/`, e.g. `nomoxcel-utxo_0.1.0-1_amd64.deb`. The script prints the exact `dpkg -i` command to install.

**Prerequisites (one-time):** `cargo install cargo-deb` and `sudo apt install librsvg2-bin` (for icons).

### Build the .deb (manual steps)

1. **Install cargo-deb** (once):
   ```bash
   cargo install cargo-deb
   ```

2. **Generate the application icon** (same as Android; required for the .deb):
   ```bash
   cd apps/linux
   chmod +x scripts/gen-icons.sh   # if you get "Permission denied"
   ./scripts/gen-icons.sh          # requires Node.js + npm (installs jimp on first run)
   ```

3. **Build the GUI binary and create the package** (must be run from `apps/linux`):
   ```bash
   cargo build --release --bin nomoxcel-utxo-gui --features gui
   cargo deb --no-build
   ```
   Output is under `apps/linux/target/debian/`, e.g. `nomoxcel-utxo_0.1.0-1_amd64.deb` (version from `Cargo.toml`, `-1` is the Debian revision).

4. **Install on your system.** From **inside** `apps/linux`:
   ```bash
   sudo dpkg -i target/debian/nomoxcel-utxo_0.1.0-1_amd64.deb
   ```
   From the **repo root** (`nomoxcel-utxo/`):
   ```bash
   sudo dpkg -i apps/linux/target/debian/nomoxcel-utxo_0.1.0-1_amd64.deb
   ```
   After that, **NoMoXcel** appears in your applications menu (search for “NoMoXcel” on Pop!_OS).

### If the app doesn’t launch from the menu

Run the app from a terminal to see any errors:
```bash
/usr/bin/nomoxcel-utxo-gui
```
If it works in the terminal but not when clicked, the problem is likely the launch environment; if it crashes, the terminal (or the one that opens when you click) will show the panic or error message.

### Same icon as the Android app

The icon matches the Android app (orange square with Bitcoin symbol and spreadsheet). The build steps above include generating icons via `scripts/gen-icons.sh` (requires Node.js + npm; master raster is `assets/icon-source.png`). The icon is packaged into the .deb so the app shows it in the application menu.

### Updating the package (future releases)

1. **Bump the version** in `apps/linux/Cargo.toml`: change the `version` field (e.g. `"0.1.0"` → `"0.2.0"`).
2. **Rebuild the .deb** (same as “Build the .deb” above):
   ```bash
   cd apps/linux
   cargo build --release --bin nomoxcel-utxo-gui --features gui
   cargo deb --no-build
   ```
   The output file will be named with the new version, e.g. `nomoxcel-utxo_0.2.0-1_amd64.deb`.
3. **Install or upgrade** on your machine (path from repo root; if you’re in `apps/linux`, use `target/debian/...`):
   ```bash
   sudo dpkg -i apps/linux/target/debian/nomoxcel-utxo_0.2.0-1_amd64.deb
   ```
   `dpkg -i` upgrades in place if the app was already installed.

For GitHub releases, attach the new `.deb` to the release; users run the same `sudo dpkg -i …` with the new file to update.

### Downloadable Linux package

For releases, build the .deb as above (optionally with the icon), then attach the file from `apps/linux/target/debian/` (e.g. `nomoxcel-utxo_0.1.0-1_amd64.deb`) to the GitHub release. Users on Pop!_OS/Ubuntu download it and install with:

```bash
sudo dpkg -i nomoxcel-utxo_0.1.0-1_amd64.deb
```
