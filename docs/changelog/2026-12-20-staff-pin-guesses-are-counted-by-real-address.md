# Staff PIN guesses are counted by the real network address (2026-12-20)

## What was wrong

`/api/staff/verify-pin` counts attempts per network address (5 a minute for a
browser it cannot place, 60 a minute as a ceiling for enrolled terminals)
before it checks a PIN. It took the address from the leftmost
`X-Forwarded-For` value. The caller writes that value, so sending a different
one on each request gave each request its own counter and the per-address
count never refused anybody.

Fifteen other routes carried the same private one-liner for their own
per-address counts or matches: `check-subscription`, `create-subscription`,
`leads`, `my-commander-accounts`, `onboarding/request`, `notifications/send`,
`kiosk/buy-time`, `kiosk/rewards`, `comps/kiosk-redeem`, `checkin/self`,
`squads/join/[code]`, `memberships/public-rewards`, `public/member-prefill`,
the `time-clock` PIN burst count, and `displays/pair` (the same-network match
that decides which unclaimed TVs a staff member is shown).

## What already protected the PIN

The number of WRONG PINs a room allows was never keyed on the address. It is
counted in Postgres (`fn_rate_limit_hit` / `fn_rate_limit_blocked`, table
`commander_rate_limits`) per venue for callers the route cannot place (6 in 10
minutes, 15 in an hour, 30 in a day) and per enrolled device or signed staff
session otherwise (`src/lib/commander/pinGuessBudget.js`). That count survives
a new server instance and cannot be reset with a header, cookie or token. So
the dodge removed the per-address burst limit only; the venue budget still
stopped sustained guessing.

## Cause, and how it got in

Each route wrote its own `x-forwarded-for.split(',')[0]` before the limiter had
a rule for the address. PR #790 fixed the rule (x-real-ip, else the rightmost
forwarded hop, else the socket) inside `src/lib/apiRateLimit.js` as a private
function, so no route could use it and the copies stayed.

## Fix

The rule moved, unchanged, to `src/lib/trustedClientAddress.js`. The limiter
imports it and every route above imports it. `commander/verify-sms`, which had
its own correct copy, now imports it too. It is a separate file rather than an
export of the limiter because several hundred route tests replace the limiter
module with a two-key fake.

## Not changed

Five files read the raw header only to record an address on an audit row
(`qr-scan`, `analytics/churn-outreach`, `compliance/lawful-erasure`,
`admin/owner-staff-pin`, `src/lib/commander/exportPermissions.js`) and the
vendored `audit.js` does the same. They refuse nothing by it. The recorded
address can still be a caller-typed value; changing it means the vendored
audit file upstream first.

`time-clock`'s per-address PIN burst count still lets the request through when
the counter cannot be read. The wrong-PIN budget behind it (`openPinGate`)
refuses in that case.

## Pinned by

`tests/unit/staffPinGuessesAreCountedByRealAddress.law.test.js`
