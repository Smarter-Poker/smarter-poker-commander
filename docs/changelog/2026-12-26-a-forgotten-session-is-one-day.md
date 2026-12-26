# A forgotten session counts for one day

Alerts 464138 and 464139 (5:10 AM Central, December 26): the nightly run could not store December 12 for any of three
venues, "numeric field overflow".

**Why.** Sessions opened on December 12 were not ended until December 21 and 24. Each one's whole length counted as
play on the day it started, about 219 hours, so the average session came out over 99.99 hours, the most the column
holds. The day is retried every night and would have failed every night. The nightly run is new (December 25), so this
is the first time anything asked for that day.

**Fix.** One session counts for at most 24 hours of play, in the play hours, the average, the game split and the table
hours. Sessions of normal length, overnight ones included, count exactly as before.

**Stays fixed.** `tests/unit/dailyAnalyticsRollup.test.js` stores a day whose sessions were closed nine days late and
checks every figure fits its column. The missed days store themselves on the next run.
