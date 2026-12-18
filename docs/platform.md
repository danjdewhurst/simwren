# Package a Studio game

Use a Linux build host with Node 24 or 26, npm and GNU tar. Run `npm ci` in the checkout. Save a Studio project or level as JSON. The following commands use the Two switches example and fresh output directories. Substitute your JSON file for the example as needed.

<!-- guide: checkout -->
```sh
node --input-type=module -e 'import { puzzle } from "./examples/studio/two-switch.ts"; console.log(JSON.stringify(puzzle))' > two-switch.json
npm run package:studio -- two-switch.json desktop linux
```

Both builds start with the [standalone export](../examples/studio/PLAY.md). They include reachable scenes, the models those scenes use and licence notices. Clear model redistribution rights separately. Assume that players can inspect the game data and rules.

## Linux desktop

Install by extraction into an empty directory. The target needs Node 24+ and Google Chrome or Chromium with WebGL 2. No checkout, npm install or Internet access is needed there.

<!-- guide: manual -->
```sh
mkdir installed
tar -xzf desktop/linux.tar.gz -C installed
node installed/game/launcher.mjs
```

Set `CHROME_PATH` to an alternative Chromium executable. The launcher starts the local authoritative host on port 3185 and opens an app window with a temporary browser profile. Close the window to stop both. Use `PORT` to choose another free port. This small package relies on the host's browser and Node updates. It has no system installer or bundled engine.

## Android

Use JDK 21, Android SDK Platform 35 and Build Tools 35.0.0 on the build host. The APK targets API 35 and requires API 28+, an up-to-date Android System WebView with import maps, structuredClone and WebGL 2. It uses the fixed test identity `org.simwren.player`. Install one game at a time. Use a dedicated test device without a previous installation.

<!-- guide: manual -->
```sh
export ANDROID_BUILD_TOOLS="$ANDROID_HOME/build-tools/35.0.0"
export ANDROID_JAR="$ANDROID_HOME/platforms/android-35/android.jar"
npm run package:studio -- two-switch.json mobile android
```

Sign outside the checkout. Supply a private test keystore path in `TEST_KEYSTORE`. If necessary, create one with the first command. Let the tools prompt for passwords. Keep keys, passwords and signed builds outside the source tree.

<!-- guide: privileged -->
```sh
keytool -genkeypair -keystore "$TEST_KEYSTORE" -alias player -keyalg RSA -validity 30
"$ANDROID_BUILD_TOOLS/apksigner" sign --ks "$TEST_KEYSTORE" --ks-key-alias player --out "$HOME/player.apk" mobile/android-unsigned.apk
"$ANDROID_BUILD_TOOLS/apksigner" verify --verbose "$HOME/player.apk"
adb install "$HOME/player.apk"
```

Open **Simwren Player**. Offline play uses the bundled level and the same Studio rules with a local solo seat. The phone needs no server for solo play. To solve Two switches solo, move right to the first switch and down to the second. Pause stops offline ticks. Background the app and resume to check that no movement persists.

For multiplayer, start the desktop app and use an authorised USB debug connection to that trusted machine. Run `adb reverse tcp:3185 tcp:3185` there. USB requires desktop port 3185 because the host validates the port. Use only a trusted test device with this mapping active. The WebView trusts the local service on that port. Select **Pause → Join USB game** on the phone. This replaces the offline game with the host's full client and level. The WebSocket uses the standard local room protocol. Cleartext traffic is limited to loopback. The desktop owns both seats and the score. No Internet matchmaking or public host is required.

Hold Right on the phone and the right arrow on desktop together until both players reach the switches. Check for **Level complete!** on both. Pause stops local commands while the shared world continues. Check the controls in both orientations, including near cutouts. Disconnect USB, restore the reverse mapping and choose **Rejoin** after disconnect. This requests an available public seat. The usual export reset rules apply. Android Back returns to a fresh offline game. Remove the mapping with `adb reverse --remove tcp:3185` after play.

## Evidence and limits

Run `CHROME_PATH=/path/to/chrome node test/platform-browser.ts desktop/linux.tar.gz mobile/android-unsigned.apk` with unzip installed. The test serves extracted APK assets through Playwright, uses the actual desktop port and checks offline ticks across a delayed draw, solves the puzzle with keyboard and emulated touch, and checks that a network status change preserves a healthy socket and that rejoin works after socket closure.

One Linux x64 test used Node 26.15.1, Chrome under Xvfb and software WebGL. Times measure launch or navigation to the first player score, including browser automation overhead. Archive sizes can vary.

| Target | Package bytes | First score | Evidence |
| --- | ---: | ---: | --- |
| Linux | 590,322 | 2.85 s | Extracted game, launched window, moved, paused, resumed and closed |
| Android | 533,293 unsigned, 543,677 test signed | Unknown on device | APK compiled, aligned, signed and verified |
| APK web assets in Chrome | Same unsigned archive | 1.00 s | 390 × 844 touch emulation, offline start, pause, resume, paired win and rejoin |

No physical phone was available. Android installation, native lifecycle, device performance, WebView rendering, cutouts and USB recovery remain open under [#149](https://github.com/danjdewhurst/simwren/issues/149). iOS, macOS, Windows and store distribution are outside these builds.
