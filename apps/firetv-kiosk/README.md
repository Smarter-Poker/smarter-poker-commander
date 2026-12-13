# Smarter.Poker Commander Fire TV Kiosk App (`poker.smarter.commandertv`)

Native zero-dependency Android / Amazon Fire OS kiosk app purpose-built for poker room wall TVs.

## Capabilities

- **Zero Browser Chrome:** True `SYSTEM_UI_FLAG_IMMERSIVE_STICKY` / `WindowInsetsController` fullscreen with no Amazon Silk address bar or status bar.
- **Hardware Never-Sleep:** Combines `FLAG_KEEP_SCREEN_ON`, `android:keepScreenOn="true"`, and a `PowerManager.PARTIAL_WAKE_LOCK` so Fire TV Sticks stay live 24/7.
- **Auto-Launch On Power Recovery:** `BootReceiver` listens to `BOOT_COMPLETED` and relaunches the paired wall display immediately after power outages.
- **Zero-Typing Pairing:** Opens `https://commander.smarter.poker/tv` on first launch; persists paired room credentials and cookies across reboots.
- **Instant Audio & Low-RAM Mode:** Sets `mediaPlaybackRequiresUserGesture = false` and injects `window.__COMMANDER_NATIVE_TV_KIOSK__ = true` so tournament horns, PA callouts, and Fire TV low-RAM compositor optimizations work immediately.
- **Accidental Back-Tap Shield:** Single Back presses are ignored so wall TVs never drop to the Fire TV home screen (press Back 5 times rapidly for maintenance exit). Press Menu to toggle the TV Diagnostic HUD.

## Build & Sideload

```bash
# Build signed APK locally using installed Android SDK + JDK 11+
bash apps/firetv-kiosk/build-apk.sh

# Provision Fire TV Stick over LAN (disables Fire OS sleep + installs & launches APK)
bash scripts/ops/provision-firetv.sh <FIRE_TV_IP> --install-apk
```
