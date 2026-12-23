# 2026-12-22: Home Games escrow is gone again, and category stars are saved

**Escrow, what was wrong.** The owner removed it on 2026-04-21: Home Games
has nothing to do with real-money transactions. This repository was extracted
with the routes still in it, and on 2026-07-25 their missing table was
recreated as a wiring fix, which made card charging possible again. The table
has never held a row.

**Fix.** The five `/api/escrow` routes and the Stripe webhook branches that
served them are deleted. Venue subscriptions and private table bookings are
unchanged.

**Guard.** `tests/unit/homeGamesNoRealMoney.law.test.js`.

**Reviews, what was wrong.** Three category stars had no columns. The route
writes with the service role, which skips row security, and asked only for a
yes reply: a game could be reviewed before it was played, by its own host, or
by somebody the host never checked in.

**Fix.** The stars are stored (Club Arena `20261223000714`) and returned. The
game must be finished and hosted by somebody else. Where the host checked
players in, only they can review.

**Guard.** `tests/unit/homeGameReviews.test.js`.
