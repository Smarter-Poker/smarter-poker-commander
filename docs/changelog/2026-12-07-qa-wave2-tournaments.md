# Tournaments QA wave 2 (room 3707)

Driven on the live site with fresh events, then fixed.

- **Boards count every player (B-27).** Leaderboard Builder rows are keyed on
  `player_key` (account, venue member card, or walk-in name). They used the
  profiles-only `player_id`, so walk-ins and venue members never appeared.
- **Leagues follow finished events (B-28).** A finished tournament writes one
  result row per player per active league whose season covers it; standings are
  rebuilt as the sum, so re-applying an event changes nothing. The standings read
  catches up on events finished earlier. Needs migration
  `20261207204500_commander_boards_and_leagues_count_every_player.sql`.
- **Re-entered places (hardening).** `commander_claim_finish_position` releases
  and ignores places held by busted entries that were re-entered
  (`20261207205000_...`).
- **Day 2 tables (B-24).** A flight merge claims the tables the field sits at.
  Completed and cancelled events now give their tables back.
- **Deal pop-up (B-26).** Shows and prints the amounts after the room's note
  rounding, the same function the API applies.
- **Balance during a break (B-07)**, **bust chips (B-08)**, **manual break
  countdown (B-30)**, **cashier pay-only Results view (B-29)**.
- **Found live:** bounty and PKO knockouts never paid (head column defaulted to
  0); mystery bounty draws never reached the winner's entry; the last bust left
  an unseated survivor 'registered' and the event open; a cancel saved through
  the settings route kept the buy-ins; a clock preset changed on a live TV did not
  apply; dealer push without a table said "Table undefined"; "1 Tables".
