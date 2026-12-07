# Dealer and player tablets show everyone at the table

Found in the screen-by-screen review of the hidden test room: Table 1 had
eight players seated from the waitlist and both tablets read "0/9, every seat
Open". The tablets listed only players with a time-billing session.

- `dealer/tablet-data` and `dealer/sessions` now also list seats held without a
  session (`fetchSeatOnlyPlayers`), with no time clock.
- The dealer tablet can remove such a player; the time-billing controls (pause,
  meal break, missed blinds, move, add time) are hidden for them because they
  act on a session that does not exist.
- The reverse of the Close Day seat fix: removing a player from the dealer
  tablet or the floor drawer emptied the table-side seat only, so the floor
  still showed them and the seat stayed taken. `player-unseat`,
  `dealer/sessions/[id]/end` and the dealer "move" now empty the game seat and
  recount the game (`releaseGameSeatForTableSeat`); a move also seats the
  player in the game at the new table.
- The law test now checks both directions.

## Lobby TV shows tonight's tournament

With two tournaments marked running, the combined display showed the older one
frozen at 0:00. It now picks the most recently started live event
(`src/lib/commander/displayTournament.js`), and gives the screen back when an
auto-picked event finishes so the next one can take it.

## Wall TV high hand strip

The strip showed the newest hand typed in, verified or not, labelled with its
rank code ("High Hand: 8"). It now shows the strongest verified, unpaid hand of
the current business day, by its description ("Quad Nines").

## Tournament Director clock mirror

The mirror on the clock control screen showed a second copy of the site header
on top of the clock. The framed preview now leaves the header off; the real TV
clock screen is unchanged.
