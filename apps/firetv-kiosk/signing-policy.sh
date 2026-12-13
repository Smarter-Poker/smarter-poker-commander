#!/usr/bin/env bash
# Sourced by build-apk.sh. No key or credential value is emitted.
validate_signing_inputs() {
  if [[ "$DEVELOPER_BUILD" -eq 1 ]]; then
    local is_public
    # mv replaces the final pathname, including an existing outbound symlink.
    # samefile also catches aliases on case-insensitive filesystems.
    is_public="$(python3 - "$OUT_APK" "$REPO_ROOT/public" <<'PYTHON'
import sys
from pathlib import Path

target, public = map(Path, sys.argv[1:])
public = public.resolve()
destinations = (target.resolve(), target.parent.resolve() / target.name)
for destination in destinations:
    for path in (destination, *destination.parents):
        if path == public or (public.exists() and path.exists() and path.samefile(public)):
            print("yes")
            sys.exit()
print("no")
PYTHON
)" || return 1
    if [[ "$is_public" != "no" ]]; then
      echo "Developer APK output must be outside public/." >&2; return 1
    fi
  fi
  if [[ "$DEVELOPER_BUILD" -eq 0 || -n "${COMMANDER_APK_KEYSTORE:-}" ]]; then
    if [[ ! -f "${COMMANDER_APK_KEYSTORE:-}" || -z "${COMMANDER_APK_KEYSTORE_PASS:-}" || -z "${COMMANDER_APK_KEY_ALIAS:-}" ]]; then
      echo "Configured release keystore, password and alias are required before compilation." >&2; return 1
    fi
  fi
  if [[ "$DEVELOPER_BUILD" -eq 0 && ! -f "$REPO_ROOT/public/downloads/commander-tv-kiosk.apk" ]]; then
    echo "Existing public release APK is required to verify signing continuity." >&2; return 1
  fi
}
apk_signer_digest() {
  local result
  result="$("$APKSIGNER" verify --print-certs "$1")" || return 1
  printf '%s\n' "$result" | sed -n 's/^Signer #[0-9][0-9]* certificate SHA-256 digest: //p' | LC_ALL=C sort
}
verify_release_identity() {
  local previous candidate
  previous="$(apk_signer_digest "$REPO_ROOT/public/downloads/commander-tv-kiosk.apk")" || return 1
  candidate="$(apk_signer_digest "$1")" || return 1
  if [[ -z "$previous" || "$previous" != "$candidate" ]]; then
    echo "Release signer differs from the existing public APK; output was not replaced." >&2; return 1
  fi
}
