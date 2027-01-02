# Tournament clock: only the clock, and a countdown to the start

2027-01-02. Owner direction.

**Cause.** Club JAQK's default clock preset had "Auto-Rotate Between Display
Screens" on (every 20 seconds), so its TV left the clock for Payouts, Chip
Leaders and the Blind Schedule. The demo job writes those presets again on
every run, so switching it off by hand did not last.

**Now**
- The tournament clock page shows only the clock. Page rotation, the page
  buttons (Payouts, Leaders, Seating, Schedule, ICM) and automatic screen
  switching are removed, so an old preset setting cannot bring them back.
  The ICM and chip chop tool stays on the Tournament Director pages.
- A preset's extra screens show only on a TV staff set to one (Clock Layout in
  that TV's card). Their triggers and seconds are no longer offered.
- Before the start the clock counts down to the scheduled start in minutes and
  seconds (2 hours 47 minutes 22 seconds is 167:22), under "Starts In". It
  stops at 0:00 and reads "Waiting For Start" until staff press Start. Nothing
  starts an event by itself.
- The dealer view, Split Clock and Live Tournament Clock count down the same
  way, and the Live Tournament Clock keeps an event that is past its start time
  on screen for three hours instead of dropping it.
