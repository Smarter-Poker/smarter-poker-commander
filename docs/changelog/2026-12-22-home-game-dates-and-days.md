# 2026-12-22: home game dates, nights and finished games

**What was wrong.** A group playing three nights was refused ("Typical Day Must
Be At Most 20 Characters"): the nights are stored as full names joined by
commas and the cap was sized for one. A second game on a taken date answered
"Membership Changed During This Request", because every 23505 was read as a
membership race. DELETE on a finished game rewrote it to cancelled, which the
database function refuses but the service role is exempt from the trigger.

**Fix.** The cap is 60 (all seven days are 56). The per-date unique index is
recognised by name and answered `DATE_CONFLICT`; membership wording is kept for
membership constraints. DELETE answers 409 `GAME_ALREADY_FINAL`, and the write
itself is conditional on the game not being final.

**Guard.** `tests/unit/homeGamesHostAudit.test.js`; the raised-code fixture is
brought level with the World Hub's.
