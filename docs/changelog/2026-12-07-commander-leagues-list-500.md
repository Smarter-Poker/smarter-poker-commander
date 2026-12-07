# Leagues list answered 500 for every room

Found by the button-by-button click-through (about 620 presses across 30
screens). `commander_leagues.venues` is JSON (`[1996]`); the list filtered it
with the Postgres array form (`venues.cs.{1996}`), which the database rejects
for JSON. The Leagues and Free Rolls cards on the dashboard failed to load.
The filter now uses JSON brackets. `leaguesListFilter.law.test.js`.

## A table tablet could show another room

Found during the accessibility re-check. The public tablet feed, asked for
"table 1" with no venue, answered with whichever room's table 1 came first; and
the player and table tablets only read `?venue=`, so a link written with
`?venue_id=` fell into that case and showed another room's players. The feed
now answers a venue-less request only when exactly one room has that table
number, and the tablets accept both spellings.
