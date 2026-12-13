#!/usr/bin/env bash
# ==============================================================================
# Club Commander — One-Command Fire TV Stick LAN Provisioner (ADB)
#
# Configures supported Android/Fire OS sticks over local Wi-Fi/Ethernet:
#   1. Sets Fire OS sleep and screen-off preferences (sleep_timeout=0,
#      screen_off_timeout=2147460000, stay_on_while_plugged_in=7).
#   2. Disables the configured Fire OS screensaver activation paths.
#   3. Optionally sideloads and launches the native Smarter.Poker Commander TV
#      Kiosk APK (zero browser bar and active display wake lock). Fire OS may
#      require manually opening Commander TV after restarting.
#      or opens https://commander.smarter.poker/tv in Amazon Silk.
#
# Usage:
#   bash scripts/ops/provision-firetv.sh <FIRE_TV_IP> [--install-apk] [--url <URL>] [--dry-run]
#
# Prerequisites: Android/Fire OS (not Vega OS), same LAN as Mac, installed
# Android Platform Tools and the packaged published APK (no rebuild required).
# Authorize adb connect on the TV before running; adb devices must say device.
# On the Fire TV Stick (one-time):
#   Settings -> My Fire TV -> About -> click device name 7 times
#   Settings -> My Fire TV -> Developer Options -> ADB Debugging: ON
#   (and Apps from Unknown Sources: ON if using --install-apk)
# ==============================================================================
set -euo pipefail

FIRETV_IP=""
INSTALL_APK=0
DRY_RUN=0
TARGET_URL="https://commander.smarter.poker/tv"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
APK_PATH="${REPO_ROOT}/public/downloads/commander-tv-kiosk.apk"

usage() {
  cat <<'EOF'
Usage: bash scripts/ops/provision-firetv.sh <FIRE_TV_IP> [options]

Options:
  --install-apk         Install packaged APK & launch Commander TV (no rebuild)
  --apk <path>          Custom path to commander-tv-kiosk.apk
  --url <https://...>   URL to open in Silk when --install-apk is not set
  --dry-run             Print ADB commands without connecting
  -h, --help            Show this help message

Requires supported Android/Fire OS, authorized ADB and the published APK.
Fire OS may require opening Commander TV manually after a restart.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install-apk)
      INSTALL_APK=1
      shift
      ;;
    --apk)
      APK_PATH="${2:-}"
      INSTALL_APK=1
      shift 2
      ;;
    --url)
      TARGET_URL="${2:-}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -z "${FIRETV_IP}" ]]; then
        FIRETV_IP="$1"
      else
        echo "Unexpected argument: $1" >&2
        usage >&2
        exit 1
      fi
      shift
      ;;
  esac
done

if [[ -z "${FIRETV_IP}" ]]; then
  echo "Error: Fire TV IP address is required (e.g. 192.168.1.50)." >&2
  usage >&2
  exit 1
fi

if [[ ! "${FIRETV_IP}" =~ ^[0-9a-zA-Z.:-]+$ ]]; then
  echo "Error: Invalid Fire TV host/IP '${FIRETV_IP}'." >&2
  exit 1
fi

SERIAL="${FIRETV_IP}"
if [[ "${SERIAL}" != *:* ]]; then
  SERIAL="${FIRETV_IP}:5555"
fi

ADB_BIN="${ADB_BIN:-$(command -v adb || true)}"
if [[ -z "${ADB_BIN}" && -x "${HOME}/Library/Android/sdk/platform-tools/adb" ]]; then
  ADB_BIN="${HOME}/Library/Android/sdk/platform-tools/adb"
fi
if [[ "${DRY_RUN}" -eq 0 && -z "${ADB_BIN}" ]]; then
  echo "Error: adb not found on PATH or ~/Library/Android/sdk/platform-tools/adb." >&2
  echo "Install Android Platform Tools (brew install android-platform-tools) and re-run." >&2
  exit 1
fi
ADB_BIN="${ADB_BIN:-adb}"

run_cmd() {
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi
  "$@"
}

echo "==> Connecting to Fire TV Stick at ${SERIAL}"
run_cmd "${ADB_BIN}" connect "${SERIAL}"

echo "==> Disabling Fire OS sleep mode, screen-off timeout, and screensaver"
run_cmd "${ADB_BIN}" -s "${SERIAL}" shell settings put secure sleep_timeout 0
run_cmd "${ADB_BIN}" -s "${SERIAL}" shell settings put system screen_off_timeout 2147460000
run_cmd "${ADB_BIN}" -s "${SERIAL}" shell settings put global stay_on_while_plugged_in 7
run_cmd "${ADB_BIN}" -s "${SERIAL}" shell settings put secure screensaver_enabled 0
run_cmd "${ADB_BIN}" -s "${SERIAL}" shell settings put secure screensaver_activate_on_sleep 0
run_cmd "${ADB_BIN}" -s "${SERIAL}" shell settings put secure screensaver_activate_on_dock 0

if [[ "${INSTALL_APK}" -eq 1 ]]; then
  if [[ "${DRY_RUN}" -eq 0 && ! -f "${APK_PATH}" ]]; then
    echo "Error: APK not found at ${APK_PATH}. Download the published APK from https://commander.smarter.poker/downloads/commander-tv-kiosk.apk and pass --apk <path>." >&2
    exit 1
  fi
  echo "==> Installing Smarter.Poker Commander TV Kiosk APK (${APK_PATH})"
  run_cmd "${ADB_BIN}" -s "${SERIAL}" install -r "${APK_PATH}"
  echo "==> Launching Commander TV Kiosk (zero browser chrome; manual reopen after Fire OS restart may be required)"
  run_cmd "${ADB_BIN}" -s "${SERIAL}" shell am start -n poker.smarter.commandertv/.KioskActivity
else
  echo "==> Launching ${TARGET_URL} in Amazon Silk Browser"
  run_cmd "${ADB_BIN}" -s "${SERIAL}" shell am start -a android.intent.action.VIEW -d "${TARGET_URL}"
fi

echo "==> Provisioning complete for ${SERIAL}."
