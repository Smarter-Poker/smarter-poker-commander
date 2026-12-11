# Promotions and Displays backlog

2026-12-11. Follow-up to #352, #357, #358 and #359, which found these items
and left them. Each one is fixed at its cause, or proven not safe to change
from code alone and left. No schema change, no vendor change, no auth change,
no stylesheet change.

## 1. TV leaderboard printed "Place #1st Place"

A stored prize names its place ("1st Place"); the TV put "Place #" in front of
it, and for a non-cash prize printed "1st Place: Seat Entry" as the prize. The
place line now comes from `prizePlaceTitle` (`src/lib/commander/leaderboardPrizes.js`):
a worded place is printed once, a bare number reads "Place #2". The prize is
the text staff typed (`prizeTextOf`).

## 2. Drawings: admin saw Pay Winner

The drawing route lets owner, manager and admin draw (MANAGER_ROLES), so Draw
Winner is right for an admin. Pay Winner goes through the award route, which
pays for owner and manager only. The panel now takes `canPay`; for an admin
Pay Winner is disabled with "An Owner Or Manager Pays The Winner". Server
roles unchanged. Found while testing: `admin` is not in the live CHECK on
`commander_staff.role` and has no entry in the vendored route access map, so
an admin session meets the PIN gate on Promotions; the disabled state could
only be checked in the source, not in a browser.

## 3. Leaderboard Builder: floor and dual rate

The entries route adds, adjusts, removes and finalizes for owner and manager
only, and only they can delete a board; the page offered all of it to floor
and dual rate. Those controls (Add, +10, -10, remove, Finalize, delete board)
are now disabled with the reason for other roles
(`src/lib/commander/leaderboardRoles.js`). Creating and editing boards is
unchanged (the server accepts the supervisor roles). Server roles unchanged.

## 4. Streaming: viewer counts were always 0

Nothing in this repository writes an audience size; the stream row is only
written with `viewer_count: 0` when a stream starts. The Total Viewers tile,
the per-card "0 Viewers" and the "0 Viewers" in the status line are removed.
The API field is untouched.

## 5. Announcements manager: expired rows and the count

The manager (`/commander/displays/announcements`) has a Show Expired toggle
that asks the route for `include_expired=1`. An expired row is marked Expired
and has Run Again, which opens a NEW form with its title, message, priority
and type and no dates (its old expiry would be refused). The manager, the
Notifications page and the Broadcasts page counted scheduled announcements as
"Active" (Notifications twice: the page bar and the tab's own count line); they now say "N Live Now | M Scheduled" ("Live On TVs" on the
Broadcasts page) from `countAnnouncementPhases`
(`src/lib/commander/announcementForm.js`).

## 6. Escape

Escape closes the Notifications composer, the Notifications announcement form
and the Displays announcement form, as on the stream settings modal
(`src/hooks/useEscapeToClose.js`). The composer's close refuses while a send
is in flight, and the announcement forms refuse while a save is in flight.
The hook takes `yieldToConfirm`: when the shared confirm dialog is open on
top (the room-wide "Send To N Players?" confirm), it takes the Escape and the
composer stays open.

## 7. Leaderboard +10 / -10 could lose an adjustment

The adjust read the score and upserted the sum, so two adjustments at the same
moment could both write 110. The client library cannot send
`score = score + 10`, so it is now a compare-and-set
(`pages/api/leaderboards/[id]/entries.js`): the update lands only where the row
still holds the score, hours and sessions that were read; otherwise it reads
again, up to 5 times, then answers 409 having written nothing. A first
adjustment inserts the row; an insert that loses to another (unique
`leaderboard_id, player_key`) retries as an update.

## 8. Comps All-Time Awarded and Total Redeemed

The totals came from one read capped at 5000 rows (and PostgREST caps a read
at its max rows). `pages/api/comps/balances.js` now reads the comp log 1000 rows
at a time, newest first, until a short page, bounded at 200 pages, with ids
de-duplicated; the summary carries `truncated`, true only past 200,000 rows.
No aggregate function for this table exists in the repository.

## 9. Comp rate Weekday and Happy Hour multipliers

`scripts/ci/commander-schema-manifest.json` has `weekday_multiplier` and
`happy_hour_multiplier` on `commander_comp_rates`; the API already saved them
and the form already carried them. The Rates form now has the two fields.
Still true from #359: nothing in this repository reads any rate multiplier
when comps are earned, so these values are stored, not applied, unless a
database function reads them (not checked).

## 10. Void Hand

A hand verified by mistake could not be removed. An owner or manager now has
Void Hand on a verified, unpaid hand, behind a confirm. The route
(`PUT /api/high-hands/[id]`, `action: 'void'`) sets `status: 'rejected'`,
`verified: false`, `verified_at: null`, `verified_by: null` and keeps the row.
`rejected` is in the live CHECK snapshot for `commander_high_hands.status`
(`scripts/ci/commander-check-constraints.json`). Every reader of the board,
the TVs, the dealer tablets, the period winner and the High Hand leaderboards
counts only rows with `verified_at` set, so the hand leaves all of them. Paid
hands are refused (409); the write is a compare-and-set on the notes and
status read, so a payout that lands first wins. A voided hand cannot be
verified or paid again; it shows "Voided" on the High Hands page and the
Promotions High Hands tab, and like any unverified hand can be deleted by an
owner or manager.

## 11. Auto-Calculate never removes a player who no longer qualifies

Not changed. `commander_leaderboard_entries` (schema manifest and
`supabase/migrations/20261207204500_*`) has no column that tells an
Auto-Calculated row from one staff added by hand, and both are written by the
same upsert on `leaderboard_id, player_key`. Removing non-qualifiers would
also remove hand-added rows. It needs a marker column (a migration), which
this change does not add.

## Tests

- `tests/unit/promotions-displays-backlog.test.js` (29): the pure rules, the
  real entries, comps balances and high hand routes on the in-memory database,
  and source pins for the page wiring. Run against the three routes as they
  were on main, 8 of its route cases fail.
- `tests/unit/comps-high-hands-audit.test.js` and
  `tests/unit/tournamentQaWave2I.law.test.js`: pins updated for the paged
  comp read and the adjust that no longer upserts.
- Local dev server (`next dev --webpack`) with every API mocked, headless
  Chrome: the TV ladder prints "1st Place / Seat Entry"; a manager's Pay
  Winner is enabled; floor sees Add, +10, Finalize and delete disabled with
  the reason while a manager's +10 sends `adjust`; Streaming shows no viewer
  text; Show Expired asks for `include_expired=1`, Run Again opens a blank-dated
  New Announcement with the title and message, Escape closes it; the three
  counts read "Live Now | Scheduled"; Escape closes the composer, closes only
  the confirm when one is on top, and does nothing while a (mocked, delayed)
  send is in flight; Void Hand shows once (verified, unpaid), asks first and
  sends `action: 'void'`, and is disabled for floor; the rate form has both
  multiplier fields.

## Not verified here

No database or production access. Nothing was paid, voided, drawn, broadcast
or sent.

## Follow-up: payout controls and one remaining count
- The promotion awards dialog offered Record Award, Approve, Mark Paid and
  Void to every role, and the Promotions High Hands tab offered Mark Paid; the
  award and high-hand payout routes accept owner and manager only. They are
  now disabled for other roles, with "An Owner Or Manager Records And Pays
  Awards" shown in the dialog (not only on hover, which tablets lack). Verify
  stays open to all staff, as the route allows.
- `pages/commander/announcements.js`: the list heading "Active TV & Tablet
  Announcements (N)" counted scheduled rows; it now shows the same Live / Scheduled
  label as the status line.
- Checked in the browser as floor staff with the awards dialog open.
