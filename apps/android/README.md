# NoMoXcel for Android

The phone app for your NoMoXcel server. It shows the same purchases, coins, sales and figures as the web app,
and keeps a sealed copy to read away from your server.

- **Signing in:** scan the QR code StartOS shows for one of NoMoXcel's addresses, or type the address, then
  a username and password, Amber or a signer link (`bunker://`). The phone must trust your Start9's
  certificate; the app gives the steps if it doesn't.
- **Offline:** everything can be read. Adding or editing a purchase, coin or wallet waits and is sent later.
  If the same thing was changed elsewhere, the app shows both versions and asks. Assigning purchases and
  recording or undoing a sale need the server.
- **Web app only:** finding transaction ids, catching up after moves, splitting a coin, recording moves.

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
- Run unit tests (JVM). They start a real server, so run `cargo build --locked` in `server/` first:
  ```bash
  ./gradlew test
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

See [../../docs/ANDROID_SECURITY_ANALYSIS.md](../../docs/ANDROID_SECURITY_ANALYSIS.md).
