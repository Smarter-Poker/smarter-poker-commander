# Leagues list answered 500 for every room

Found by the button-by-button click-through (about 620 presses across 30
screens). `commander_leagues.venues` is JSON (`[1996]`); the list filtered it
with the Postgres array form (`venues.cs.{1996}`), which the database rejects
for JSON. The Leagues and Free Rolls cards on the dashboard failed to load.
The filter now uses JSON brackets. `leaguesListFilter.law.test.js`.
