#!/usr/bin/env bash
# THE PULL REQUEST SECRET GATE (2026-12-10).
#
#   bash scripts/ci/gitleaks-pr-scan.sh BASE_SHA HEAD_SHA
#
# Scans every commit a pull request adds (BASE..HEAD, so a value that is
# already on main is never re-reported, and a value added in one commit and
# deleted in the next is still caught: the branch was pushed to a PUBLIC
# repository the moment it existed) with gitleaks and the repository's
# .gitleaks.toml (the full default rule set plus this estate's triaged
# allowances). The same script, byte for byte, runs in World Hub, Club
# Commander and Club Arena.
#
# Before it scans, it proves it can fail: a throwaway repository with a
# freshly generated AWS-style key and a service_role-shaped Supabase JWT must
# be REFUSED, and one holding only the allowlisted public shapes (the
# project's anon JWT, a fixture-signed JWT, UUIDs, digests) must PASS. A
# secret gate that silently reports clean because its binary, its config or
# its allowlist broke is the failure this repository's laws exist to prevent.
# No value is ever printed: findings are redacted to rule, file, line, commit.
#
# Exit: 0 clean, 1 a secret was added (or the self-test failed),
#       3 COULD NOT TELL (no binary, checksum mismatch, range unreadable).
set -euo pipefail

GITLEAKS_VERSION="8.30.1"
# sha256 of gitleaks_8.30.1_linux_x64.tar.gz, from the release's
# gitleaks_8.30.1_checksums.txt.
GITLEAKS_SHA256="551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"

BASE="${1:-}"
HEAD="${2:-}"
if [ -z "$BASE" ] || [ -z "$HEAD" ]; then
  echo "usage: gitleaks-pr-scan.sh BASE_SHA HEAD_SHA" >&2
  exit 3
fi

ROOT="$(git rev-parse --show-toplevel)"
CONFIG="$ROOT/.gitleaks.toml"
if [ ! -f "$CONFIG" ]; then
  echo "[secret-gate] UNKNOWN: $CONFIG is missing" >&2
  exit 3
fi
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# --- 1. A pinned, checksum-verified binary ------------------------------------
GL="${GITLEAKS_BIN:-}"
if [ -n "$GL" ]; then
  if ! "$GL" version 2>/dev/null | grep -qx "$GITLEAKS_VERSION"; then
    echo "[secret-gate] UNKNOWN: GITLEAKS_BIN is not gitleaks $GITLEAKS_VERSION" >&2
    exit 3
  fi
else
  TARBALL="$WORK/gitleaks.tar.gz"
  URL="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
  if ! curl -fsSL --retry 3 --retry-delay 2 -o "$TARBALL" "$URL"; then
    echo "[secret-gate] UNKNOWN: could not download gitleaks $GITLEAKS_VERSION" >&2
    exit 3
  fi
  if ! echo "$GITLEAKS_SHA256  $TARBALL" | sha256sum -c --status; then
    echo "[secret-gate] UNKNOWN: gitleaks tarball checksum mismatch; refusing to run it" >&2
    exit 3
  fi
  tar -xzf "$TARBALL" -C "$WORK" gitleaks
  GL="$WORK/gitleaks"
fi

run_gitleaks() { # repo_dir log_opts report_path
  "$GL" git "$1" --log-opts="$2" --config "$CONFIG" --redact --no-banner \
    --log-level error --exit-code 1 --report-format json --report-path "$3"
}

b64url() { base64 -w0 | tr '+/' '-_' | tr -d '='; }
rand() { tr -dc "$1" </dev/urandom | head -c "$2" || true; }

# --- 2. Prove the gate can fail, and that the allowances hold -----------------
selftest_repo() { # dir, then file content on stdin
  mkdir -p "$1"
  git -C "$1" init -q
  cat >"$1/sample.ts"
  git -C "$1" add sample.ts
  git -C "$1" -c user.name=selftest -c user.email=selftest@example.invalid \
    -c commit.gpgsign=false commit -qm selftest
}

HDR="$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)"
ANON_PAYLOAD="$(printf '{"iss":"supabase","ref":"kuklfnapbkmacvwxktbh","role":"anon","iat":1700000000,"exp":2000000000}' | b64url)"
SERVICE_PAYLOAD="$(printf '{"iss":"supabase","ref":"kuklfnapbkmacvwxktbh","role":"service_role","iat":1700000000,"exp":2000000000}' | b64url)"
SIG="$(rand 'A-Za-z0-9_-' 43)"
AWS_ID="AKIA$(rand 'A-Z2-7' 16)"
AWS_SECRET="$(rand 'A-Za-z0-9/+' 40)"

selftest_repo "$WORK/must-fail" <<EOF
const awsAccessKeyId = '${AWS_ID}';
const awsSecretAccessKey = '${AWS_SECRET}';
const serviceRole = '${HDR}.${SERVICE_PAYLOAD}.${SIG}';
EOF
set +e
run_gitleaks "$WORK/must-fail" "HEAD" "$WORK/must-fail.json" >/dev/null 2>&1
code=$?
set -e
rules="$(grep -o '"RuleID": *"[^"]*"' "$WORK/must-fail.json" 2>/dev/null | sort -u | tr '\n' ' ' || true)"
if [ "$code" -ne 1 ] || ! grep -q 'aws-access-token' <<<"$rules" || ! grep -q '"jwt"' <<<"$rules"; then
  echo "[secret-gate] SELF-TEST FAILED: a generated AWS key and service_role JWT were not both refused (exit $code; rules: ${rules:-none})." >&2
  exit 1
fi

selftest_repo "$WORK/must-pass" <<EOF
const anonKey = '${HDR}.${ANON_PAYLOAD}.${SIG}';
const fixtureToken = '${HDR}.${SERVICE_PAYLOAD}.signature';
const rowId = '3f2b9c1e-8a4d-4e7f-9b2a-6c5d4e3f2a1b';
const idempotency_key = 'bet_chips_1442_9f8e7d6c';
const manifest = { "scripts/qualify.sql": "$(rand 'a-f0-9' 64)" };
EOF
set +e
run_gitleaks "$WORK/must-pass" "HEAD" "$WORK/must-pass.json" >/dev/null 2>&1
code=$?
set -e
if [ "$code" -ne 0 ]; then
  rules="$(grep -o '"RuleID": *"[^"]*"' "$WORK/must-pass.json" 2>/dev/null | sort -u | tr '\n' ' ' || true)"
  echo "[secret-gate] SELF-TEST FAILED: allowlisted public shapes were refused (exit $code; rules: ${rules:-none}). .gitleaks.toml is broken." >&2
  exit 1
fi
echo "[secret-gate] self-test passed: gitleaks $GITLEAKS_VERSION refuses a generated key and accepts the allowlisted public shapes."

# --- 3. Scan exactly what the pull request adds -------------------------------
cd "$ROOT"
have_range() { git cat-file -e "$BASE^{commit}" 2>/dev/null && git cat-file -e "$HEAD^{commit}" 2>/dev/null && git merge-base "$BASE" "$HEAD" >/dev/null 2>&1; }
if ! have_range && [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  for depth in 100 500 2000; do
    git fetch -q --no-tags --depth="$depth" origin "$BASE" "$HEAD" 2>/dev/null || true
    have_range && break
  done
  have_range || git fetch -q --no-tags --unshallow origin 2>/dev/null || true
fi
if ! have_range; then
  echo "[secret-gate] UNKNOWN: commits $BASE..$HEAD are not readable in this checkout." >&2
  exit 3
fi

count="$(git rev-list --count "$BASE..$HEAD")"
set +e
run_gitleaks "$ROOT" "$BASE..$HEAD" "$WORK/report.json"
code=$?
set -e
if [ "$code" -eq 0 ]; then
  echo "[secret-gate] $count commit(s) in ${BASE:0:10}..${HEAD:0:10}: no secret added."
  exit 0
fi
if [ "$code" -ne 1 ]; then
  echo "[secret-gate] UNKNOWN: gitleaks exited $code scanning ${BASE:0:10}..${HEAD:0:10}." >&2
  exit 3
fi
echo "[secret-gate] REFUSED: a secret was added in ${BASE:0:10}..${HEAD:0:10}. Values are redacted on purpose." >&2
node -e '
  const f = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  for (const x of f) console.error(`  ${x.File}:${x.StartLine}  ${x.RuleID}  (commit ${String(x.Commit).slice(0, 10)})`);
' "$WORK/report.json" || true
cat >&2 <<'EOF'

This repository is PUBLIC. A pushed branch is published, and a value stays in
git history after it is deleted. Keep the value in its secret store (GitHub
Actions secret, Vercel environment, the host .env) and reference it by name.
If a real value was pushed, rotate it: removing it does not un-publish it.
If the finding is a public value or a fixture, make the fixture obviously
synthetic, or add a narrowly scoped, explained allowance to .gitleaks.toml.
EOF
exit 1
