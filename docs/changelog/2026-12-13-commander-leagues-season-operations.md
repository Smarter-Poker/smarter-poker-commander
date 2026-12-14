# 2026-12-13 — Poker Leagues Phase 2: Season Operations

Follows `2026-12-13-commander-leagues-full-buildout.md`. Built on the schema
already installed as `20261213230000_commander_leagues_full_suite`
(schema_migrations version `20261213230409`: adjustments, event overrides,
memberships, templates, audit log, award columns on standings and event
results). No new migration in this change.

## What a room gets

- **Season Console** on every league card (`LeagueSeasonConsole.jsx`):
  Standings, Events, Players, Championship, Season and Audit tabs.
- **Cut line, CLINCHED and movement**: a divider under the last qualifying
  rank, "N Pts From Cut Line" for the bubble, a CLINCHED badge once no chaser
  can pass with the events left (`rankBoard`), and rank arrows from the
  standings before the latest event date (`previousRanks`).
- **Player breakdown drawer**: event by event, which scores count under
  Best-N / Drop-Lowest, plus every adjustment.
- **Audited manual adjustments** (reason required) and **voids** (an equal and
  opposite row; nothing is deleted).
- **Duplicate player merge** (walk-in, member card, app account): event rows,
  adjustments and roster move to the kept record, aliases are stored in
  `scoring_system.player_aliases` so later events land on it, and the touched
  events are re-scored.
- **Starting standings CSV import** for a mid-season switch (`leagueCsv.js`),
  recorded as `import` adjustments; replacing an import voids the old one.
- **Scored events**: include / exclude and 1x / 1.5x / 2x / 3x majors per event
  (`commander_league_event_overrides`), applied and re-scored immediately.
- **Generate Season Schedule**: a saved tournament template, first date, time,
  weeks and skip dates create every weekly event on the Tournament Calendar
  through the existing tournaments API (12 weeks per request), each tagged
  `settings.league_ids`; the new `linked_events` filter scores only those.
- **Rules lock**: once locked, a scoring change needs a manager login or a
  manager PIN (verified with `verifyPin` at the venue). Editing rules on a
  league with scored events shows the impact first (events re-scored, players
  whose points or rank change, leader before and after) from an in-memory
  re-score (`preview_rules`); nothing is written by the preview.
- **Chop / deal points**: official order, equal split of the remaining finish
  points, or chip leader takes 1st and the rest split — read from the
  director's approved deal (`settings.approved_deal`).
- **Re-entries and field size**: best finish or first entry only; field size
  as unique players or total entries; optional max re-entries and freezeout
  bonus. **Early-bird** points are now actually awarded (the setting existed
  but was never applied), from the entry's own registration time.
- **Enrollment**: auto-enroll, registered members only, or paid members only;
  guests either hold their slot or members compress up past them.
- **Dues at the cage**: a `membership` cage ledger row (idempotent per league
  and player), a printable cage receipt, Paid / Unpaid badges, and an option
  to require paid dues to qualify for the Final.
- **Championship Final seating**: qualifiers seated in a scheduled event with
  their earned stacks, by rank-based snake seeding (#1, #2, #3 on different
  tables) or a random draw (`leagueSeeding.js`, crypto shuffle).
- **Secondary awards**: monthly mini-race, bounty hunter, iron man (with
  attendance streak), final table machine, biggest climber.
- **Teams** with a size cap and optional best-N team scoring; **buy-in
  divisions** via min / max buy-in.
- **Hybrid points**: cash-game hours and verified high hands in the season.
- **Hall of Fame**: archiving a season writes one `season_archived` snapshot
  (champion, podium, standings, payouts, awards); championship titles show on
  standings rows.
- **Season payouts through the cage**: one `[PROMO PAYOUT]` cage row per place,
  idempotent on `league:<id>:place:<n>`, a `promotion` tax event when the
  amount is reportable (`w2gRules.isReportable`), and an audit row.
- **Printable rules poster and standings sheet** with a QR code to the live
  player page (`/commander/leagues/print`).
- **Weekly social recap card** (1080 x 1350 PNG, drawn in the browser).
- **Website embed**: `/commander/displays/league-embed` over the public feed
  `/api/public/league-standings` (first name and last initial only, embed-safe
  CSP like the existing room embed).
- **Attendance and churn insights**: turnout per event, average field,
  returning rate and at-risk regulars.
- **Audit tab** with CSV export of `commander_league_audit_log`.

## Player page

`/api/commander/leagues/[id]/public-standings` feeds the smarter.poker player
league page (World Hub PR #4086): no ids, no avatars and no earnings except the
signed-in player's own row; anonymous reads never write. Joining in the app now
stores the player key and enrolls the player on the roster.

## Tests

`tests/unit/leaguesSeasonOperations.test.js` (38 cases) covers the engine end
to end, including a full apply / exclude cycle on the max-rows Supabase fake.
