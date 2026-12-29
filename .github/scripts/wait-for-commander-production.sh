#!/usr/bin/env bash
# The existing push-only settling period precedes each live probe. Never
# skip the probe itself, even if production is unhealthy or cannot be identified.
set -uo pipefail
want=$(git rev-parse HEAD)
fetched=''
checked=''
for i in $(seq 1 60); do
  got=$(curl -s --max-time 15 --fail https://commander.smarter.poker/api/health |
    jq -ers 'select(length == 1) | .[0] |
      select(.service == "smarter-poker-commander" and .environment == "production" and .status == "ok") |
      .version | select(type == "string" and test("^[0-9a-f]{8}$"))') || got=''
  if [[ "$got" =~ ^[0-9a-f]{8}$ && "$want" == "$GITHUB_SHA" && "$got" != "$checked" ]]; then
    # Health reports eight characters. Reject unknown or ambiguous prefixes.
    live=$(git rev-parse --disambiguate="$got")
    if [[ -z "$live" && "$fetched" != "$got" ]]; then
      fetched=$got
      timeout 15 git fetch --quiet --no-tags --depth=25 origin main 2>/dev/null || true
      live=$(git rev-parse --disambiguate="$got")
    fi
    if [[ "$live" =~ ^[0-9a-f]{40}$ && "$(git cat-file -t "$live")" == commit ]]; then
      if git merge-base --is-ancestor "$want" "$live"; then
        echo "Production serves $live containing $want"
        exit 0
      fi
      # Use the real ignored-build decision over the entire live-to-push
      # backlog. A test-only tip cannot mask an unpublished application change.
      if git merge-base --is-ancestor "$live" "$want" &&
         VERCEL_ENV=production VERCEL_GIT_PREVIOUS_SHA="$live" node "$(dirname "${BASH_SOURCE[0]}")/../../scripts/vercel-should-build.mjs"; then
        echo "Production serves healthy ancestor $live with equivalent runtime inputs for $want"
        exit 0
      fi
      checked=$got
    fi
  fi
  sleep 10
done
echo "::warning::Production parity unconfirmed for $want after the bounded wait. Probing what is live."
