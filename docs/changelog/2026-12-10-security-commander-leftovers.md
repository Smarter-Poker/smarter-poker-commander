# Security Leftovers: Every Open Item Re-Checked On Main (2026-12-10)

Branch `claude/security-commander-leftovers-2026-12-10`, from `origin/main`
2282483 (after #309). Source and tests only: no migration, nothing applied to
production, no deploy. Read-only catalog queries were used to confirm column
types and CHECK constraints (`commander_venue_posts`, `commander_venue_photos`,
`commander_home_games`, `commander_home_groups`, `commander_system_log`,
`commander_members`, `commander_table_ratings`).

## How The List Was Built

Every "Left", "Confirmed, Not Fixed" and "Open, not fixed" section of
`docs/changelog/2026-12-08-*.md` and `docs/changelog/2026-12-10-security-*.md`
(lanes CMD-A to CMD-J, including the CMD-H per-file table's Low notes), each
item re-read on current `main`. CMD-J's table (items 1 to 50) was the starting
point; the 2026-12-08 and wave 2 lists were checked line by line as well.

## Closed Before This Lane (Code On Main Shows It)

| Item | Where it was closed |
|---|---|
| Tournament clock `?include=chips` full names | alias unless staff or paired device (`clock.js:573-590`) |
| `shift-handoff` `incoming_staff_id` without PIN | only the session's own id (`shift-handoff.js:440`) |
| `cashier.js` POST `session_id` from another room | bound and room-checked (`cashier.js:405-472`) |
| `sessions/[id]/checkout` frees seats by player id in any room | room's games only (`checkout.js:107-143`) |
| `displays/[deviceId]/content`, heartbeat: guessable device id | staff session or device credential decides |
| `verify-sms` `valid: true` trusted by the client | signed `phone_proof`, checked by registration |
| `onboarding/request` per-instance limit, no length caps | durable `fn_rate_limit_hit`, field bounds |
| `time-billing` `add_time` deduct chosen by request | worked out from stored rows (CMD-C) |
| `ai/recommendations` preferences read without room check | only after the player has activity in the caller's room |
| `squads/[id]/submit` skips exclusion and cap | both applied |
| CMD-J 49 `members/seed-member-data` | the route no longer exists |

## Fixed Here

| # | Source | File | Cause | Fix |
|---|---|---|---|---|
| 1 | CMD-J 48 | `activity.js` | `member_id` stored as sent (another room's member); metadata any size | member must be in the caller's room; metadata a plain object of at most 4,000 bytes |
| 2 | CMD-J 48 | `clock-presets.js` | any staff role created, rewrote and deleted presets | writes need SUPERVISOR_ROLES (the roles Clock Setup opens for); reads unchanged (TVs); name at most 80 |
| 3 | CMD-J 48 | `game-types.js` | PUT stored `is_active` / `sort_order` raw; text unbounded; reorder list unbounded | one rule set (`GAME_TYPE_FIELD_RULES`) on POST and PUT; numbers stored as numbers; reorder at most 200 |
| 4 | CMD-J 48 | `membership-plans.js` | any staff read seeded four plans (a write on a read); text and prices unbounded | only owner, manager, admin seed; name 80, description 500, tier 40, perks 120 each, prices at most 1,000,000 |
| 5 | CMD-J 48 | `venues/[id]/photos.js` | caption and category unbounded | caption 500, category 40 (the CHECK constraint still decides the value) |
| 6 | CMD-J 48 | `venues/[id]/posts.js`, `posts/[postId].js` | public post content unbounded; image and video addresses any scheme; the edit route checked the room against a second, unverified `JSON.parse` of the staff header (law 3.6) and updated / deleted by post id only | `venuePostInput.js`: content 5,000, at most 10 http(s) images, http(s) video; the verified session from `guardManager` decides the room (`denyCrossVenue`); update and delete also filter by the post's room |
| 7 | CMD-H note | `home-games/[id]/posts.js` | image / video addresses any scheme (`javascript:`, `data:`) | http(s) only |
| 8 | CMD-J 48 | `home-games/groups/[id]/subscribe.js` | device token, type, name unbounded | token at most 4,096, type a short word, name 80 |
| 9 | CMD-J 48 | `home-games/groups/index.js`, `home-games/events/index.js`, `home-games/events/[id].js` | every field (text, seats, `settings` JSON) stored at any size and type | `homeGameInput.js` rule sets on group create, event create and event edit; `settings` at most 8,000 bytes; logo must be an http(s) address; `rsvp_closes_at` must parse |
| 10 | CMD-J 48 | `home-games/rsvps/[id].js` | a self RSVP saw the address on `is_confirmed` alone | needs `response === 'yes'` and `is_confirmed` (what approve writes) |
| 11 | CMD-J 48, wave 2 #7 | `leads.js` | in-memory limit only; source / referrer / plan unbounded | durable `fn_rate_limit_hit` per network (20 an hour), fails closed (503); fields bounded |
| 12 | CMD-J 48 | `manage-subscription.js` | a venue `admin` skipped the billing-owner check and opened the owner's Stripe portal | admin goes through the same check (billing owner, owner staff row, or `manage_billing`) |
| 13 | CMD-J 48 | `system-info.js` | `recent_log` was `select('*')` | the four columns the page shows |
| 14 | CMD-J 48 | `table-ratings.js` | scores compared loosely ("abc" passed, NaN stored); text unbounded; `days` not a number threw (500); comments went to a staff session with no room | integer 1 to 5, text bounds, `days` 1 to 365 (default 30), `isSameVenue` for comments, 5,000-row read cap |
| 15 | CMD-J 48 | `members/index.js` | a duplicate answer returned the whole member row (balances, notes, ID data) | id, names, member number and status only (Add Member shows only the message) |
| 16 | CMD-J 48 | `reputation.js` | any staff role read and wrote player reputation | MANAGER_ROLES (the page is manager-only in `roleAccess.js`; a PIN override carries the manager's session) |
| 17 | CMD-J 44 | `tournaments/[id]/seat-draw.js`, `resume-day.js`, `balance-suggest.js` | seat draws used `Math.random` | `secureShuffle` / `securePick` over `crypto.randomInt` |
| 18 | CMD-J 44 | `sessions/[id].js` PATCH | games, buy-in, comps, notes stored as sent | numbers bounded and stored as numbers; notes 2,000 |
| 19 | CMD-J 44 | `time-clock.js` PATCH | a manager could change the times on their own timecard; timestamps any string | owner, or another manager, corrects a manager's own times (force clock-out and notes stay open); times must parse and not be in the future; a shift at most 48 hours; break at most 1,440; notes 1,000 |
| 20 | CMD-J 44 | `tournaments/[id]/merge-flights.js` | online qualifier import had no row cap | at most 2,000 rows |
| 21 | CMD-J 48 | `create-subscription.js` | a dead `findUserByEmail` paged through every account with the service-role key | removed (nothing called it) |

Shared helpers: `src/lib/commander/inputBounds.js` (`fieldsError`,
`isHttpUrl`), `venuePostInput.js`, `homeGameInput.js`, `secureShuffle.js`.

## Tests

- `tests/unit/security-leftovers-routes.test.js` (30): real routes over the
  in-memory database with the real `auth.js`. Run against a copy of
  `origin/main` 2282483 (`CMDJ_PRE=<archive>`): every restricted case failed
  there except two that the old code already refused another way (the
  21st lead from one network hit the 5-a-minute in-memory limit; another
  room's manager editing a post was refused by the header compare that this
  change replaces). Allowed cases pass on both, except the two whose allowed
  behaviour is new (text numbers stored as numbers; `days=abc` answers 200).
- `tests/unit/security-leftovers-helpers.test.js` (15): helper rules and
  source pins for the home-game posts, RSVP address rule, seat draws,
  qualifier cap, system-info columns and registration.

## Headline Fixes Re-Verified On 2282483

- Registration cannot claim an existing room without its signed-in owner:
  `resolveVenueClaim` unchanged since #297; `roomOwnershipAtRegistration` passes.
- Staff PIN guessing is bounded: no PIN path changed in #300 to #309;
  `staffPinGuessing`, `w2c-pin-guess-budget`, `cmda-kiosk-exit-pin-budget` pass.
- Anonymous dealer and tablet feeds leak no names or member numbers:
  `dealer/tablet-data`, `dealer/current`, `checkin/self` unchanged since #279;
  `c2-floor-device-credential`, `c2-self-checkin-credential`,
  `publicLiveFeeds.law`, `w2c-no-anon-fallback.law` pass.

## Today's Merges Read For Auth Gaps (#303, #305, #307, #309)

- #309 waitlist: every staff write keeps `guardWriteStaff` / `guardStaff`,
  `WAITLIST_FLOOR_KEYS` and a room check; the new `waitlist/[id]/retry-text`
  is staff, room-filtered on every read and write, and custom texts need
  `send_notifications`. `waitlist/venue/[venueId]` stays aliases and one-way
  keys; `mobile_access=1` adds game and capacity facts only. The
  `client_entry_id` replay answers only when every detail the caller sent
  matches the stored row. `self-action` `on_my_way` now runs the check-in
  route's extend path (signed link token still required). No gap found.
- #305: `my-commander-accounts` now refuses (503) instead of answering on a
  failed lookup; vendor files pass `check-vendor-upstream-sync` (7 allowed by
  the baseline, no new divergence).
- #307: `tables/index` PATCH reads its write back; role rule unchanged.
- #303: waitlist call metadata and the settings profile flag; no auth change.

## Left (Confirmed, Not Fixed Here)

Product decisions: one SMS number for every room (`webhooks/twilio/inbound`);
dual custody on cancel-before-start refunds; tournament voids on a closed day;
self check-in presence; reads open to every role on the Time Clock and Comps
screens; dealer-tablet role rules (rebuy, add-on, chips, seat, promote,
`session-action` `tournament_chip_update`); cashier self-void; marker credit
limit (needs a stored limit); `home-games/approve-rsvp` past `max_players`
(overbooking may be intended); a "visit" rule for table ratings
(`commander_members` has no account link to check against).

Money or settlement paths that need their own change: idempotency keys on
markers, paid awards, satellite vouchers and cashier transactions (unique
claim columns, migrations); Close Day filing the screen's totals; the opening
bank recorded twice; the buy-in refund found by name (`payout.js:1668`);
`hand-for-hand` / `satellite-tickets` and every `desk_customization` writer
rewriting a whole JSON document from a stale read (needs per-key update
functions); the device credential version in that document (needs a column);
`commander_txn_session_buyin` without `p_venue_id`.

Kept on purpose: `clock` `next_level` from a TV; TV-polled reads
(`announcements`, `displays/index`, `leaderboards/[id]/entries`) without a
per-caller limit; `my-chips` without a ceiling (no stored figure bounds a
stack); `checkin/self` per-instance IP limit (wrong card codes are counted
durably per room). Unverified: hand history depending on `commander_seats`
rows surviving (user rows).

Nothing in this list lives under `vendor/commander-shared`; no upstream change
is needed.

## Deploy Notes

No migration, no environment variable. `fn_rate_limit_hit` already exists.
What a room will notice: dealers, cashiers and security can no longer save
clock presets or open Player Reputation; a manager's own timecard times are
corrected by the owner or another manager; venue admins need `manage_billing`
for the Stripe portal; a floor or dual-rate session opening Membership Plans
in a room with none sees an empty list until a manager opens it.
