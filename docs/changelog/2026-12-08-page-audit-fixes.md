# 2026-12-08 Page-By-Page Audit Fixes

Every Commander page reviewed at 1366px (manager) and 390px (floor). Root causes, fixes and guards: `docs/HARDENING-ROOT-CAUSE-LEDGER.md` Classes 12-22.

- Room name on every screen from the session and venue profile (was "Poker Room" everywhere).
- One table label rule (`tableDisplayName`).
- Shift handover and demand advisor count real seats.
- Tournament "remaining" uses one status list in code and in the database.
- Table hours and cash players count games and desk seatings, not only timed sessions.
- TD Chips separates Bagged from Not Seated.
- One wait estimate on the player page, TV board and desk (`live_wait_minutes`).
- Docs open to every role, Downloads to floor and dualrate; the PIN gate reports wrong PIN, rate limit and fault correctly (commander-shared #114).
- No em dashes in product copy.
- Database (via the Club Arena migration window): audit actor names, closed games free their table with a `closed_at` constraint, `update_tournament_stats` counts every live entry.

Law test: `tests/unit/pageAudit20261208.law.test.js`.
