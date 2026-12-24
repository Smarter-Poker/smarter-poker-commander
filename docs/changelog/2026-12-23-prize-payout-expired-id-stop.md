# Prize payouts: the expired-ID stop (2026-12-23)

The expired-ID hard stop on Title 31 cash (2026-12-22, #827) covered the
cashier, tournament and time-billing routes. Promotion prize payouts were left
exempt: they are written by `fn_commander_promo_payout_atomic` and
`cageTags.recordPromoPayout`, which had no override channel. They pay cash from
the cage as a `cash_out` row tagged to the winner's member, so they count toward
that member's Title 31 cash out and now stop the same way.

## What changed

- `src/lib/commander/promoPayoutIdStop.js`: `refusePromoPayoutIfIdExpired`
  judges each named winner paid in cash (expiry read fresh, venue calendar day)
  and answers 409 `ID_EXPIRED_UPDATE_REQUIRED` with the member. It is called
  before dual custody and before any write in:
  - `pages/api/high-hands/[id].js`: high hand pay and close-period award;
  - `pages/api/promotions/[id]/awards.js`: create and pay;
  - `pages/api/promotions/[id]/awards/[awardId].js`: pay;
  - `pages/api/promotions/index.js`: bad beat jackpot, the named loser and
    winner shares.
- Override: `id_expired_override_reason` (3 to 200 characters) and
  `id_override_pin`, a manager's or owner's PIN or staff badge. It is verified
  by `verifyPromoStaffPin`, lifted out of `enforcePromoDualCustody` so one
  verifier (with the PIN guess budget) serves both. The override is audited
  before the write; if it cannot be audited the payout is refused (503).
  Nothing is kept on the member.
- The stop never refuses a payout already in the cage (`recordedKey`, as on the
  cashier).
- Screens: `PromoIdExpiredModal` (reason, manager PIN or badge scan) through one
  hook, `usePromoIdExpiredStop`, on every payout: High Hands (pay and close
  period), Promotions (award pay, splash pot, bad beat jackpot, high hand),
  Drawing winner pay and Promotions Now. The same payout (same Idempotency-Key)
  is sent once more with the override; a following dual-custody prompt carries
  it.

## Found and fixed on the way

- `awards/[awardId].js` paid a cash award with no cage row when the promotion
  lookup failed (it set "no cage row" and carried on), so the drawer and Title
  31 never saw that cash. It now refuses (503, try again). Whether an award
  pays cage cash is one function, `awardPaysCageCash`, used by both award
  routes for the cage row and for the stop.

## Not covered, and why

- The bad beat jackpot screen sends the loser and winner by name only, so no
  member is named for the stop or for the ledger tag. The jackpot's cage row
  is one untagged row for the whole payout. Tagging it by recipient is a
  separate change to the drawer rows.

## Tests

`tests/unit/promoPayoutIdStop.test.js` (13, real routes, real staff PIN
check): each route stops an expired member and pays nothing; a manager PIN with
a reason pays once and is audited; no PIN, a wrong PIN or a cashier PIN is
refused; an override the audit cannot record is refused; a current ID and a
non-cash prize pay as before; a payout already in the cage is never refused;
each route stops before dual custody and before its first write.
`expiredIdStop.law.test.js` now requires the four routes (the exemption list is
down to enrollment). `tests/e2e/promo-id-expired.spec.ts` (required browser
list): refused, dialog, override, the same payout sent once more with both
fields.

## First-load budget (same change)

CI measured `/commander/dashboard` at 152.79 kB first load, 0.02 kB over its
152.78 kB limit. The page is not changed here. Every staff page carries
webpack's map of on-demand chunks, and the new `PromoIdExpiredModal` chunk adds
an entry to it. Budget 145.5 -> 145.8. The 2026-12-22 settings raise gave the
staff route registry as its reason; that was wrong (the registry is in no
bundle), and its note in `first-load-budget.json` now names the chunk map.
