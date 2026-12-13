#!/usr/bin/env bash
# ==============================================================================
# Club Commander — Wired Ethernet Raspberry Pi / Linux Mini-PC Chromium Kiosk
#
# Hardens a Raspberry Pi (Raspberry Pi OS / Debian) or Intel NUC / mini-PC
# running Linux over wired Ethernet so it acts as a 24/7 zero-chrome poker room
# wall display:
#   1. Disables X11 screen blanking, DPMS sleep, and desktop screensaver.
#   2. Hides idle mouse cursor via unclutter (when available).
#   3. Installs a bounded systemd service launching Chromium in true --kiosk
#      fullscreen with autoplay unlocked, crash-bubble disabled, and automatic
#      process recovery on crash (Restart=always, RestartSec=5).
#   4. Points directly at https://commander.smarter.poker/tv (or /tv?v=<ID>).
#
# Usage:
#   sudo bash scripts/ops/provision-rpi-kiosk.sh [--venue <ID>] [--url <URL>] [--user <USER>] [--dry-run] [--uninstall]
# ==============================================================================
set -euo pipefail

VENUE_ID=""
TARGET_URL="https://commander.smarter.poker/tv"
CUSTOM_URL=0
KIOSK_USER="${SUDO_USER:-pi}"
SERVICE_NAME="commander-tv-kiosk"
DRY_RUN=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: sudo bash scripts/ops/provision-rpi-kiosk.sh [options]

Options:
  --venue <id>          Pre-scope /tv?v=<id> Room Link for instant discovery
  --url <https://...>   Custom https:// URL to launch in Chromium kiosk
  --user <username>     Linux desktop user owning the X11 session (default: pi)
  --dry-run             Print planned systemd unit & commands without writing
  --uninstall           Stop, disable, and remove the commander-tv-kiosk service
  -h, --help            Show this help message
EOF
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
    --venue)
      require_opt_arg "$1" "$#"
      VENUE_ID="$2"
      shift 2
      ;;
    --url)
      require_opt_arg "$1" "$#"
      TARGET_URL="$2"
      CUSTOM_URL=1
      shift 2
      ;;
    --user)
      require_opt_arg "$1" "$#"
      KIOSK_USER="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ ! "${KIOSK_USER}" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  echo "Error: Invalid Linux username '${KIOSK_USER}'." >&2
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

UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
LAUNCH_SCRIPT="/usr/local/bin/${SERVICE_NAME}-launch.sh"

run_cmd() {
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi
  "$@"
}

if [[ "${UNINSTALL}" -eq 1 ]]; then
  echo "==> Uninstalling ${SERVICE_NAME}..."
  run_cmd systemctl stop "${SERVICE_NAME}" || true
  run_cmd systemctl disable "${SERVICE_NAME}" || true
  run_cmd rm -f "${UNIT_PATH}" "${LAUNCH_SCRIPT}"
  run_cmd systemctl daemon-reload || true
  echo "==> ${SERVICE_NAME} removed cleanly."
  exit 0
fi

if [[ "${DRY_RUN}" -eq 0 && "$(id -u)" -ne 0 ]]; then
  echo "Error: Run with sudo (or pass --dry-run to preview without root)." >&2
  exit 1
fi

CHROMIUM_BIN="${CHROMIUM_BIN:-$(command -v chromium-browser || command -v chromium || command -v google-chrome || echo /usr/bin/chromium-browser)}"

LAUNCH_CONTENT=$(cat <<EOF
#!/usr/bin/env bash
set -euo pipefail
export DISPLAY="\${DISPLAY:-:0}"
if command -v xset >/dev/null 2>&1; then
  xset s off || true
  xset -dpms || true
  xset s noblank || true
fi
if command -v unclutter >/dev/null 2>&1; then
  unclutter -idle 0.5 -root >/dev/null 2>&1 &
fi
exec "${CHROMIUM_BIN}" \\
  --kiosk \\
  --noerrdialogs \\
  --disable-infobars \\
  --disable-session-crashed-bubble \\
  --disable-features=TranslateUI \\
  --autoplay-policy=no-user-gesture-required \\
  --check-for-update-interval=31536000 \\
  --overscroll-history-navigation=0 \\
  --no-first-run \\
  '${TARGET_URL}'
EOF
)

UNIT_CONTENT=$(cat <<EOF
[Unit]
Description=Smarter.Poker Club Commander Wall TV Chromium Kiosk
After=network-online.target graphical.target
Wants=network-online.target

[Service]
Type=simple
User=${KIOSK_USER}
Environment=DISPLAY=:0
Environment=XAUTHORITY=/home/${KIOSK_USER}/.Xauthority
ExecStart=${LAUNCH_SCRIPT}
Restart=always
RestartSec=5
StartLimitIntervalSec=120
StartLimitBurst=10

[Install]
WantedBy=graphical.target
EOF
)

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "==> [dry-run] Would write ${LAUNCH_SCRIPT}:"
  printf '%s\n' "${LAUNCH_CONTENT}"
  echo "==> [dry-run] Would write ${UNIT_PATH}:"
  printf '%s\n' "${UNIT_CONTENT}"
  run_cmd systemctl daemon-reload
  run_cmd systemctl enable --now "${SERVICE_NAME}"
  echo "==> Dry-run complete for ${TARGET_URL} (user: ${KIOSK_USER})."
  exit 0
fi

printf '%s\n' "${LAUNCH_CONTENT}" > "${LAUNCH_SCRIPT}"
chmod 0755 "${LAUNCH_SCRIPT}"
printf '%s\n' "${UNIT_CONTENT}" > "${UNIT_PATH}"
chmod 0644 "${UNIT_PATH}"

run_cmd systemctl daemon-reload
run_cmd systemctl enable --now "${SERVICE_NAME}"
echo "==> Club Commander Linux/Raspberry Pi Kiosk installed and started for ${TARGET_URL}."
