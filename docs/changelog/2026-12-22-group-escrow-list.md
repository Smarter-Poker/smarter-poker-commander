# 2026-12-22: escrow can be read for a whole group

**What was wrong.** The World Hub Finances tab asks for `?group_id=`; the route
required `home_game_id` and answered 400, which the tab showed as "No
Transactions Yet".

**Fix.** The owner or an approved co-host can read every game of their group.
Payment details are sent only for games the reader hosts. `can_refund` says what
the refund route will accept. Who may refund or release has not changed.

**Guard.** `tests/unit/homeGamesHostAudit.test.js`, and the hub contract now
covers `/api/commander/escrow`.
