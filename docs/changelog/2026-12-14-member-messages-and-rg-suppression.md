# Member texts and Responsible Gaming suppression (2026-12-14)

Phase 5 of the Membership Plans & Earned Rewards programme (messaging and
safety lane). Stacked on the loyalty mechanics change.

## Responsible Gaming auto-suppression

`src/lib/commander/rgSuppression.js` is the one answer to "may this member be
encouraged to play more?". Suppressed when the member has an active
self-exclusion or cool-off in this room (`commander_self_exclusions`, through
`checkPlayerSelfExclusion`, which also reads the `[SELF_EXCLUSION:...]` note
tag), a status of suspended, banned, excluded or self_excluded, or an enabled
voluntary limit (`commander_spending_limits`: any spending, loss, session or
time limit above zero, or cooling-off). Any failed read suppresses.

A suppressed member keeps their own tier, points, hours and current perk, and
loses every nudge: next tier, points and hours to it, promo multiplier,
tier-up celebration, and (Check My Rewards) bonus windows, game multipliers,
streak/referral/birthday prompts and the season countdown. Applied on:

- Kiosk account (`pages/api/kiosk/account.js`)
- Kiosk/phone check-in (`pages/api/checkin/self.js`)
- Check My Rewards (`pages/api/memberships/public-rewards.js` and the page)
- Player portal room cards (`pages/api/player/my-promos-comps.js`, `my-promos.js`)

The TV ladder carries no member, so it is unchanged. There is no separate RG
flag table in the schema; the guard covers every RG record that exists.

## Automated member texts

`src/lib/commander/memberMessages.js`: almost next tier (within the room's gap,
2 hours by default), tier-up congratulations (tier events in the last 72 hours
for members who played in the last 48), and membership expiring at 7, 3 and 1
days and once in the grace window (`tc_config.membership_grace_hours`).

Each text needs: the room switched it on (off by default, manager only), not
quiet hours (21:00-10:00 room time by default), a phone on file, the RG guard,
promotions not turned off by a linked account (reward texts), a claim through
`commander_member_message_claim` (never the same text twice; at most one text
per member inside the cooldown, 24 hours by default; passing failures retry at
most three times), and the existing SMS guard (STOP replies, carrier
suppression, room SMS switch, destination, rate limits). One text per member
per run, most urgent first; at most 50 per room per run.

The shared sender gained `sendMemberMessageSms` beside the invite sender. It
uses the same guards but its own platform-wide ceiling
(`member-message-sms:global:hour`, 200) instead of the OTP/MFA ceiling, so a
reminder run can never starve verification codes.

Settings: Membership Plans > Member Texts (managers), stored in
`desk_customization.tc_config.member_messages`, API
`pages/api/memberships/member-messages.js`.

Database: `20261214052317_commander_member_message_log.sql` (send log and claim
RPC, service role only), proved by `scripts/ci/test-member-messages.sh`.

## Schedule: what the World Hub needs (not done here)

Commander route: `POST https://commander.smarter.poker/api/internal/member-messages`
with `X-Relay-Ticket` minted by `mintRelayTicket(SUPABASE_JWT_SECRET,
'commander-member-messages', payload)` and body `{ "payload": "" }`. Runs are
recorded in `cron_execution_log` as `/commander/internal/member-messages`.

In `Smarter-Poker/Smarter-Poker-World-Hub`:

1. Add `pages/api/internal/commander-member-messages.js`, a copy of
   `pages/api/internal/commander-floor-call-alerts.js` with
   `RELAY_PURPOSE = 'commander-member-messages'` and
   `COMMANDER_MEMBER_MESSAGES_URL || 'https://commander.smarter.poker/api/internal/member-messages'`.
2. Add to `scripts/openclaw-cron-dispatcher.py`, beside the floor call alerts
   entry:

   ```python
   # Club Commander member texts (2026-12-14): almost next tier, tier up and
   # membership expiring reminders, for rooms that switched them on. Hourly at
   # :37 (off the quarter hours, clear of the :50-:03 break). Hub relay with a
   # SUPABASE_JWT_SECRET relay ticket; Commander never sends a text twice.
   ('/api/internal/commander-member-messages',     dict(minute=37)),
   ```
3. Deploy the dispatcher with `bash scripts/deploy-openclaw.sh` and watch one
   fire.

Quiet hours are checked per room at run time, so an hourly schedule is enough.
