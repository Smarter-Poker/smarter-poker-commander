# A proven caller is counted by who they are, not by the venue's address (2026-12-21)

- Seen: "Too Many Requests" on a staff screen that was inside its own cap, when
  several signed-in screens at one card room were busy in the same minute.
- Why: `src/lib/apiRateLimit.js` counted any request with a Bearer header by
  token plus an address ceiling of four caps. `commanderFetch` sends the Bearer
  token together with the signed `x-staff-session` for every login that has a
  platform sign-in, so a venue's whole staff (one network address) shared that
  ceiling. Only PIN-only terminals had a counter of their own.
- How it got in: the ceiling exists because a Bearer value was never checked.
  The Bearer branch ran first, so the signed staff session on the same request
  was never looked at, and the token's own signature was never verified.
- Now, in order: a staff session this server signed is counted by its staff row
  (or the owner's account) alone, with or without a Bearer; a Bearer token that
  verifies (ES256 against the project's published keys, loaded in the
  background at most once a minute and never on the request; or HS256 with
  `SUPABASE_JWT_SECRET`), is unexpired, has the role `authenticated` and a UUID
  `sub` is counted by that account alone; every other caller is counted exactly
  as before.
- Also closed: a counter is only named by a staff key made of letters, digits,
  `-` and `_`. The signed string joins fields with `|`, so a key holding `|`
  could be a second reading of one signature and so a second counter.
- The key set address comes from `NEXT_PUBLIC_SUPABASE_URL`; no project is
  written in the limiter. Routes import nothing new.
- Guard: `tests/unit/verifiedCallersAreCountedByWho.law.test.js` (22 cases).
