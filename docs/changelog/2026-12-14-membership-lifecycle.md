# Membership lifecycle (2026-12-14)

Phase 2 of the Membership Plans & Earned Rewards Phase 3 programme.

- Early renewal keeps the days left: renewing the same plan before it ends
  starts the new term at the current expiry.
- Changing plans credits the unused part of the paid term that set the current
  expiry, at the price actually paid. Applied only when the desk sends
  `apply_credit` from a quote, so a desk on the older screen keeps selling plan
  changes at list price.
- Membership promo codes (percent off, amount off, fixed price; plan lock,
  first membership only, total and per-member caps, date window). A void
  releases the redemption.
- Membership hold (vacation freeze): 1 to 90 days, at most 90 held days in any
  365, one open hold at a time; ending early hands the unused whole days back.
- Guest passes: the plan's monthly allowance, counted per calendar month in the
  club's time zone.
- Grace period: 0, 24, 48 or 72 hours set on Membership Plans. Inside it the
  paid plan perks (seat discount, comp rate, priority waitlist) keep applying
  through `resolveEffectiveMemberPerks`.
- Membership Plans shows an Expiring Soon list (next 7 days and in grace) and
  manages promo codes; Member Profile has the hold and guest pass panel; the
  cashier shows the quote breakdown and takes a promo code.

Database: `20261214033649_commander_membership_lifecycle.sql`, proved by
`scripts/ci/test-membership-lifecycle.sh` (CI postgres job). Helpers and wiring:
`tests/unit/membershipLifecycle.test.js`.

Not in this change: automated expiring-soon texts (Phase 5 messaging) and
paying for a renewal by card on a phone (needs the room's own payment account).

## Follow-up from the independent review (same day)

`20261214034243_commander_membership_credit_from_sale.sql`: the plan-change
credit now reads the term from the sale itself (each sale records `term_start`
and `term_days`) instead of the previous plan's current settings, which a
manager edit could change into a full-year credit. Hold and guest pass replays
take a per-operation lock; two active plans on one tier give the smaller guest
pass allowance; the expiring list shows phone numbers only to cashier, floor
and manager roles. Proved by the added case in
`tests/fixtures/membership-lifecycle-proof.sql`.
