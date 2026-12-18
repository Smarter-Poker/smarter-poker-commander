# League dues at the cage carry the member

Date: 2026-12-18

## What broke and why
`collect_dues` (pages/api/leagues/[id]/season.js) writes the dues as a cage
cash row, but its note never carried the ledger's `[MEMBER:<id>]` tag, even
for a player known by member card or account. A member's dues were missing
from that member's cage history and Title 31 total: the same identity class
(C2) as the cashier, box, marker and database-function defects fixed on
2026-12-17/18.

## Fix
The route asks the database's one rule, `commander_member_cash_tag`
(migration 20261218024235): this venue's member when the player names one,
otherwise the single member of this venue on the player's account, otherwise
nothing. The tag leads the note, as on every other tagged cage row. A walk-up
known only by name makes no call and gets no tag. A failed lookup stops the
collection before any money is recorded.

League standings and memberships keep their own `player_key` design
(`m:` / `p:` / `n:`); that is the league's identity model, not a cage defect,
and is unchanged.

## Guard
tests/unit/commanderLeaguesPhase3Core.test.js: the walk-up row has no tag and
no lookup; the member row carries the tag the database returned, first.
