# 2026-12-21: Home Games join-code guesses are counted on the real caller

**What was wrong.** Since #797 wrong join codes are counted per address in Postgres. smarter.poker relays the lookup to this site, so every relayed lookup arrived from smarter.poker's own address: 30 wrong codes from anyone on smarter.poker would lock the lookup for everyone using it for 15 minutes. Signed-in people were counted by address on lookups too, although the route knows who they are.

**Fix.** A signed-in lookup is counted by account. A signed-out lookup relayed by smarter.poker carries the caller's address signed by the World Hub (`x-sp-relay-client`, HMAC keyed from `SUPABASE_JWT_SECRET` under its own label, bound to the code and a 60-second window; the same pattern as the login-bridge probe ticket). A missing, stale, forged or other-code signature falls back to the address this site sees, so a guess is never let through uncounted.

**Guard.** `tests/unit/homeGamesRelayedGuesses.law.test.js` (8 tests; 3 fail on the old route), with a fixed signing vector the World Hub's copy (`src/lib/commander/relayClientAddress.mjs`) must reproduce.
