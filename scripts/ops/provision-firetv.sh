#!/usr/bin/env bash
# ==============================================================================
# Club Commander — Batch & Single Fire TV Stick LAN Provisioner (ADB)
#
# Configures one or many supported Android/Fire OS sticks over local Wi-Fi/Ethernet:
#   1. Sets Fire OS sleep and screen-off preferences (sleep_timeout=0,
#      screen_off_timeout=2147460000, stay_on_while_plugged_in=7).
#   2. Disables the configured Fire OS screensaver activation paths.
#   3. Optionally sideloads and launches the native Smarter.Poker Commander TV
#      Kiosk APK (zero browser bar and active display wake lock). Fire OS may
#      require manually opening Commander TV after restarting.
#      or opens https://commander.smarter.poker/tv (optionally scoped with --venue).
#
# Usage:
#   bash scripts/ops/provision-firetv.sh <IP1> [IP2 ...] [--ips ip1,ip2] [--venue <ID>] [--install-apk] [--url <URL>] [--dry-run]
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

declare -a FIRETV_IPS=()
INSTALL_APK=0
DRY_RUN=0
VENUE_ID=""
TARGET_URL="https://commander.smarter.poker/tv"
CUSTOM_URL=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
APK_PATH="${REPO_ROOT}/public/downloads/commander-tv-kiosk.apk"

usage() {
  cat <<'EOF'
Usage: bash scripts/ops/provision-firetv.sh <FIRE_TV_IP> [FIRE_TV_IP_2 ...] [options]

Options:
  --ips <ip1,ip2,...>   Comma-separated list of Fire TV LAN IPs (batch mode)
  --venue <id>          Pre-scope /tv?v=<id> Room Link for cross-VLAN discovery
  --install-apk         Install packaged APK & launch Commander TV (no rebuild)
  --apk <path>          Custom path to commander-tv-kiosk.apk
  --url <https://...>   Custom URL to launch
  --dry-run             Print ADB commands without connecting
  -h, --help            Show this help message

Requires supported Android/Fire OS, authorized ADB and the published APK.
Fire OS may require opening Commander TV manually after a restart.
EOF
}

add_ips() {
  local raw="$1"
  local IFS=','
  local entry
  for entry in ${raw}; do
    entry="${entry#"${entry%%[![:space:]]*}"}"
    entry="${entry%"${entry##*[![:space:]]}"}"
    if [[ -n "${entry}" ]]; then
      FIRETV_IPS+=("${entry}")
    fi
  done
}

require_opt_arg() {
  if [[ "$2" -lt 2 ]]; then
    echo "Error: Option $1 requires a value." >&2
    usage >&2
    exit 1
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ips)
      require_opt_arg "$1" "$#"
      add_ips "$2"
      shift 2
      ;;
    --venue)
      require_opt_arg "$1" "$#"
      VENUE_ID="$2"
      shift 2
      ;;
    --install-apk)
      INSTALL_APK=1
      shift
      ;;
    --apk)
      require_opt_arg "$1" "$#"
      APK_PATH="$2"
      INSTALL_APK=1
      shift 2
      ;;
    --url)
      require_opt_arg "$1" "$#"
      TARGET_URL="$2"
      CUSTOM_URL=1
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
      add_ips "$1"
      shift
      ;;
  esac
done

if [[ "${#FIRETV_IPS[@]}" -eq 0 ]]; then
  echo "Error: At least one Fire TV IP address is required (e.g. 192.168.1.50)." >&2
  usage >&2
  exit 1
fi

if [[ -n "${VENUE_ID}" ]]; then
  if [[ ! "${VENUE_ID}" =~ ^[0-9]+$ ]]; then
    echo "Error: --venue must be a positive numeric venue ID." >&2
    exit 1
  fi
  if [[ "${CUSTOM_URL}" -eq 0 ]]; then
    TARGET_URL="https://commander.smarter.poker/tv?v=${VENUE_ID}"
  fi
fi

if [[ ! "${TARGET_URL}" =~ ^https://[^[:space:]\'\"]+$ ]]; then
  echo "Error: --url must be a valid https:// URL without spaces or quotes." >&2
  exit 1
fi

for ip in "${FIRETV_IPS[@]}"; do
  if [[ ! "${ip}" =~ ^[0-9a-zA-Z.:-]+$ ]]; then
    echo "Error: Invalid Fire TV host/IP '${ip}'." >&2
    exit 1
  fi
done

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

if [[ "${INSTALL_APK}" -eq 1 && "${DRY_RUN}" -eq 0 && ! -f "${APK_PATH}" ]]; then
  echo "Error: APK not found at ${APK_PATH}. Download the published APK from https://commander.smarter.poker/downloads/commander-tv-kiosk.apk and pass --apk <path>." >&2
  exit 1
fi

run_cmd() {
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi
  "$@"
}

provision_one() {
  local ip="$1"
  local serial="${ip}"
  if [[ "${serial}" != *:* ]]; then
    serial="${ip}:5555"
  fi

  echo "==> Connecting to Fire TV Stick at ${serial}"
  run_cmd "${ADB_BIN}" connect "${serial}" || return 1

  echo "==> Disabling Fire OS sleep mode, screen-off timeout, and screensaver"
  run_cmd "${ADB_BIN}" -s "${serial}" shell settings put secure sleep_timeout 0 || return 1
  run_cmd "${ADB_BIN}" -s "${serial}" shell settings put system screen_off_timeout 2147460000 || return 1
  run_cmd "${ADB_BIN}" -s "${serial}" shell settings put global stay_on_while_plugged_in 7 || return 1
  run_cmd "${ADB_BIN}" -s "${serial}" shell settings put secure screensaver_enabled 0 || return 1
  run_cmd "${ADB_BIN}" -s "${serial}" shell settings put secure screensaver_activate_on_sleep 0 || return 1
  run_cmd "${ADB_BIN}" -s "${serial}" shell settings put secure screensaver_activate_on_dock 0 || return 1

  if [[ "${INSTALL_APK}" -eq 1 ]]; then
    echo "==> Installing Smarter.Poker Commander TV Kiosk APK (${APK_PATH})"
    run_cmd "${ADB_BIN}" -s "${serial}" install -r "${APK_PATH}" || return 1
    echo "==> Launching Commander TV Kiosk (zero browser chrome; manual reopen after Fire OS restart may be required)"
    if [[ -n "${VENUE_ID}" || "${CUSTOM_URL}" -eq 1 ]]; then
      run_cmd "${ADB_BIN}" -s "${serial}" shell am start -n poker.smarter.commandertv/.KioskActivity --es commander_url "'${TARGET_URL}'" || return 1
    else
      run_cmd "${ADB_BIN}" -s "${serial}" shell am start -n poker.smarter.commandertv/.KioskActivity || return 1
    fi
  else
    echo "==> Launching ${TARGET_URL} in Amazon Silk Browser"
    run_cmd "${ADB_BIN}" -s "${serial}" shell am start -a android.intent.action.VIEW -d "'${TARGET_URL}'" || return 1
  fi

  echo "==> Provisioning complete for ${serial}."
  return 0
}

PASSED=0
FAILED=0
declare -a SUMMARY=()

for ip in "${FIRETV_IPS[@]}"; do
  if provision_one "${ip}"; then
    PASSED=$((PASSED + 1))
    SUMMARY+=("OK   ${ip}")
  else
    FAILED=$((FAILED + 1))
    SUMMARY+=("FAIL ${ip}")
  fi
done

if [[ "${#FIRETV_IPS[@]}" -gt 1 ]]; then
  echo ""
  echo "=== Batch Provisioning Summary (${PASSED} succeeded, ${FAILED} failed) ==="
  for line in "${SUMMARY[@]}"; do
    echo "  ${line}"
  done
fi

if [[ "${FAILED}" -gt 0 ]]; then
  exit 1
fi
