#!/usr/bin/env bash
# The hosted Ubuntu image does not promise PostgreSQL 17 is preinstalled.
# Use the same signed PGDG source/key as Club Arena's maintained native tests.
# The public signing key is copied byte-for-byte from protected source
# eb0ee048a8b809950eb855660b9193d149f6e161 (.github/pgdg), and pinned below.
set -euo pipefail

pg_bin="${PG_BIN:-/usr/lib/postgresql/17/bin}"
if [ -x "$pg_bin/postgres" ] && "$pg_bin/postgres" --version | grep -Eq 'PostgreSQL\) 17\.'; then
  exit 0
fi
[ "$pg_bin" = /usr/lib/postgresql/17/bin ] || { echo 'Custom PG_BIN is missing PostgreSQL 17' >&2; exit 1; }
: "${GITHUB_WORKSPACE:?GITHUB_WORKSPACE must name the checkout}"
: "${RUNNER_TEMP:?RUNNER_TEMP is required}"
pg_key="$GITHUB_WORKSPACE/.github/pgdg/apt.postgresql.org.asc"
printf '%s  %s\n' '0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76' "$pg_key" | sha256sum --check --status

pg_sources="$(mktemp -d "$RUNNER_TEMP/commander-pgdg.XXXXXX")"
trap 'rm -rf "$pg_sources"' EXIT
chmod 755 "$pg_sources"
cp /etc/apt/sources.list.d/ubuntu.sources "$pg_sources/ubuntu.sources"
sudo install -m 0644 "$pg_key" /usr/share/keyrings/commander-pgdg.asc
pg_codename="$(. /etc/os-release && printf '%s' "$VERSION_CODENAME")"
printf 'Types: deb\nURIs: https://apt.postgresql.org/pub/repos/apt\nSuites: %s-pgdg\nComponents: main\nSigned-By: /usr/share/keyrings/commander-pgdg.asc\n' \
  "$pg_codename" > "$pg_sources/pgdg.sources"
pg_apt=(
  -o 'Dir::Etc::sourcelist=/dev/null' -o "Dir::Etc::sourceparts=$pg_sources"
  -o 'Acquire::Retries=3' -o 'Acquire::http::Timeout=30' -o 'Acquire::https::Timeout=30'
  -o 'APT::Update::Error-Mode=any' -o 'DPkg::Lock::Timeout=60'
)
# Private sourceparts excludes unrelated browser/vendor repositories. All
# package signatures remain mandatory; there is no insecure fallback.
sudo timeout --kill-after=15 180 apt-get "${pg_apt[@]}" update
sudo timeout --kill-after=15 120 env DEBIAN_FRONTEND=noninteractive \
  apt-get "${pg_apt[@]}" install -y --no-install-recommends postgresql-common
printf 'create_main_cluster = false\n' | sudo tee /etc/postgresql-common/createcluster.conf >/dev/null
sudo timeout --kill-after=15 240 env DEBIAN_FRONTEND=noninteractive \
  apt-get "${pg_apt[@]}" install -y --no-install-recommends postgresql-17
"$pg_bin/postgres" --version | grep -Eq 'PostgreSQL\) 17\.'
