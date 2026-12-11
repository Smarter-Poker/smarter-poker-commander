#!/usr/bin/env bash
# Copy files from Smarter-Poker/commander-shared main into vendor/commander-shared.
#
#   bash scripts/sync-vendor-from-upstream.sh src/lib/commander/staffSession.js [more paths...]
#   bash scripts/sync-vendor-from-upstream.sh --list      # show what differs
#
# Direction is ALWAYS upstream -> vendor. If your fix is in vendor only, open
# the upstream PR first, merge it, then run this. (CLAUDE.md law 3.5)
#
# Every synced file is RECORDED in vendor/commander-shared/UPSTREAM_SYNC.json
# with the upstream commit it came from (2026-12-10). The blocking ratchet
# (scripts/check-vendor-upstream-sync.mjs) compares each vendor file with that
# commit, so a later upstream merge is reported as "upstream ahead" instead of
# turning this repo red. Commit the record with the synced files.
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
UP="${UPSTREAM_DIR:-$HOME/Documents/commander-shared}"
if [ ! -d "$UP/src" ]; then
  UP="$(mktemp -d)"
  git clone -q --depth 1 "git@github.com:Smarter-Poker/commander-shared.git" "$UP"
else
  git -C "$UP" fetch -q origin main
fi
TMP="$(mktemp -d)"
git -C "$UP" --work-tree="$TMP" checkout origin/main -- src package.json
SYNCED_FROM="$(git -C "$UP" rev-parse origin/main)"
RECORD="$ROOT/vendor/commander-shared/UPSTREAM_SYNC.json"
if [ "${1:-}" = "--list" ]; then
  diff -rq "$ROOT/vendor/commander-shared/src" "$TMP/src" || true
  exit 0
fi
[ $# -gt 0 ] || { echo "usage: $0 <src/... path> [...] | --list" >&2; exit 2; }
for p in "$@"; do
  p="${p#vendor/commander-shared/}"
  [ -f "$TMP/$p" ] || { echo "not in upstream main: $p" >&2; exit 1; }
  mkdir -p "$(dirname "$ROOT/vendor/commander-shared/$p")"
  cp "$TMP/$p" "$ROOT/vendor/commander-shared/$p"
  # src/... paths are recorded src-relative, as the ratchet reads them.
  case "$p" in src/*) ;; *) echo "synced $p (not under src/, not recorded)"; continue ;; esac
  node -e '
    const fs = require("fs");
    const [record, rel, sha] = process.argv.slice(1);
    const doc = JSON.parse(fs.readFileSync(record, "utf8"));
    doc.files = doc.files || {};
    if (sha === doc.base) delete doc.files[rel]; else doc.files[rel] = sha;
    doc.files = Object.fromEntries(Object.entries(doc.files).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(record, JSON.stringify(doc, null, 2) + "\n");
  ' "$RECORD" "${p#src/}" "$SYNCED_FROM"
  echo "synced $p (upstream $SYNCED_FROM, recorded in UPSTREAM_SYNC.json)"
done
