# The vendor ratchet compares with the commit vendor was synced from (2026-12-10)

## What broke

`scripts/check-vendor-upstream-sync.mjs` compared every file under
`vendor/commander-shared/src/` with `Smarter-Poker/commander-shared` **main**.
So each upstream merge made the files it touched "differ", and every Commander
pull request and `main` went red at the same moment until someone ran the sync,
although nothing in this repository had changed. The script's own closing note
already said upstream merges "must not turn this repo's main red"; only the
RECONCILED branch honoured it.

## The fix

- `vendor/commander-shared/UPSTREAM_SYNC.json` records the upstream commit the
  vendor copy was synced from: `base` for the tree, and a commit per file in
  `files` for anything synced on its own later.
- `scripts/sync-vendor-from-upstream.sh` writes that record for every `src/`
  file it copies (the upstream `origin/main` commit it copied from).
- The ratchet's BLOCKING comparison is now vendor against the recorded commit,
  by git blob id (a blobless clone; no contents fetched). A vendor edit made in
  this repo, a vendor-only file, or a deleted file still fails exactly as before
  (law 3.5 unchanged). Upstream main being ahead is printed as
  `UPSTREAM AHEAD (not blocking)` with one `::notice` per file and the exact
  sync command.
- A recorded commit that upstream does not have, or a record with a non-git
  upstream, exits 2 ("could not tell"), never green.
- Initial `base`: `b2a5f5ae7c311b0f07ba293d5078215cb8205955` (upstream main at
  01:40 UTC 2026-12-11, #122), the upstream main the ratchet last passed
  against.

## Tests

`tests/unit/vendorUpstreamRatchet.test.js`: six new cases against a real
throwaway git repository (upstream ahead passes with a notice; vendor edit,
vendor-only and deleted files fail; a per-file pin is honoured and the same
content without it fails; a missing commit and a plain-directory upstream exit
2). Four of them fail on the previous script.
