# Floor host alerts, tier badges and sister clubs (2026-12-14)

Phase 4 of the Membership Plans & Earned Rewards programme, stacked on the
loyalty mechanics change.

## VIP arrival and tier-up host alerts

- A member at or above the room's host alert tier who checks in at the front
  desk (`pages/api/members/checkin.js`), or whose tier milestone is first
  recorded (check-in, session stop, rewards view, manager adjustment, self
  check-in), raises one alert naming the player, the tier and the perks that
  apply (seat discount, priority waitlist, comp multiplier).
- One alert per member, business day (venue time zone and rollover hour) and
  kind: the unique index on `commander_host_alerts` is the deduplication.
- Delivery reuses the room's staff alert path: the Host Alerts bar sits beside
  the global Floor Call bar in `CommanderLayout` and on the Waitlist Desk, for
  owner, manager, admin, dualrate, floor and brush; staff phones registered for
  Floor Call alerts that are clocked in get a web push through the floor-call
  sender, recipient and quiet-hours rules. Acknowledge clears it everywhere.
- Threshold: `desk_customization.tc_config.vip_host_alert_tier` (a tier or
  `off`); unset means the program's top tier. Managers set it on Membership
  Plans (Host Alerts). Nothing is raised when rewards are off.

## Earned-tier badges

- A compact badge in the room's own tier label and colour beside players on
  the Waitlist Desk and on the table tablets. The desk asks
  `/api/commander/members/earned-tiers` once per refresh; the tablet feed
  (`dealer/tablet-data`) carries the badge for staff and paired devices only,
  never on the public view. Both use one `commander_member_earned_tiers` call.
  Nothing renders when rewards are off or the player is on the base tier.

## Sister-club reciprocity

- Owners opt in on Membership Plans (Sister Clubs) by club ID; a link counts
  only when both owners have added each other (`desk_customization.reward_reciprocity`,
  written with `patchDeskKeyIfUnchanged`). The other room sees it as an invite.
- For a mutual link, the member's earned tier at the sister room (matched by
  the linked user account) is a minimum here: it raises the displayed tier and
  the perks resolved by `resolveEffectiveMemberPerks`, using this room's own
  label, colour and perks, capped at this room's tier count. It never lowers a
  tier, and does nothing when either program is off. The SQL evaluation is
  unchanged (`src/lib/commander/sisterClubs.js` applies the floor after it).

Database: `20261214133941_commander_floor_host_alerts_and_tier_badges.sql`,
proved by `scripts/ci/test-floor-host-alerts.sh`. Tests:
`tests/unit/floorHostRewards.test.js`.
