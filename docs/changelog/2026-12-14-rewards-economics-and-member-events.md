# 2026-12-14 Rewards economics, anomaly digest, owner digest block and member event stream

Phase 5 of Membership Plans & Earned Rewards, lane P5b.

## What changed

1. **Memberships And Rewards on Reports** (`/commander/reports`, manager only). Active members and monthly-equivalent recurring revenue by plan; grandfathered members (their standing sale was at a lower list price than the plan charges now) against current-price members, with the monthly gap; new signups, renewals, upgrades and lapses in the period; promo code discounts; upgrade credits; points outstanding by earned tier with each tier's comp multiplier and seat-fee discount; points redeemed in the period; comp balance owed; estimated seat-fee discount cost by plan tier (from the tier each table session recorded) and estimated comp multiplier cost by plan tier. A **Liability CSV** key exports the monthly points and comp liability for the period.
   - Route: `pages/api/reports/memberships-rewards.js` (`guardManager`, own room, `format=csv`).
   - Totals computed in the database: `commander_membership_economics(venue, from, to)` and `commander_reward_points_outstanding(venue)`. Lists are read 1,000 rows at a time (`readAllPages`), ceiling 20,000 per source, reported when reached.
2. **Rewards Anomalies card** under the same section: manager bonus grants above 1,000 points or above 5x the room's median grant (when at least 5 grants exist in the 90-day lookback), the same member given two or more status-match floors, and one member in two table sessions at once for more than 2 minutes.
3. **Weekly owner email**: a "Memberships & Rewards" block (new signups, renewals, lapsed, expiring in the next 7 days, tier-ups, promo discounts, upgrade credits, rewards anomalies). A failed read prints Unavailable, never zero. Schedule unchanged.
4. **Member event stream**: new table `commander_member_events` (venue scoped, append-only, RLS on, service_role select/insert only, unique `(venue_id, dedupe_key)`). Events written best effort, never blocking the action:
   - `membership.renewed`, `member.tier_upgraded` (plan upgrade): `pages/api/cashier.js` membership sale.
   - `membership.held`: `pages/api/memberships/lifecycle.js` hold start.
   - `reward.redeemed`: `pages/api/memberships/loyalty.js` store redemption.
   - `reward.adjustment_created`: `pages/api/memberships/reward-adjustments.js`.
   - `member.tier_upgraded` (earned): `syncMemberTierMilestone` in `src/lib/commander/rewardTierEvents.js`, for a milestone recorded in the last 10 minutes.
   - `membership.expired`: detected when the report is read and on the weekly owner run (expiry in the scan window, one event per member and expiry).
   Each write sends a Realtime broadcast on `commander-member-events-<venue>` carrying only sequence numbers and event types. Read API: `GET /api/commander/memberships/events?after=<seq>` (staff who can see member rewards, own room).

## Migration

`supabase/migrations/20261214190538_commander_rewards_economics_and_member_events.sql`. Proof: `scripts/ci/test-rewards-economics.sh` with `tests/fixtures/rewards-economics-proof.sql`, registered in CI.

## Not covered

- Automatic loyalty awards (session, referral, birthday bonuses written by database functions) do not emit `reward.adjustment_created`; only the manager adjustment route does.
- Seat-fee and comp multiplier costs are estimates: neither the applied discount nor the applied multiplier is stored on the row.
