# Earned rewards staff tools (2026-12-14)

Phase 4 of the Membership Plans & Earned Rewards programme. Stacked on the
loyalty mechanics change.

- Members directory: an Earned Tier filter (each tier by the club's own name,
  plus Almost Next Tier, within 2 hours of play of the next tier). The filter
  is one SQL call per page (`commander_members_by_earned_tier`) that returns
  member rows, so search, status, sort and paging chain onto it as before.
- Export CSV adds Earned Tier and Reward Points when the club runs a rewards
  program, read in one venue-wide call (`commander_venue_member_earned_tiers`),
  never one request per member.
- Grant Bonus Points (managers, under More Tools): the same points and reason
  to every filtered member, at most 500 at a time. One `manager_bonus`
  adjustment per member, with the manager's id and name, keyed by a request id
  so a retry never pays twice; banned and self-excluded members are skipped.
  Audited as `rewards_bulk_bonus`.
- Player Persona in the rewards setup (Membership Plans and Register): sliders
  for hours per week and tournaments per month show which tier that player
  reaches and in how many weeks, on the rules being edited, before saving. A
  season reset caps what one season can reach.
- Member Import: one-click presets for PokerAtlas, TableCaptain and Bravo
  (name, phone, email, member number, membership tier and status, expiration
  date, starting reward points). A file from one of them picks its preset on
  upload. Common competitor status words (Inactive, Lapsed, On Hold, Barred and
  the like) map onto ours; anything else is still refused. Starting points
  still import as a `csv_import` adjustment.
- Rewards rules history: every save of the rewards rules or the loyalty
  settings records the row it replaced, the fields that changed and who
  changed them (a trigger, so no save path can skip it). The last 50 per club
  are kept. Membership Plans has a History drawer; a manager can restore the
  values from before any change, under the same revision check as Save, and
  the restore is recorded as a new version.

Database: `20261214184912_commander_reward_staff_tools.sql`, proved by
`scripts/ci/test-reward-staff-tools.sh` (`tests/fixtures/reward-staff-tools-proof.sql`).
Routes: `pages/api/memberships/member-tiers.js`,
`pages/api/memberships/reward-rule-history.js`. Tests:
`tests/unit/earnedRewardsStaffTools.test.js`.
