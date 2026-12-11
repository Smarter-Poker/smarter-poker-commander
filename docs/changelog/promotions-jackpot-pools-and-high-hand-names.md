# Promotions: one live jackpot pool per name, closable pools, member names on high hands

2026-12-11. Follow-up to #351 (Promotions and Displays).

## What was wrong

- `create_jackpot` inserted a pool with no check, and the form pre-fills the
  name "Bad Beat Jackpot". Saving twice left two identical live pools on the
  Promotions page and the room TVs, with no way to remove either: no action
  closed a pool, and the list returned every row whatever its status.
- The high-hands list returned `commander_high_hands` rows as stored. A hand
  recorded against a member account (`player_id`, no typed `player_name`)
  printed "Unknown" on the board, the Promotions page and the CSV export.

## What changed

- `pages/api/promotions/index.js`: creating a pool whose name matches a live
  pool at the venue returns 409 `JACKPOT_NAME_IN_USE`; `update_jackpot`
  accepts only `active` or `closed` for status; the jackpot list returns live
  pools unless `?include_closed=1`.
- `pages/commander/promotions.js`: "Close This Pool" on each pool card, behind
  the existing confirm dialog. The row is kept for the audit trail.
- `pages/api/high-hands/index.js`: rows with a member id and no typed name
  get the member's display name from `profiles` (one query per request; a
  failed lookup leaves the board loading as before).

## Not verified here

No database access from the authoring session: whether production has a CHECK
constraint on `commander_progressive_jackpots.status` that rejects `closed`
was not confirmed. If it does, "Close This Pool" reports the server error and
changes nothing.

Tests: `tests/unit/promotions-jackpot-pools-and-member-names.test.js`.
