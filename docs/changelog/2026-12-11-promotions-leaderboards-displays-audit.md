# Promotions, Leaderboard Builder, Display Management and Announcements: staff page audit

2026-12-11. Follow-up to #351 and #352. Every button, form, filter, bulk
action and modal on `/commander/promotions`, `/commander/leaderboard-builder`,
`/commander/displays` and the announcements manager was traced from the click
to the route and back. This is what was wrong and what changed. Nothing was
restyled and no page was rewritten.

## Promotions

- **Bad Beat Jackpot split.** The payout request sent `Number(pct) || 50`
  (and `|| 25`), so a typed 0 became the default. A 75 / 0 / 25 split previewed
  correctly, was sent as 75 / 25 / 25 and came back "Payout Split Percentages
  Must Total 100%". The preview also never checked the total, and the Table %
  box changed nothing on screen. The preview and the request now read one
  plan (`src/lib/commander/jackpotPayout.js`); a split that does not total
  100, a blank or negative share, or an empty pool shows its reason under the
  preview and disables "Confirm Payout And Reset".
- **Lists that failed to load looked empty.** The awards popup showed "No
  Awards Recorded Yet" when the awards request failed, which invites recording
  (and paying) the same award twice. The High Hands tab and the jackpot
  section did the same. Each now shows the failure with Try Again.
- **Bulk actions reached hidden promotions.** A promotion selected before a
  search or filter hid it was still paused or deleted with the visible ones,
  and the count included it. Bulk actions now act on the selected promotions
  that are on screen, are disabled while running, and are labelled Activate
  Selected, Pause Selected and Delete Selected.
- **Awards.** "Mark Paid" wrote a cage payout with no confirmation; it now
  asks first. A paid award could not be corrected from the page although the
  route voids it and its cage row; "Void Paid Award" is on paid awards, behind
  a confirm that says the cage payout is voided too.
- **High hands.** Verify and Mark Paid had no busy state and could be pressed
  twice; they are disabled while their request runs. The empty state said
  "Today" for a list that is the latest 30 hands.
- **Only the first 50 promotions loaded.** The list request named no limit and
  the route defaults to 50; it now asks for 500 (the route's maximum).
- **Drawings.** The route has had `set_rules` (hours played per ticket, a
  previous winner cannot win again) since the panel shipped, and nothing sent
  it: the panel printed the rule and could not change it. Owners and managers
  now have a Drawing Rules row. Draw Winner (irreversible) and Pay Winner
  (cage payout) ask first.
- **New Drawing and Create Promotion** opened whichever editor (wizard or
  full form) was used last; both now open the full form.
- **Closed jackpot pools (route).** `add_drop` and `payout_jackpot` did not
  check the pool's status, so a tab opened before a pool was closed could
  still add to it or pay it out. Both answer 409 `JACKPOT_CLOSED`.

## Leaderboard Builder

- **Editing a board rewrote its prizes.** The edit form read a cash prize back
  from the bare number ("$500" became "500") and a non-cash prize from its
  whole label ("Seat Entry" became "1st Place: Seat Entry", saved as
  "1st Place: 1st Place: Seat Entry"). Any edit, even of the name, changed
  the prize chips, the CSV and the TV ladder. A prize whose text merely
  contained a digit ("2 Tournament Seats") was stored as a 2 dollar prize and
  the TV printed "$2". The typed text is now stored and read back as typed,
  and only a plain number is a cash amount
  (`src/lib/commander/leaderboardPrizes.js`). Rows saved before this read back
  correctly too.
- **High Hand boards calculated to nothing.** Auto-Calculate skipped every
  verified high hand with no platform account id, and staff record high hands
  by typing a name. A hand now counts for the account it names or, without
  one, for the typed name (`src/lib/commander/leaderboardHighHands.js`).
- **Entries that failed to load looked like an empty board** ("No Entries Yet.
  Add Players Below Or Run Auto-Calculate."), and the same line showed while
  they were loading. There is now a loading line and a failure with Try
  Again. Custom and Referral boards no longer mention Auto-Calculate, which
  they do not have. Export CSV is disabled, with a reason, until there are
  entries.

## Display Management

- **Removing a paired TV had no confirmation.** One tap on the red bin
  deleted the device, its playlist and its assignment. It asks first.
- **"Takeover Active" outlived the takeover.** The hub learned a takeover had
  ended from its 30 second poll, so a 15 second takeover stayed "Live" for up
  to 30 more seconds. The label clears when the takeover expires.
- **Three screens could not be assigned.** The server and the TVs know Live
  Table Status, Announcements and Dealer Rotation as modes and playlist
  screens; the hub listed neither. A TV already in one of those modes showed
  "Auto-Rotate Playlist". All three are in both lists, and a stored mode the
  list does not name is shown as itself
  (`src/lib/commander/displayHubOptions.js`).
- **Feedback was off screen.** The result line rendered at the top of a long
  page, so copying a link or changing a device further down showed nothing.
  It is now fixed to the bottom corner, as on the other pages.

## Announcements manager

- **A quick template inherited the last schedule.** The panel's Quick
  Templates merged the template into whatever the form last held, so after
  editing an announcement, a new templated one carried its start and expiry.
  A template now starts a blank form.
- **An expiry in the past was accepted.** The announcement was "Published"
  and appeared nowhere, the manager list included. The form refuses it.
- **Standing announcements could fall off the TVs (route).**
  `GET /api/announcements` took the newest 100 rows and then removed expired
  ones. Every Splash Pot flash and short alert leaves an expired row, so 100
  of them newer than a standing announcement removed it from every screen.
  Expired rows are now excluded in the query.

## Tests

- `tests/unit/promo-leaderboard-display-audit.test.js`: the pure rules above
  and the page wiring.
- `tests/unit/promo-audit-closed-pool-and-expired-announcements.test.js`: the
  two route changes through the real handlers and the in-memory database
  (three of its five cases fail on the routes as they were).
- Local run against a dev server with every API mocked (headless Chrome):
  payout split 75 / 0 / 25 sent as typed, 60 / 0 / 25 blocked with its reason,
  drawing rules shown and the draw confirmed, failed awards, high hand and
  entries loads shown as failures, prize text unchanged by an edit, stored
  mode shown, takeover label cleared at expiry, device removal confirmed,
  template form blank, past expiry refused.

## Not verified here

No database or production access from the authoring session.

- Whether `commander_promotion_awards.player_id` has the foreign key to
  `profiles` that the awards routes embed (`profiles:player_id`). The page
  reads `award.profiles?.display_name` and falls back to `player_name`; if
  the embed is not available the awards list returns 500, which the popup now
  shows instead of an empty list.
- Whether `commander_leaderboard_entries` accepts a row keyed `n:<name>` with
  no account and no member id for a high hand, as it does for tournament
  walk-ins (playerIdentity.js says the table is keyed on `player_key`).
- Nothing was paid, awarded, drawn, broadcast or removed against a real venue.

## Found, not changed

- Auto-Calculate upserts qualifying players and never removes a row for a
  player who no longer qualifies after the dates, minimums or eligible games
  change. Removing them would also remove rows staff added by hand; that
  needs a rule for telling the two apart.
- The +10 / -10 adjust reads the score and writes it back, so two staff
  adjusting one player at the same moment can lose one adjustment.
- Role lists differ between the page and the routes: floor and dual rate can
  open the Leaderboard Builder and create a board but cannot add entries or
  finalize; an admin sees Draw Winner and Pay Winner, and the award routes
  accept only owner and manager. Each refusal is shown, none is silent.
- Expired announcements cannot be reviewed or re-run from the manager (the
  route supports `include_expired=1`; the panel does not use it).
- "New Drawing" opens the general promotion form without the type preset; the
  editor is vendored and takes no starting type for a new promotion.
- The TV leaderboard prints "Place #1st Place" for a prize row that has a
  place label (`pages/commander/displays/leaderboard.js`, being edited by
  another change).
