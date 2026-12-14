# 2026-12-14 - Tournament rehearsal (Phase 3)

## What it is
A practice tournament now plays itself start to finish through the real
tournament code, and checks every number at each step.

1. **One-day paid event** (`tests/unit/tournamentRehearsal.test.js`): 9 players
   register at the cage, seats drawn, clock started, a 10th late-registers, one
   rebuy and two add-ons (each charge also double-tapped), the cage
   reconciliation balances, players bust to a winner, the 50/30/20 payouts sum to
   the pool, the cage pays each winner once, and closeout shows nothing over or short.
2. **Two-flight event**: Day 1A and Day 1B each register 6, bust 2, enter chip
   counts and bag and tag; both merge into Day 2 with all 240,000 chips, every
   survivor seated once, and pressing Merge again changes nothing.
3. **Live check** (`tests/e2e/tournament-sandbox-probe.spec.ts`): signs into the
   production sandbox room and confirms the tournament screens, the tournament
   list, the template library and the tool switches load. It writes nothing.

Both run nightly at 03:17 Chicago in `.github/workflows/tournament-rehearsal.yml`
(with a Run workflow button). A failure opens one issue labelled
`tournament-rehearsal` that closes itself when a later run passes. The
rehearsal also runs with the unit suite on every change.

## Bug it found and fixed
A rebuy or add-on that was double-tapped, or resent by a dropped connection,
answered "Maximum Rebuys Reached" / "Already Taken Their Add-On" even though the
first charge went through, so the cashier saw an error for a sale that had
succeeded. The routes now recognise a repeated request by its idempotency key
(`src/lib/commander/tournamentChargeReplay.js`) and return the original result.
Nothing is ever charged twice.
