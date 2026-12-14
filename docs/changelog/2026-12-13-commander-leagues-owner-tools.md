# Leagues: owner and operations tools (2026-12-13)

Phase 4 of the leagues build. No database changes; everything uses tables that
are already installed.

- **Next season in one click.** Season tab, "Start The Next Season": same rules
  (aliases, moved players, cancelled weeks and the rules lock are not carried),
  new dates, roster and teams carried over, audit rows on both leagues.
- **Saved templates.** "Save As Template" stores this league's rules as one of
  the room's templates (`/api/commander/leagues/templates`, GET / POST / DELETE).
- **Member card enrollment.** Scan a member QR code or type the member number
  on the Players tab; it resolves to that member at this room only.
- **Bulk dues.** Tick players and collect everyone's dues at once. Each player
  is still its own cage row with its own idempotency key and receipt.
- **Dues included with membership.** Builder option: an active room membership
  counts as paid dues.
- **Sponsor.** Name, tagline, logo and link (https only) shown on standings,
  TV, the website widget, the poster and the recap card.
- **Spanish poster.** Rules language setting plus a Spanish Poster button.
- **Practice league.** `/api/commander/leagues/practice` creates a training
  league with twelve sample players. It is hidden from players, takes no dues,
  pays nothing, sends no alerts and never enters the Hall of Fame.
- **Season-end checklist, league-night revenue, payout export.** New season
  views `checklist`, `revenue` (league nights against other nights from the
  daily analytics) and `payout_export` (CSV for accounting and tax).
- **Win-back.** At-risk regulars who are room members get a Send Win-Back
  button that uses the existing churn win-back route.
- **Partial pool.** When the funded pool is below the target, the payout panel
  says so; each place is paid its share of what was actually funded.

Tests: `tests/unit/leaguesOwnerTools.test.js`.

## Live displays and platform rankings

- **TV leaderboard.** League boards on the TV now draw the championship cut
  line, mark clinched players, show movement (Up 2 / Down 1) and the sponsor
  line. Practice leagues never reach the TV. The board already refreshes every
  30 seconds and on live league sync.
- **Smarter.Poker league rankings.** `GET /api/public/league-rankings`: one
  ranking across every room, built only from leagues with Public Standings on,
  never practice leagues, and only for players with a Smarter.Poker account.
  A finish is scaled by field size, so leading a 40-player league outranks
  leading a 3-player one. Shortened names only, no ids or earnings.
