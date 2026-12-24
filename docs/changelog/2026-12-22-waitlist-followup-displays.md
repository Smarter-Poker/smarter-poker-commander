# Waitlist follow-up, displays: the room's game names and the feeder list follow everywhere players look

2026-12-22. Follow-up to the merge and feeder-list change of the same day (PR #831).

## What was wrong

- The desk named a game the way the room does ("PLO 2/5/10"). The room TV, the combined display, the public
  waiting list, the embed feed, the player's status page, the table tablet felt and seat-call texts each built
  their own label from the catalog code and blind pair ("PLO2510 2/5", "2/5 PLO2510").
- Each of those surfaces also grouped lists by its own key. "$1/$3" and "1/3", or "BIG_O" and "BIG O", were one
  column on the desk and two lists elsewhere; the TV split a multi-word configured game on its first space.
- The feeder list existed only on the desk. A feeder table's tablet did not say it was a feeder, and nothing
  told its dealer that a main seat had opened for one of its players.
- Move alerts named the first player of every feeder whenever the main table had any open seat: two feeders and
  one open seat produced two "move ready" players for one seat.
- The must-move notice text ignored the room's Text Messages switch.

## What changed

- `src/lib/commander/roomGameNames.js`: one place that applies the desk's naming rule (`gameChoiceTitles`) and the
  desk's column key off the desk. Used by the TV board, combined display, public waiting list, embed feed, status
  API and page, table tablets, seat-call texts and text replies.
- `src/lib/commander/mustMoveStatusRead.js`: the must-move read, moved out of the route so the route, the Needs
  Attention feed, the TV board and the table tablet read the room from one function. Move alerts are now one per
  open seat, longest seated first across feeders (`nextFeederMoves`).
- Room TV waiting-list board: a Feeder List under each game with a main table and feeders (position, name per the
  show-names setting, table and seat, "T6 · T7 To T4"), paged with the waiting list. The floor status strip
  (dealer rotation, table break) stays in the bottom bar.
- Table tablets (dealer and table): Feeder Of T#, the shared line with this table's players marked, who is next,
  a Move To Main Game alert when a seat is open for one of its players; the main table reads Main Game and the
  size of the line.
- Needs Attention rows and floor suggestions name both seats. `FeederMoveAlerts.jsx` is a desk bar for the same
  alerts (the desk wires it).
- Settings, Waitlist & Floor: "Text Feeder Players When A Main Seat Opens", OFF by default. When on, the alert
  bar offers a Text Player key that staff press; it goes through the existing must-move notice route and its
  consent, suppression and permission rules. Nothing is sent or moved automatically.

## Proof

`tests/unit/waitlistFollowupDisplays.test.js`, `tests/unit/waitlistFollowupDisplaysApi.test.js`.

## Not changed

The Hub's public waiting-list page (another repository) must print the new `title` field. The kiosk, the
check-in page and `GET /api/waitlist/my` still label games by code. No database change.
