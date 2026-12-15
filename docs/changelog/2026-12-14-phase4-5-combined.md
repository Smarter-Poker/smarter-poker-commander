# Phases 4 and 5 shipped together (2026-12-14)

The five Phase 4 and 5 builds (floor host alerts and sister clubs, kiosk and
player rewards, staff tools, Responsible Gaming and member texts, reports and
the member event stream) were built in parallel on top of Phase 3 and are
merged here into one change, so they ship under one review and are proved
working together rather than one at a time.

## Wiring between the pieces

- The kiosk rewards view now reads the earned tier through the sister-club
  floor (like Check My Rewards and self check-in), hides next-tier nudges for
  a member under Responsible Gaming suppression, and writes `reward.redeemed`.
- Check My Rewards keeps both the points activity (Phase 4) and the RG
  suppression (Phase 5).
- The bulk bonus writes one `reward.adjustment_created` event per granted
  member, read back by its operation id.
- Automatic session, streak, referral and birthday awards now write
  `reward.adjustment_created` events too, keyed by the adjustment id.

## Proofs

- `scripts/ci/test-rewards-phase4-together.sh` installs every Phase 4
  migration in version order on one database and runs every Phase 4 proof
  against it, then installs them all again.
- Every rewards proof now runs its PostgreSQL server in UTC, like production,
  and includes the bonus-window time zone fix.
- `tests/unit/phase45Wiring.test.js` covers the wiring above.
