# Players and owners pass

- **Wait estimates come from the room's own history.** The estimate was the
  player's position times fifteen minutes, everywhere. It is now position times
  the typical gap between seatings for that game in this room over the last
  thirty days (`src/lib/commander/waitEstimate.js`); with too little history
  the old fifteen stands. Used when joining a list (staff and public) and on
  the public waitlist feed.
- **Floor call alert steps aside.** A new priority call still shows its full
  card. After ninety seconds it folds into one small "N Floor Calls Waiting"
  count that opens the Floor Calls screen, instead of covering the bottom of
  every screen until somebody acknowledges it.
- **Locked kiosk.** Opening the kiosk with `?lock=1` leaves the site header on
  screen but untappable on that device, so a player cannot leave the kiosk for
  the menu, wallet or profile. `?lock=0` releases it.
- **Accessibility** (automated WCAG A/AA pass on kiosk, lobby, player tablet,
  table tablet, waitlist display and sign-in): the document now declares its
  language; sign-in fields are named for screen readers; the kiosk has a title
  before a staff session exists; low-contrast labels on the player tablet and
  the waitlist display's retry button were raised; the lobby's scrolling board
  can be reached by keyboard.
- **Help.** Dashboard, Settings and Waitlist Desk had nothing behind the "?";
  they do now. Close Day's help covers restoring the room.
- **Every staff screen loads about 2.5 kB lighter.** The header used only by
  kiosk, TV, tablet and sign-in screens was loaded by every page. It now loads
  with those screens (still drawn on the server). Cashier and Dashboard, which
  sat on their size limits, have room again.
- "Day Not Opened" pill colours moved from the Dashboard page into its
  lazily loaded pulse bar.
