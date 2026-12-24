# Announcements, Promotions and Leaderboard displays: layout and player pictures

- **Announcements manager**: the staff keys have their own bar; on a phone or tablet the manager takes the whole width instead of lying over the board. The list is grouped Live, Scheduled, Expired. The form asks how long to show it (one tap) and says when it goes up and comes off. New "End Now" takes a live announcement off the screens and keeps it for Run Again.
- **Root cause of the overlap**: the shared `managementPanel` width (`clamp(380px, ...) !important`) won over the page's own phone rule between 640 and 760px, and the page's rules depended on a stage attribute the manage route never sets.
- **Dealer ticker**: these boards show it as one sideways line. The shared ticker wraps and scrolls vertically in a fixed band, which cut lines through the middle.
- **Slide keys**: the old position keys were satin buttons squeezed to 5 to 10px. They are now dots with a full-height target.
- **Leaderboard**: rows share the height available, so a room TV never cuts the last places off. Every row has the player's picture (linked profile photo, then club photo) or an illustrated avatar, never a letter.
- **Photos and privacy**: league standings, POY and hours were already staff-guarded. Career leaders on the TV now read the new route `api/leagues/career` (staff or a paired TV of the room); the public career route is unchanged in output and carries no pictures.
- **Dashboard first load**: CI measured `/commander/dashboard` 0.01 kB over its budget (shared chunk map growth; the page was already at its limit). The list of popup artwork names moved out of the dashboard into the on-demand tools dialog that uses it; the budget is not raised.

Checks: `tests/unit/displayBoardsLayout.law.test.js`; rendered at 390, 606, 1024 and 1440px with an overlap check.
