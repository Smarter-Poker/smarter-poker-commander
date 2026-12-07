# The two seat records now agree by construction

The floor keeps a seat record per game and one per physical table. Earlier
fixes closed every path that EMPTIED one without the other. This closes the
paths that FILLED one without the other: seating from the dealer tablet
(`dealer/seat`, `dealer/player-scan-in`) filled only the table record, so
screens that read the game record did not see the player.

`tests/unit/tableSeatMirror.law.test.js` now fails the build if any route
fills or empties either record without the other (four directions).

Decision recorded: the two tables were not merged into one. Twenty-eight
routes read them, the time-billing model has seats without games, and with the
four-way law in place a merge would add risk without removing a failure that
can still happen.
