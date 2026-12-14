# Loyalty mechanics (2026-12-14)

Phase 3 of the Membership Plans & Earned Rewards programme. Stacked on the
membership lifecycle change (#617).

Every bonus is a row in `commander_reward_point_adjustments` with an `auto:`
source key (unique per club), so the existing rewards evaluation counts it,
each one is visible in the member's history, and it is paid once however many
times the award runs.

- Bonus point windows (`promo_schedule`): weekday and local time windows with a
  multiplier; the active play time inside a window earns the extra points when
  the session ends. Windows cannot overlap.
- Game and stakes multipliers (`game_multipliers`): the highest matching rule
  for the table the session ended on.
- Play streak, referral and birthday bonuses. A referral pays when the referred
  member buys a first membership; a birthday pays at the first front desk
  check-in within three days of it.
- Spendable rewards store: spending lowers this season's spendable points and
  never the season points that decide tier rank.
- Check My Rewards shows the season countdown, the bonus windows and the bonus
  rules.
- Membership Plans has the loyalty editor; Member Profile has spendable
  points, redeem, referrer and the bonus history.

Awards run on session stop, membership sale and check-in; Close Day sweeps the
day's ended sessions so sessions ended any other way are covered.

Database: `20261214040446_commander_reward_loyalty_mechanics.sql`, proved by
`scripts/ci/test-reward-loyalty.sh`. Helpers: `tests/unit/loyaltyMechanics.test.js`.

Moved to Phase 6: season soft landing and season archives need season-end
snapshots, which arrive with the cached earned-tier snapshot. Sister-club
reciprocity moved to Phase 4 with the other multi-room floor tools.

## Fix: bonus windows use the venue's clock (2026-12-14)

`commander_reward_session_bonus` walked a session's local days with
`generate_series(date, date, interval)`, which Postgres runs as timestamptz in
the server's time zone (UTC on Supabase). A 10:00-11:00 Chicago window was
measured six hours off, so play inside it earned no window bonus. Migration
`20261214043643_commander_reward_session_bonus_window_dates.sql` walks plain
dates instead. The Postgres proof now runs its server in UTC, like production,
which is what exposed it: it had passed on a machine set to Chicago time.
