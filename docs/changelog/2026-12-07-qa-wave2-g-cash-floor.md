# QA wave 2 G (cash-game floor) - 2026-12-07

- A6: Pause, Meal Break and Missed Blind work for players seated from the
  waitlist desk. Their away state and missed blinds live on
  commander_table_seats (migration 20261207203800_table_seat_away_state.sql,
  must be installed before this code deploys).
- A12: leaving a list renumbers by current position, so Move Up / Pass /
  reorder survive (migration 20261207203700, installed).
- A13: one player, one seat. Seating someone already seated answers
  PLAYER_ALREADY_SEATED; the desk and floor drawer offer Move Player. Other
  lists are cleared by the same identity rule (account id, else name with no
  contradicting phone).
- A22: closing a cash table breaks it first: players move to open seats in
  the same game (most open seats first) or to the top of its list.
- A24: call-in / phone / web arrival holds expire for real on read, using
  tc_config.call_in_hold_minutes (default 60), stored as passed; desk, TV,
  status page and online join share the rule. No hard deletes.
- A25: a seated player's table-change request is not a waiting player in
  must-move.
- A17-A21, A23, A26: dealer header case, tablet dialogs/Escape/seat labels,
  stale dealer seat count race, honest kiosk SMS promise and Kiosk badge,
  kiosk self sign-up (player record, no membership), announcements on kiosk
  and dealer tablet, stream overlay ?venue=.
- Table tablet: controls were under the app header and the tools bar; house
  rule chips answered 400 for every tap (keys not accepted).
- Signed-out remote join shows a Sign In To Join link.
