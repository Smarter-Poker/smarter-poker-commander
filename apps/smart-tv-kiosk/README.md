# Smarter.Poker Commander Smart TV Kiosk Wrappers

Zero-dependency kiosk shells and side-load guides for deploying Club Commander wall TVs (`https://commander.smarter.poker/tv`) across every major commercial Smart TV platform:

- **Amazon Fire TV / Android TV / Google TV:** First-party native kiosk APK (`/downloads/commander-tv-kiosk.apk`) + 1-command LAN never-sleep provisioner (`bash scripts/ops/provision-firetv.sh <FIRE_TV_IP> --install-apk`).
- **Samsung Tizen Smart TV (`apps/smart-tv-kiosk/tizen/`):** WGT web kiosk wrapper using `webapis.appcommon.setScreenSaver(SCREEN_SAVER_OFF)` keep-awake and automatic 10-second offline retry before launching `/tv`.
- **LG webOS Smart TV (`apps/smart-tv-kiosk/webos/`):** IPK web kiosk wrapper using webOS Luna `luna://com.webos.service.tvpower/power/setScreenSaver` keep-awake and automatic 10-second offline retry before launching `/tv`.
- **Roku / Hisense Roku TV (`apps/smart-tv-kiosk/roku/`):** BrightScript pairing and health companion channel + Direct picture-mode / no-sleep configuration guide.

## Build & Side-Load Commands

### Samsung Tizen (Tizen Studio CLI)

```bash
cd apps/smart-tv-kiosk/tizen
tizen package -t wgt -s <YOUR_CERT_PROFILE> -- .
tizen install -n "Smarter.Poker Commander TV.wgt" -t <SAMSUNG_TV_TARGET>
```

### LG webOS (webOS TV CLI)

```bash
cd apps/smart-tv-kiosk/webos
ares-package .
ares-install --device <LG_TV_NAME> poker.smarter.commander.tv_1.0.0_all.ipk
ares-launch --device <LG_TV_NAME> poker.smarter.commander.tv
```

### Roku Developer Mode

```bash
cd apps/smart-tv-kiosk/roku
zip -r commander-roku-companion.zip manifest source/Main.brs
# Upload commander-roku-companion.zip at http://<ROKU_TV_IP> using rokudev credentials
```

### Amazon Fire TV / Android TV (ADB)

```bash
bash scripts/ops/provision-firetv.sh <FIRE_TV_IP> --install-apk
```
