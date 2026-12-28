# Member Import wave 2: carry-over, safety, undo and review tools (2026-12-28)

Route: `/commander/member-import`, `POST /api/commander/members/import`, new
`/api/commander/members/import-history` and `/api/commander/members/import-settings`.
Follows `2026-12-28-member-import-all-venues-forensic-hardening.md` (PR #931).

## What was built

- Excel `.xlsx` (sheet picker), contact `.vcf`, group-chat RSVP lists and photos of
  paper sign-in sheets (local OCR, text reviewed in the paste box before import).
- Saved column mappings per club, applied automatically to files with the same header row.
- Step 3 review: tier matching, likely existing members (skip a row), OFAC / sister-club
  BOLO screening that must be acknowledged, and fix-in-place for failed rows.
- New fields: legacy card code (becomes the active card code), member type, preferred
  language, visits, hours, last visit, lifetime comps, cage payment hold, waiver date and
  version, household primary, referred by. Practice (training) imports tagged with
  `test_batch` and retired through the existing owner Test Batch Review.
- Owner safety settings: owner-only approval for imported opening balances and an
  owner alert above a dollar threshold.
- Recent imports with a 72-hour undo (second PIN, keeps any member already used).
- Step 5 launchpad: print the new members' cards in batches of 50, link accounts and send
  digital card invites through the existing invite route, refresh the offline card cache.
- Resume: a stopped import continues with the same per-chunk Idempotency-Key, so the
  batch whose answer was lost is replayed, never imported twice. Batches are 500 rows.
- Members export and Member Import now share one column list (`memberImportClient.js`).
- Real PostgreSQL proof `scripts/ci/test-member-import-database.sh` in the CI `postgres` job.

## Defects fixed: why each broke, how it was hardened

| ID | Defect | Why and how it broke | Fix and guard |
|----|--------|----------------------|---------------|
| W2-01 | The error report kept 6 columns, so a corrected file lost tier, status, balances, ID and notes on re-import | The report was written from the mapped `raw` object with a hand-picked column list instead of the original file rows | `buildErrorReportCsv` writes the original header plus every original column of each failed row and the reason. Law test W2-01 |
| W2-02 | A Members export did not re-import cleanly | Export columns and import mapping were two hand-maintained lists in two files | One `COMMANDER_EXPORT_COLUMNS` list; a `Club Commander Export` preset; law test asserts every column round-trips and that the preset equals the list |
| W2-03 | Household and referral links were lost | The importer had no fields for them | New fields resolved by member number, phone or email; links to rows in later chunks are completed after the last chunk (`link_relationships`). Law test W2-03 |
| W2-04 | No owner control over imported balances | Dual custody accepted any second manager, with no owner-level setting or alert | `member_import.safety` settings (owner-only approval, alert threshold) enforced in the import route; owner alert via `commander_notifications`. Law test W2-04 |
| W2-05 | The replay record stored the whole answer, including names, emails, phones, ID numbers and card codes, in `commander_system_log` | The idempotency record copied `responseData` wholesale, and errors carried `raw` rows | `sanitizeImportResponseForLog` stores counts, row numbers and ids only. Law test W2-05 |
| W2-06 | Unknown tier words (for example "Founders Club") silently became Standard on insert | `startingMembershipTier` maps anything unknown to the no-plan tier, which is right for time plans with no expiry but hid typos and custom plan names | Aliases (Annual, Month, No Plan...) map; unknown words are errors listed in the preview where the manager picks a tier. Law test W2-06 |
| W2-07 | (Caught before shipping) the wave-1 plan suggested `previous_qr_codes` for old cards | `previous_qr_codes` lists retired cards; `memberQrLookup` answers them with "Card Replaced" | Legacy codes become the active `qr_code`, unique per club; the importer never writes `previous_qr_codes`. Law test W2-07 |
| W2-08 | Play history started at zero | No fields; a naive update would also have lowered counters the room had grown | New fields; `mergeHistoryForUpdate` only raises. Law test W2-08 |
| W2-09 | Cage payment holds could not be carried over | No fields | Imports holds; an update can place but never release a hold. Law test W2-09 |
| W2-10 | Imports skipped the OFAC and sister-club BOLO screens the cage uses | Screening was only wired to payouts and incidents | Preview flags; commit answers 409 until acknowledged. Law test W2-10 |
| W2-11 | A generated member number taken by another desk between the roster read and the insert made the row count as "Skipped" and never import | The row fallback treated every 23505 as a duplicate, including numbers the importer generated itself | Retry with a fresh number (or card code) up to three times; only a file-supplied value counts as a duplicate. Regression test fails on the old code |
| W2-12 | No way to undo a mistaken import | Not built | Undo checks every member_id table (law test fails if a new one is not covered), keeps banned, self-excluded, linked and edited members, deletes with an optimistic `updated_at` check, needs a second PIN |
| W2-13 | n/a (new settings) | Saved mappings and safety settings needed a home that cannot erase other settings | Written through `fn_commander_desk_patch` (`setDeskKey` / `patchDeskKeyIfUnchanged`). Law test W2-13 |
| W2-14 | A "Last Visit" column was mapped to Last Name (and "First Visit" to First Name) | `guessMapping` and the preset fallback matched any header containing "last" or "first" | Name matching now needs a name word; visit columns map to `last_visit`. Law test W2-14 |
| W2-15 | The opening-balance audit never recorded who co-signed | The route read `approvalOut.approver.id`; the dual-custody helper writes `approver_id` | Reads `approver_id` and `approver_role`. Regression test fails on the old code |
| W2-16 | Step 3 showed preview errors with the wrong row numbers when rows had been excluded | Preview rows were numbered by their position among valid rows, not their file row | Preview errors, notices, flags and duplicates are mapped to file rows once, at the source |

## Checks

`tests/unit/memberImportWave2.law.test.js` (31 tests), `tests/unit/memberImportReaders.test.js`,
`tests/unit/memberNearDuplicates.test.js`, `scripts/ci/test-member-import-database.sh` (24 PostgreSQL
assertions), plus the full suite, typecheck, build, Spanish coverage (the new panel folder is now
in the coverage law) and Title Case scans.

## Not done, and why

- A single set-based PostgreSQL upsert function was not added. The real cost per batch is the
  full-roster read used to find duplicates, so batches were doubled to 500 rows instead; a new
  database function would need its own migration and qualification.
- CSV parsing stays on the main thread: the page parser read 25,000 rows (2.5 MB, quoted commas)
  in 29.5 ms in Node on 2026-12-28, so a worker would add a second copy of the parser (which the page
  tests extract) for no visible gain.
