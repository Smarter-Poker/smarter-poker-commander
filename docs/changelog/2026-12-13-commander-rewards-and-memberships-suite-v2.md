# 2026-12-13 — Commander Earned Venue Rewards & Membership Plans Enhancement Suite (v2)

## Summary
- **Database (`20261213110000_commander_rewards_engine_v2_and_plans_hardening.sql`)**:
  - Extended `commander_venue_reward_rules` with 3-5 tier selection (`tier_count`, `tier5_*`), `#SMARTERDESIGN` per-tier accent colors, structured automated perks (`*_comp_multiplier`, `*_seat_discount_pct`, `*_priority_waitlist`), selectable reset cadences (`lifetime | annual | quarterly | monthly`), tournament entry points (`points_per_tournament`), promo multiplier (`promo_multiplier`, `promo_multiplier_label`), and opt-in public directory publishing (`publish_on_public_page`).
  - Extended `commander_membership_plans` with price-change grandfathering (`price_change_policy`) and immutable `price_history` tracking.
  - Added RLS-protected, `service_role`-only tables `commander_reward_point_adjustments` (Manager Bonus Points, VIP Status Match, CSV Import starting points) and `commander_reward_tier_events` (deduplicated tier-up milestone celebrations).
  - Upgraded `public.commander_member_play_rewards(bigint, uuid)` and added `public.commander_venue_rewards_summary(bigint, jsonb)` for live tier distribution, "Almost Next Tier" retention alerts, and dry-run threshold impact previews.
- **Automated Tier Perks & Runtime Wiring**:
  - Wired non-stacking `comp_multiplier`, `seat_fee_discount_pct`, and `priority_waitlist` resolution (`src/lib/commander/rewardTierEvents.js`) into `compRateEarning.js`, `pages/api/time-billing/sessions/index.js`, and `pages/api/waitlist/index.js`.
  - Added full audit logging (`commander_audit_logs` + `commander_activity_log`) across `pages/api/membership-plans.js`, `pages/api/memberships/rewards.js`, and `pages/api/memberships/reward-adjustments.js`.
  - Added Paid Memberships opt-in + Day-1 plan seeding during account setup (`pages/commander/register.js`, `pages/api/create-subscription.js`, `SettingsBillingPanel.jsx`, `pages/api/settings.js`).
  - Added `starting_reward_points` CSV import support writing auditable `csv_import` rows into `commander_reward_point_adjustments`.
- **Player, Kiosk, TV, Print & QR Surfaces**:
  - Replaced the decorative hash grid in `pages/commander/membership-plans.js` (`buildSelfRenewalQrCells`) with real ISO QR generation via `qrcode` plus Download QR PNG and Print Counter Tent actions.
  - Aligned `KioskAccountPanel.jsx`, `my-promos.js`, `LoyaltyWalletPassCard.jsx`, `PrintMemberCardModal.jsx`, `memberCardPrint.js`, and `pages/commander/members/[id].js` to omit unconfigured rewards and sync custom tier names/colors/perks when enabled.
  - Added 1-click Printable Lobby Poster, live Threshold Impact Preview, Tier Distribution & Almost-Next-Tier Alerts, Disable Warning, PIN-verified Bonus Points / VIP Status Match, Tier-Up Celebration Banners on Check-In and Member Profile, Automatic TV Display Rewards Ladder slides (`displays/promotions` & `displays/combined`), public Self-Service "Check My Rewards" page (`/commander/rewards/[venueId]`), and rate-limited zero-PII public venue offerings endpoint (`/api/commander/public/venue-offerings`).
- **First-Load JS Bundle Hygiene**:
  - Split `src/lib/commander/earnedRewardBoundary.js` out of `venueRewards.js` and switched `venueRewards.js` and `VenueRewardsModals.jsx` to lightweight `sdPaletteRuntime`, cutting `/commander/cashier` by `-2.80 kB` (`4.22 kB` headroom).
  - Split lightweight `src/lib/commander/floorAttentionConfig.js` out of `floorAttention.js` so `/commander/settings` no longer pulls the 42 KB Needs Attention evaluator onto first load, cutting `/commander/settings` by `-6.09 kB` (`225.73 kB -> 219.64 kB`, `6.01 kB` headroom). Zero budget increases required.
