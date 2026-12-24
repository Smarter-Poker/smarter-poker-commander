# Writes Match The Real Database (2026-12-23)

Eleven features failed on every use in production while their tests passed.
They share one cause: the tests ran against stand-ins that accept any row, the
schema law read a manifest that people had edited by hand to list columns
production never had, and no check knew which columns are required.

Why the manifest was edited by hand: the generator misread one-line function
arguments, so running it broke the RPC section. Why the live tables differ from
the migration files: `20261215143500` uses `CREATE TABLE IF NOT EXISTS`, and two
of its tables already existed with other columns, so those parts did nothing.

Tests: `R` is `tests/unit/writesReachTheDatabase.test.js` (real handlers against a
stand-in that refuses what production refuses), `S` is
`tests/unit/failedReadsAreShown.test.js`, `L` is
`tests/unit/writesMatchTheRealDatabase.law.test.js`.

| # | What broke | Why | Fix | Guard |
|---|---|---|---|---|
| 1 | New clubs on smarter.poker got no phone code (404) | The World Hub sends `/api/commander/x` to `/api/x`; the only route file under `pages/api/commander/` had no address there | Moved to `pages/api/verify-sms.js`; the address does not change on either origin | `L`: no route file under `pages/api/commander/`; every address register.js calls has a file |
| 2 | No browser push subscription was ever saved (table empty) | `device_token` is NOT NULL and three routes left it out; the phone clock ignored the answer | `pushDeviceToken()`: a digest of the endpoint, the same for the same browser. The phone clock reads the answer | `R`, `S` |
| 3 | Captain roster requests never listed or reviewed | Code used `reviewed_by_staff`; the column is `reviewed_by_staff_id`. The console showed the error as an empty list | Staff id is stored. The Players tab shows load errors for roster, adjustments and requests | `R`, `S` |
| 4 | Launch TOC Finale failed | The game ("NLH") was written as the format | Format `freezeout`; the game goes in `variant` and `settings.game_variant` | `R` |
| 5 | TOC seat vouchers never printed, silently | `toc_seat_voucher` is not an allowed job type, the payload had no receipts, and players after the 60th were skipped | `custom` jobs with a receipt the Print Station already prints, one per qualifier; a failure is shown on the console | `R` renders the job both ways |
| 6 | Bust to cash dialog never listed a game | It read an address that answers POST only | Reads `/games/live`; open seats are worked out from the seat counts; a failure is shown | `S` |
| 7 | Texting JOIN never added a player | `position` is NOT NULL and was not sent | `nextWaitlistPosition()`, shared with public-join; a failed save is told to the player | `R` |
| 8 | STOP was never saved, and the player was told it was | The write sent `updated_at`, which the table lacks | Saves `is_active` and `unsubscribed_at`, and confirms only what was saved. The database drops writes for suppressed numbers without an error: STOP holds, START is not promised | `R` |
| 9 | Stored league boards never written or read | Code used `etag`, `board_json`, `expires_at` | Uses `snapshot`, `board_version`, `computed_at`; age is checked on read. Because stored boards now work, every season action and league edit drops the stored copy, and a board built without the exclusion check is not stored | `R` |
| 10 | A season reported a points formula it did not keep | No such column; the code dropped it and answered as if saved | Saving with another formula is refused with the reason. Viewing with `?points_formula=` is unchanged | `R` |
| 11 | Freeroll winner post draft never saved | `visibility: 'draft'` is not allowed (found by the corrected manifest) | Unapproved and `admins` only | existing freeroll test, `L` |

## Hardening

- `scripts/generate-commander-schema-manifest.mjs` reads every form of the type
  dump. The table section of the manifest was regenerated from production; the
  RPC section is unchanged, because the production build gate uses it.
- `scripts/ci/commander-constraints.sql` (read-only) and
  `scripts/generate-commander-constraint-manifest.mjs` produce
  `commander-check-constraints.json`: allowed values for 72 tables and required
  columns for 144. It had three CHECKs that no longer exist and lacked seven
  tournament formats.
- `scripts/ci/commander-write-contract.mjs` reads the syntax tree of every
  `.from()` write: unknown tables and columns, refused values, missing required
  columns. It follows fallbacks, `.map()` rows, constants, spreads and helpers
  in the same file. `--unresolved` lists the 42 payloads it cannot follow.
- The schema-aware test stand-in now refuses missing required columns (23502) and
  refused values (23514), so every test that uses it is held to them.
- `commander-write-contract-allowlist.json` lists 11 known differences, each
  checked by hand. An entry that stops occurring fails the law, except those
  marked as fixed on another branch; delete those after that branch merges.

## Known And Not Fixed Here

- `compliance/self-exclusion.js` writes `membership_status: 'self_excluded'`,
  which the CHECK refuses, so setting an exclusion on an active member fails.
  18 files name that value. It needs a migration that adds it.
- No code sends the two-minute break-ending push. The phone clock raises the
  alert itself and now says the page must stay open.
- The bust to cash dialog (item 6) is not mounted on any page.

## After A Migration

Regenerate both manifests; never edit them by hand. The commands are at the top
of the two generator scripts. No migration is needed for this change.
