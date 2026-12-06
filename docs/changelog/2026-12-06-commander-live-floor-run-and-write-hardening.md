# 2026-12-06 Live floor run on an isolated venue + write hardening (Phase 2)

## Method
A hidden QA venue (inactive, absent from every public listing) and one PIN
staff login were created in production, and every main flow was driven through
the real APIs with the database read back after each step: tables, open game,
waitlist add/call/seat/pass, player self-service, floor calls, dealers and
push string, members, seat time (add/pause/resume/meal/pay/stop), cashier
buy-in/cash-out/void, Title 31 tracker, high hands, jackpot ledger, chip boxes,
cage fills, vault, TV takeover, a tournament from registration to completion,
shift handover, Close Day and the day-close record.

Confirmed working live after #228: time-billing Stop, Close Day ending
sessions and clearing the waitlist, cage/vault/shift audit rows.

## Defects found by running it (all fixed here)
1. **Activity log dead since February.** `commander_activity_log`,
   `commander_player_reputation` and `commander_seat_preferences` declared
   `venue_id` as uuid; venue ids are integers, so every write and filtered read
   failed. Migration converts the columns (no rows deleted).
2. **Kiosk hid every tournament open for registration** (filtered on
   `registering`; the database stores `registration`) and **blocked all late
   registration** (trusted `late_reg_open`, a column nothing maintains). Now
   uses the same play-level cutoff as the staff route.
3. **Must-Move Decline never found a player** (looked for seats `seated`;
   stored as `occupied`).
4. **Group dashboard missed tournaments** in `registration` / `final_table`.
5. **High hand verify/pay never set `status` or `verified`**; the row stayed
   `pending` forever for any reader of those columns. An unrecognized hand
   rank returned 500 instead of 400.
6. **Single tournament payout refused walk-in players** (required `player_id`
   although `entry_id` identifies the entry).
7. **Close Day left dealers "dealing"** with open-ended downs and left seats
   on closed games `occupied`.
8. **87 writes whose result was never read.** supabase-js returns `{ error }`
   rather than throwing, so a rejected write was invisible.
9. **Waitlist self-service was authorized by the entry id alone**, and public
   feeds publish entry ids: anyone could pass or check in another player's
   spot. Actions now require an HMAC capability carried by the holder's own
   link (`?k=`); the public venue feed returns a one-way key instead of the id.
10. `log_audit_event()` defaulted to a category the CHECK rejects; it now maps
    unknown categories to `admin` and keeps the label in metadata.
11. Malformed session id on time-billing routes returned 500; now 400.

## Permanent hardening
- `src/lib/commander/writeGuard.js` + `tests/unit/noUnreadWriteResult.law.test.js`:
  no awaited write may discard its result; failures are logged and recorded in
  `commander_system_log` (`write_failed`).
- `tests/unit/checkConstraintValues.law.test.js` now also covers the read side:
  no filter may name a value the database never stores (26 dead values removed).
- Waitlist capability law (same test file as the write law).
- Schema manifest updated (venue_id types, four ledger tables).

## Known and NOT fixed here
- No Commander table is in the Supabase Realtime publication, so every
  `postgres_changes` subscription is inert and screens refresh on their polling
  fallback only. Needs a server-side broadcast design; tracked as the next item.
- `commander_seats` is readable by any signed-in account (full names, buy-ins).
  The narrowing migration is written but was not applied: the database tool's
  confirmation prompt went unanswered.

## Follow-up (same day, after #230 went live)
Re-running the room on the new build, the write guard recorded its first
hidden failure within minutes: Must-Move Decline's audit insert had no
`action_category` (NOT NULL), so no decline was ever audited; the table rule
tags audit had the same gap. Both fixed, and a law now requires every direct
audit insert to name its category. Must-Move Decline's queue helper also
filtered seat rows on `seated` in JavaScript (stored value: `occupied`), so it
still resolved no player after the query fix; corrected with a unit test on
real-shaped rows.
