# Kiosk and player rewards (2026-12-14)

Phase 4 of the Membership Plans & Earned Rewards programme. Stacked on the
loyalty mechanics change.

- Points activity: after the existing card or account check, Check My Rewards
  and the kiosk rewards view list the player's recent play sessions (date,
  hours), tournament entries, bonus points (automatic bonuses included) and
  rewards store redemptions. Bonuses are labelled by their source only; the
  free-text reason (a referral reason names the referred member) and staff
  names never reach the player. `src/lib/commander/playerRewardActivity.js`.
- Kiosk rewards view (`KioskRewardsPanel`), opened from Redeem Points or from
  Check Balances (no second scan): the public reward ladder, then the
  player's tier, store and activity after a card scan. `POST
  /api/commander/kiosk/rewards` needs the paired kiosk session and the
  player's own card on every call.
- Offline ladder: the kiosk keeps the venue's public ladder in localStorage
  (`commander_kiosk_ladder_v1:<venue>`, timestamped, a week at most) and shows
  it with an Offline · Last Updated line when the ladder cannot be fetched.
- Perk vouchers: with the rewards store on, a verified player redeems an item
  at the kiosk through `commander_reward_kiosk_redeem` (which calls the
  existing `commander_reward_redeem`: balance, stock, restrictions,
  idempotent operation id) with one kiosk redemption per member every 10
  minutes. The voucher prints through the kiosk's existing print path and
  carries the existing signed receipt token (new kind `perk`). Verify Receipt
  shows it in points, and desk staff mark it used once
  (`commander_reward_voucher_honor`); a used voucher no longer verifies.
- English/Spanish: a player dictionary (`playerRewardsI18n.js`) and an EN/ES
  toggle on Check My Rewards and the kiosk rewards view, remembered under the
  player language key. Staff language is never read.

Database: `20261214134001_commander_reward_kiosk_vouchers.sql` (redemption
`channel`, `fulfilled_at`, `fulfilled_by`; the two functions above), proved by
`scripts/ci/test-reward-kiosk-vouchers.sh`. Tests:
`tests/unit/playerRewardsKiosk.test.js`.
