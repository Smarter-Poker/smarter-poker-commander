# Wrong Home Games join codes are counted in the database (2026-12-21)

- Could happen: `/api/home-games/join/[code]` tells a caller whether a
  6-character club code exists. Its only count was the in-memory limiter (120
  lookups or 30 joins a minute per server instance), which starts at zero on
  every new instance, so codes could be guessed past the cap.
- How it got in: the route was given the generic read and write caps like every
  other route; nothing treated a wrong code as a failed guess.
- Now: a well-formed code that matches no active club is counted with the
  counter the staff PIN budget uses (`fn_rate_limit_hit` /
  `fn_rate_limit_blocked`). No schema change.
  - Signed-out lookups (GET): per address the platform saw.
  - Signed-in joins (POST): per verified account. Every first-party join is
    relayed by the World Hub from its own servers, so an address count on POST
    would let one person lock everybody's joins.
  - Cap: 30 wrong codes in 10 minutes (15 minute lock), 200 in a day (12 hour
    lock). An honest person mistypes a handful.
  - Over the cap: 429, the route's `{ error }` shape, `Retry-After`; right
    codes are refused too while locked.
  - A found club is never counted. A counter that cannot be read answers 503.
- Files: `src/lib/home-games/joinCodeGuessBudget.js`,
  `pages/api/home-games/join/[code].js`.
- Guard: `tests/unit/homeGamesJoinCodeGuesses.law.test.js` (15 cases).
- Still open (World Hub): its relay for this route sends no player address, so
  a signed-out guesser who goes through the Hub is counted on the Hub's own
  outbound addresses, not on theirs.
