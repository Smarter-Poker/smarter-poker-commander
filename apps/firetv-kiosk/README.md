# Smarter.Poker Commander Fire TV Kiosk App (`poker.smarter.commandertv`)

Native zero-dependency Android / Amazon Fire OS kiosk app purpose-built for poker room wall TVs.

## Capabilities

- **Zero Browser Chrome:** True `SYSTEM_UI_FLAG_IMMERSIVE_STICKY` / `WindowInsetsController` fullscreen with no Amazon Silk address bar or status bar.
- **Active Display Wake Lock:** Combines `FLAG_KEEP_SCREEN_ON`, `android:keepScreenOn="true"`, and a `PowerManager.PARTIAL_WAKE_LOCK` to keep the display awake while Commander TV is running. This does not override power loss, TV power settings or Fire OS startup restrictions.
- **Power Recovery:** `BootReceiver` requests launch after `BOOT_COMPLETED`. Fire OS 8 can block background activity starts; on affected Fire Sticks, open Commander TV after restarting. Active fullscreen and automatic startup are separate capabilities. Reboot testing on AFTMA08C15 confirmed the platform restriction; do not promise automatic startup or use an unsupported overlay-permission workaround.
- **Zero-Typing Pairing:** Opens `https://commander.smarter.poker/tv` on first launch; persists paired room credentials and cookies across reboots.
- **Instant Audio & Low-RAM Mode:** Sets `mediaPlaybackRequiresUserGesture = false` and injects `window.__COMMANDER_NATIVE_TV_KIOSK__ = true` so tournament horns, PA callouts, and Fire TV low-RAM compositor optimizations work immediately.
- **Accidental Back-Tap Shield:** Single Back presses are ignored so wall TVs never drop to the Fire TV home screen (press Back 5 times rapidly for maintenance exit). Press Menu to toggle the TV Diagnostic HUD.

## Preload A Stick For A New Club

Use an Android-based **Fire OS** device. This APK does not run on **Vega OS**. Check the exact model in Amazon's [Fire TV OS/device matrix](https://developer.amazon.com/docs/fire-tv/fire-os-overview), not just the Fire TV product name.

1. Connect the stick to a TV, use its supplied power adapter, and connect it and the preparation Mac to the same Wi-Fi. Register it with the club's own or an authorized fleet Amazon account. Do not preload personal staff sessions or copy another TV's credentials.
2. On the stick, open **Settings > My Fire TV > About**. Select the device name seven times if Developer Options is hidden. Enable **Developer Options > ADB Debugging** and the installation permission offered by that Fire OS version. Read its IP under **About > Network**.
3. The Mac needs Android Platform Tools (`adb`) and this Commander checkout. The published APK is already at `public/downloads/commander-tv-kiosk.apk`; **no APK build, JDK or Android build tools are needed to install it**. Replace the example IP below with this stick's IP, then authorize the Mac on the TV's **Allow USB Debugging** prompt:

   ```bash
   adb connect 192.168.1.50:5555
   adb devices
   ```

   Continue only when the matching entry says `device`, not `unauthorized` or `offline`. If `adb` is not on PATH, the installed SDK copy is usually `~/Library/Android/sdk/platform-tools/adb`; the maintained provisioner also detects that location.
4. From the Commander repository folder, run:

   ```bash
   bash scripts/ops/provision-firetv.sh 192.168.1.50 --install-apk
   ```

   This uses the packaged APK, applies the maintained Fire OS sleep/screensaver configuration, installs it and opens Commander TV. Amazon documents the supported [ADB connection](https://developer.amazon.com/docs/fire-tv/connecting-adb-to-device) and [APK installation](https://developer.amazon.com/docs/fire-tv/installing-and-running-your-app) procedures. No third-party sideloading app is required. If the checkout lacks the APK, download the [published APK](https://commander.smarter.poker/downloads/commander-tv-kiosk.apk) to an owned external workspace and pass its path with `--apk`; do not rebuild merely to install.
5. Commander TV opens `/tv` and displays its own six-character pairing code. On a staff phone or laptop signed into the **correct club**, open **Displays > Pair TV Device**, enter that code, name the TV and choose its assigned screen. Select **Waitlist** for a dedicated waiting-list TV, or **Clock** and the event for a clock TV. The pairing panel otherwise starts with Auto-Rotate. Staff sign-in stays on the phone/laptop; the TV receives only its own room-scoped device credential.
6. Test closing/reopening Commander TV and verify the correct club, screen, QR code and full border. After a Fire OS restart, opening Commander TV manually may be required. Do not promise automatic launch after power loss.
7. At the new club, connect the stick through **Settings > Network**, choose the club Wi-Fi and open Commander TV. The installed app and saved pairing are independent of the Wi-Fi name. Keep app data intact; clearing data, resetting the stick, revoking the device or credential expiry can require pairing again.

You may pair at the preparation location if the club account already exists and an authorized staff member can claim the code there. Manual code pairing does not require the staff phone and TV to share Wi-Fi; automatic network discovery does. Alternatively ship the app installed but unpaired, then have club staff claim a fresh code on arrival. Pairing codes expire after 15 minutes; do not ship a printed temporary code as a permanent credential. Each stick must be paired separately.

Fullscreen, native TV sizing and Fire TV rendering defaults are automatic. Room identity, display assignment, tournament choice and any TV-specific rotation/overscan calibration remain the club's saved settings. Browser UI updates normally arrive from Commander without reinstalling the APK. Pairing is persistent storage, not a promise of permanent authorization.

## Download And Setup In Commander

Open [Displays](https://commander.smarter.poker/commander/displays), expand **Fire TV Stick Pro Setup, Kiosk APK & Never-Sleep Guide**, then use **Download APK**, **Copy APK URL** or the printable quick-start guide. The native receiver is [Commander TV Setup](https://commander.smarter.poker/tv). Use the current published APK at the official download URL; installing that artifact does not require rebuilding native source.

## Building A New Native Release

Only when native source changes require a new APK, use the maintained build with the authorized signing identity:

```bash
bash apps/firetv-kiosk/build-apk.sh
```

Installing the published APK does not require rebuilding it. Do not replace a deployed signing identity or uninstall an existing paired app as an installation shortcut.

Release builds require `COMMANDER_APK_KEYSTORE`, `COMMANDER_APK_KEYSTORE_PASS` and
`COMMANDER_APK_KEY_ALIAS` from the authorized signing store. The build refuses
missing configuration before compilation and compares the candidate signing
certificate with the existing public APK before atomic replacement. This
continuity check prevents another accidental rotation; it does not certify
that the current public certificate matches every previously installed cohort.
Resolve an existing signer mismatch separately without uninstalling paired TVs.

For explicitly disposable development signing, supply a non-public output:

```bash
bash apps/firetv-kiosk/build-apk.sh --developer /owned/external/work/development.apk
```

Development output cannot resolve into `public/`, including through symlinks.
The signing regressions run with `node --test tests/integrity/firetv-apk-signing.test.mjs`
and through the existing unit suite.
