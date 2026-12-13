# Roku TV Companion & Hisense Roku Direct-Browser Setup

Roku OS does not ship a general-purpose Chromium WebView for arbitrary web apps. Use this lightweight BrightScript companion channel to verify Commander connectivity and display pairing instructions, or pair an HDMI Fire TV Stick / Hisense Roku TV directly.

## 1. Side-Load The BrightScript Companion (Roku Developer Mode)

1. On the Roku TV remote press: **Home 3x, Up 2x, Right, Left, Right, Left, Right** to enable Developer Settings.
2. Note the Roku TV IP address and set a developer password.
3. Package the channel ZIP from this directory:

```bash
cd apps/smart-tv-kiosk/roku
zip -r commander-roku-companion.zip manifest source/Main.brs
```

4. Open `http://<ROKU_TV_IP>` in a desktop browser on the same room Wi-Fi, sign in with `rokudev` and your developer password, upload `commander-roku-companion.zip`, and click **Install**.

## 2. Hisense Roku TV Direct HDMI / Browser Checklist

- **Picture Size:** Press `*` on the Roku remote -> **Picture Settings** -> **Picture Size** -> **Direct** (eliminates HDMI overscan clipping).
- **Power & Sleep:** **Settings** -> **System** -> **Power** -> disable **Auto Power Savings** and **Fast TV Start** idle shutoff.
- **Direct URL:** Bookmark `https://commander.smarter.poker/tv` on a connected Fire TV / Android TV stick or TV browser, then pair in 10 seconds with the 6-character code from `/commander/displays`.
