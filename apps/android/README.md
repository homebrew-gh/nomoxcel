# nomoxcel-utxo (Android)

Android app to manage Bitcoin UTXO metadata synced to your NIP-42 authenticated Nostr relay (NIP-44 encrypted). App flow: login (Amber signer or paste nsec) → relay setup → Summary and Purchases tabs with BTC price and Settings; relay sync (Nostr + NIP-44) is next step.

**This app is a frontend for Nostr kind-30078 events.** All data is read from and written to the user-defined relay(s). No app-specific backend; the relay is the single source of truth.

## Platform alignment and feature parity

**Reference these docs when implementing or changing features** so Android stays in sync with the Linux app:

| Doc | Purpose |
|-----|--------|
| [../docs/PLATFORM_SPLIT.md](../docs/PLATFORM_SPLIT.md) | Ownership, compatibility rules, single source of truth. **Check periodically for feature parity.** |
| [../docs/APPLICATION_DESIGN.md](../docs/APPLICATION_DESIGN.md) | Flows and UX: login/relay, purchases, groups, wallets, UTXOs, summary, by-year/by-wallet. |
| [../docs/DATA_MODEL.md](../docs/DATA_MODEL.md) | Event kind, d-tags, payload shapes, schema versions. |
| [../packages/spec/](../packages/spec/) | JSON schemas and `d-tags.md` — validate payloads here. |

Same replaceable events (kind 30078, NIP-44 encrypt-to-self) on both platforms; no platform-specific event shapes.

## Build and run

- Open the `apps/android` folder in [Android Studio](https://developer.android.com/studio) (Hedgehog or later), or use the command line with the Gradle wrapper.
- **First sync is slow** (often 2–5+ minutes): Android Studio is downloading the Android SDK, Kotlin, Compose, and many dependencies. Let it finish once; later syncs and builds are much faster. You can click **"Sync in background"** and keep working.
- Install the [Android SDK](https://developer.android.com/studio/releases) (API 26+); set `ANDROID_HOME` if needed.
- Create the Gradle wrapper if missing: `gradle wrapper` (from a system Gradle install).
- Build and install on device/emulator:
  ```bash
  ./gradlew installDebug
  ```
- **Build APK to install on a physical device** (no emulator): From `apps/android` run `./gradlew assembleDebug`. The APK is at `app/build/outputs/apk/debug/app-debug.apk`. Copy it to your phone (e.g. USB, cloud, or `adb install app/build/outputs/apk/debug/app-debug.apk` with the device connected) and open it to install. Enable "Install from unknown sources" (or "Install unknown apps") for the app you use to open the file.

### Install as update (no uninstall)

By default, debug builds use the system debug keystore, which can differ between machines or get recreated, so Android may treat a new build as a different app and require uninstalling first. To get **consistent signing** so each install is an update:

1. **One-time**: From `apps/android` run `./create-debug-keystore.sh` to create `app/debug.keystore` (ignored by git).
2. From then on, every `./gradlew assembleDebug` or `installDebug` is signed with that keystore, so you can install over the previous build without uninstalling.
- Run unit tests (JVM):
  ```bash
  ./gradlew test
  ```
- Run instrumented tests (device/emulator):
  ```bash
  ./gradlew connectedAndroidTest
  ```

## Testing on your laptop (no phone needed)

You can run the app in an **Android Emulator** on your laptop to test functionality and layout without a physical device.

### Option 1: Android Studio (recommended)

1. **Install [Android Studio](https://developer.android.com/studio)** (includes SDK and Emulator).
2. **Open the project**: File → Open → select the `apps/android` folder.
3. **Create a virtual device** (if you don’t have one):
   - **Tools → Device Manager** (or the device icon in the toolbar).
   - **Create Device** → pick a phone (e.g. Pixel 7) → **Next**.
   - Choose a system image (e.g. API 34 “UpsideDownCake”) → **Download** if needed → **Next** → **Finish**.
4. **Run the app**: Select your virtual device in the device dropdown next to the Run button, then click the green **Run** (or **Shift+F10**). Android Studio builds the app, starts the emulator if needed, and installs the app so you can use it like on a real phone.

You can resize the emulator window, rotate the device, and test different screen sizes by creating more AVDs (e.g. tablet).

### Option 2: Command line (SDK + emulator already installed)

1. Install Android Studio (or at least the [SDK command-line tools](https://developer.android.com/studio#command-tools)) and ensure `ANDROID_HOME` is set.
2. Create an AVD: `avdmanager create avd -n nomoxcel_test -k "system-images;android-34;google_apis;x86_64" -d pixel_7` (adjust API level and device as needed).
3. Start the emulator: `emulator -avd nomoxcel_test` (leave it running).
4. From `apps/android`: `./gradlew installDebug` (build and install). The app appears in the emulator’s app drawer; open it to test.

### Layout and UI

- The emulator shows the same UI as a phone (Compose screens, navigation, FAB, bottom sheet, etc.).
- Use the emulator’s **Extended controls** (three dots on the sidebar) for things like location, network, and clipboard if needed.
- For quick layout checks without running the full app, Android Studio’s **Compose Preview** can show individual composables: open a `@Composable` in a `.kt` file and use **Split** or **Design** view; add `@Preview` to a composable to see it in the preview pane.

### Troubleshooting: Emulator won’t start (Linux)

On Linux the emulator usually needs **KVM** (hardware acceleration). If the emulator hangs, crashes, or never shows a window, try:

1. **Check KVM**
   - Run: `kvm-ok` (from `cpu-checker` on Debian/Ubuntu: `sudo apt install cpu-checker`). It should say “KVM acceleration can be used”.
   - Or check: `ls -la /dev/kvm` — you need read/write access. If it exists but you get “Permission denied”, add your user to the `kvm` group:
     ```bash
     sudo usermod -aG kvm $USER
     ```
     Then **log out and back in** (or reboot) so the group change applies.

2. **Install KVM packages** (Debian/Ubuntu)
   ```bash
   sudo apt install qemu-kvm libvirt-daemon-system libvirt-clients bridge-utils
   ```
   Then add your user to `kvm` (and often `libvirt`) as above.

3. **Use an ARM system image if KVM isn’t available**
   - In Device Manager → Create Device → **Next** → on “System Image” tab choose an **ARM** image (e.g. “ARM 64 v8a”) instead of x86_64. Download if needed. ARM runs without KVM but is slower.

4. **Emulator “just spinning” after build**
   - **AVD still booting**: The first boot (or cold boot) of the virtual device can take 2–5 minutes. Wait for the home screen to appear, then run the app again.
   - **App stuck on “Connecting…” (Relay setup)**: If you don’t have a real relay, use a URL that fails quickly (e.g. `wss://invalid.example.com`) so you get an error and can tap **Cancel** to go back, or enter a valid wss:// relay. The connection now times out after 20 seconds so it won’t spin forever.

5. **See why it failed**
   - In Android Studio: **Help → Show Log in Explorer/Finder** and check the log file, or run the emulator from a terminal to see errors:
     ```bash
     $ANDROID_HOME/emulator/emulator -avd YOUR_AVD_NAME -no-snapshot-load
     ```
     Replace `YOUR_AVD_NAME` with the name from Device Manager (e.g. Pixel_7_API_34).

6. **Cold boot**
   - In Device Manager, use the dropdown on the AVD → **Wipe Data** or **Cold Boot Now** in case the AVD state is corrupted. If the emulator window stays on the boot animation for more than ~5 minutes, try **Cold Boot Now** or delete and recreate the AVD.

7. **Emulator times out / never finishes loading**
   - **Start the emulator first**, then run the app: In Device Manager click **Play (▶)** on the AVD and wait until the Android home screen appears (can take 2–5 min). Only then click the green **Run** in Android Studio so it doesn’t time out waiting.
   - **Use software graphics**: In Device Manager → dropdown on the AVD → **Edit** (pencil). Click **Show Advanced Settings**, find **Graphics** and set it to **Software - GLES 2.0**. Save and cold boot. Slower but more reliable when hardware acceleration misbehaves.
   - **Lighter AVD**: Create a new AVD with a smaller device (e.g. Pixel 4), API 34, and **x86_64** image (no Play Store). Less RAM and often boots faster.
   - **Increase ADB timeout**: In **File → Settings → Build, Execution, Deployment → Debugger** (or **Tools → Troubleshooting**) some versions allow adjusting timeouts; or leave the emulator running and only then run the app.
   - **Flatpak**: If Android Studio is from Flatpak, AVDs live under `~/.var/app/com.google.AndroidStudio/config/.android/avd/`. Starting the emulator from the IDE (Play button) is most reliable; if you use the terminal, set `ANDROID_AVD_HOME` to that path.

If it still won’t start, [Android’s official emulator troubleshooting](https://developer.android.com/studio/run/emulator-troubleshooting) and [Linux KVM setup](https://developer.android.com/studio/run/emulator-acceleration#accel-vm-linux) have more detail.

### OutOfMemoryError: Java heap space

- **Gradle (build/sync)**  
  `gradle.properties` already sets `org.gradle.jvmargs=-Xmx4g`. If you still get OOM:
  - If you have 16GB+ RAM, try `-Xmx6g` in that line.
  - Or reduce load: in `gradle.properties` add `org.gradle.workers.max=2`, then sync again.
  - Stop other heavy apps so Gradle has enough free RAM.

- **Android Studio (IDE)**  
  If the crash is in the IDE (e.g. during indexing or run):
  - **Help → Edit Custom VM Options** and increase heap, e.g. `-Xmx2048m` or `-Xmx4096m`. Restart Android Studio.

## Security

- **Relay URL: wss:// only.** The app rejects ws:// (see [RelayUrlValidator](app/src/main/kotlin/io/nomoxcel/utxo/data/RelayUrlValidator.kt)). ws:// would send private data unencrypted in transit; only wss:// is allowed, matching the Linux app.
- **All data NIP-44 encrypted.** All payloads (purchases, UTXOs, etc.) are encrypted to the user’s pubkey before being sent to the relay. When relay sync is implemented, use NIP-44 for every kind-30078 event.
- **NIP-42 AUTH:** Implemented for **nsec login**. When the relay sends an AUTH challenge, the app signs a kind-22242 auth event with the user’s key and sends it. Both **nsec** and **Amber** (via NIP-55 `sign_event`) support NIP-42 so private relays work.
- **Nostr key**: Prefer [Android Keystore](https://developer.android.com/training/articles/keystore) for the Nostr secret key when you implement auth. Do not store the nsec in SharedPreferences in plaintext.
- **Backup**: `android:allowBackup="false"` in the manifest to avoid backing up sensitive data to the cloud.
- **Cleartext**: `usesCleartextTraffic="false"`; use WSS only for the relay.
- See [../docs/SECURITY.md](../docs/SECURITY.md).

## Current behavior

- **Flow**: Login (Amber signer [NIP-55] or paste nsec) → Relay setup (wss:// only, with connect check) → Main app with **Summary** and **Purchases** tabs, BTC price in the top bar, Settings in the overflow menu.
- **Summary**: Metrics from APPLICATION_DESIGN.md (invested USD, total sats, fees, current value, P/L, return %) derived from purchases and UTXOs; BTC price from CoinGecko/Binance (same as Linux GUI).
- **Purchases**: List of purchases; FAB "+" opens a bottom sheet to add a purchase (exchange, date, amount sats, price USD, optional reference). Submit writes through `RelayRepository` and refreshes the UI (and summary) immediately.
- **RelayRepository**: Currently `StubRelayRepository` (in-memory). Data matches Linux payloads (`Purchase`, `PurchaseListPayload`); same d-tag and replaceable-event semantics when real sync is used.

## Relay sync (nsec and Amber)

- **nsec login:** `NostrRelayRepository` fetches kind 30078 from the relay, decrypts with NIP-44 in-app, and shows purchases/UTXOs/wallets/groups.
- **Amber login:** `AmberRelayRepository` fetches the same events from the relay but decrypts via NIP-55 `nip44_decrypt` (Amber holds the key; the app never sees it). NIP-42 AUTH uses NIP-55 `sign_event` so private relays work. Grant “remember my choice” in Amber for fewer prompts.
- Write operations (add/update/delete) to the relay are not yet implemented; fetch-only sync for both login types.
- Next: implement publish (encrypt/sign via nsec or Amber, send replaceable events) so adds/edits sync to the relay.
