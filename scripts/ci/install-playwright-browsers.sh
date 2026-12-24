#!/usr/bin/env bash
# Install the Playwright browsers with a time limit and a second download server.
#
# On 2026-12-22 the device shards were cancelled twice at 20 minutes without
# running one test: the runner's Ubuntu mirror served the 222 MB of system
# packages at about 50 KB/s. apt has no "too slow" limit, and a plain re-run
# asked the same mirror again. This gives the first server a fixed time, then
# moves apt to the main Ubuntu archive. apt keeps finished downloads, so the
# second attempt continues instead of starting over. If both fail, so does the job.
#
# Usage: install-playwright-browsers.sh chromium [webkit ...]
set -uo pipefail

FIRST_LIMIT="${PLAYWRIGHT_FIRST_LIMIT_SECONDS:-210}"
SECOND_LIMIT="${PLAYWRIGHT_SECOND_LIMIT_SECONDS:-420}"
[ "$#" -gt 0 ] || { echo "::error::name at least one browser"; exit 2; }

install() { timeout --kill-after=15 "$1" npx playwright install --with-deps "${@:2}"; }

if install "$FIRST_LIMIT" "$@"; then exit 0; fi
echo "::warning title=Browser install was slow::Not finished in ${FIRST_LIMIT}s. Switching to the main Ubuntu archive."

# npx was stopped, but the apt it started runs as root and keeps the lock.
sudo pkill -x apt-get 2>/dev/null || true
for _ in $(seq 1 20); do pgrep -x apt-get >/dev/null || break; sleep 1; done
sudo pkill -KILL -x apt-get 2>/dev/null || true
sudo dpkg --configure -a || true

for list in /etc/apt/apt-mirrors.txt /etc/apt/sources.list /etc/apt/sources.list.d/*.sources /etc/apt/sources.list.d/*.list; do
  if [ -f "$list" ]; then
    sudo sed -i 's#https\?://azure\.archive\.ubuntu\.com/ubuntu#http://archive.ubuntu.com/ubuntu#g' "$list"
  fi
done

if install "$SECOND_LIMIT" "$@"; then exit 0; fi
echo "::error title=Browser install failed::Neither Ubuntu server finished in time."
exit 1
