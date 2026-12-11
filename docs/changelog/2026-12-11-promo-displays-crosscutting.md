# 2026-12-11 Promotions and Displays, cross-cutting (lane 4)

Branch `claude/promo-displays-crosscutting`.

## 1. Quick Jump dock covered page content

**Wrong.** The Power Host's floating toolbar (Quick Jump, rulebook,
shortcuts, mute; about 290 px wide, bottom-left, desktop only) sat over list
rows and over the third promotion card on most staff pages. The bottom
reserve from 2026-12-07 (`src/lib/commander/quickJumpDock.js`) only clears the
last row of a page; while a page scrolls, whatever passes the corner was
covered.

**Changed.** Fixed in the one shared component, so every staff page gets it:

- The dock rests as one 36 px button in the bottom-left corner (8 px from the
  edge, on the existing bottom offset). It opens to the full toolbar on
  hover, on keyboard focus, or on a first tap; the same button element stays
  mounted, so keyboard focus is never lost while it opens.
- While resting, it steps aside: whenever a visible button, link, field, tab
  or summary lies under its box (checked on scroll, resize, route change and
  every 700 ms), it fades out and lets clicks through
  (`findCoveredControl`, `collapsedRect`). Cmd+K and "?" still work, and
  tabbing to it brings it back.
- The bottom reserve stays, so the last row can still be scrolled clear.
- Phone widths are unchanged: the dock was and is hidden below 768 px.
- Muted audio still shows: the resting button takes the red edge.

**Decision.** Collapse plus step-aside, not reserve alone: a fixed control
over scrolling content always covers something at some scroll position, so
"never covers a control" needs the dock to yield.

**Tests.** `tests/unit/quickJumpDockCollapse.test.js` (geometry, detection,
wiring); `tests/unit/qaWave2H.law.test.js` updated for the spread style;
`tests/e2e/quick-jump-dock.spec.ts` (added to the CI browser shards) loads
promotions, high-hands, comps, displays hub, notifications and
leaderboard-builder on populated fixtures at 1440x1000 and 390x844, scrolls
each to top, middle and bottom, and fails if any visible control shares area
with the dock while it shows; plus hover and focus open the toolbar and Enter
opens the palette.

## 2. Census screenshots taken while pages were still loading

**Changed.** `tests/e2e/staff-headers.spec.ts` now calls `waitForContent`
before each page's full-page capture (unlocked and gated routes): up to 5 s
for network idle, then up to 10 s for every visible `.animate-spin`,
`[aria-busy="true"]` and "Loading..." line to clear. An empty room passes as
soon as its empty state shows (an empty state is not a spinner). A page still
loading at the bound is captured anyway and named in a `still-loading`
annotation: the wait decides when the picture is taken, never whether the
page passes. A total settle budget of 6 minutes keeps the 85-route census
inside its 25-minute test limit even if many pages poll. No assertion was
removed or loosened. `.github/workflows/login-bridge-probe.yml` is unchanged.

## 3. Streaming made honest

**Wrong.** Start Stream only writes a `commander_streams` status row; nothing
sends video, and the confirm said "This Will Immediately End The Live
Broadcast Feed For All Viewers".

**Changed.** `pages/commander/streaming.js`: Start Stream is "Mark Table
Live", Stop Stream is "Mark Table Off Air" (toasts, confirm and errors in the
same words; the confirm says it only updates Commander). Badges read "On Air"
/ "Off Air"; "Live Now" is "On Air Now"; the tile is "Tables On Air". A
visible "Feature Table Tracker" subtitle with one plain line: "The Actual
Stream Runs In OBS Or vMix. Commander Does Not Send Video; ...". The settings
modal labels platforms "Notes Only" and the RTMP field "Note For Your Crew".
The OBS / vMix overlay URL generator is unchanged. Route
`/commander/streaming`, the masthead title "Streaming" and the census entry
are unchanged. The start/stop API messages say "Table Is Already Marked
Live", "Table Is Not Marked Live", "Failed To Mark Table Live/Off Air".
Help rewritten (item 7). Test: `tests/unit/streamingHonest.law.test.js`.

Not done: Spanish dictionary entries for the new strings
(`src/lib/commander/i18n/staff-es.json` is shared by every lane; the new
strings show in English under the Spanish toggle until added).

## 4. Auto-Calculate removes players who no longer qualify

**Column check.** `commander_leaderboard_entries` (schema manifest) has no
JSON or free text column that can mark a row: its text columns are
`player_key` (the identity key), `player_name` and `prize_won`. The parent
`commander_leaderboards.settings` (Json) is an existing column, already
written by Auto-Calculate (`last_calculated_at`).

**Changed.** `src/lib/commander/leaderboardAutoEntries.js` and the calculate
path only of `pages/api/leaderboards/[id]/entries.js`. Every Auto-Calculate
writes `settings.auto_calculated_entries = { <player_key>: { last_updated } }`
for exactly the rows it upserted. On the next run a stored row is deleted
only if its key is in that ledger, the player is not among this run's
qualifying keys, and its `last_updated` still equals the stamp Auto-Calculate
wrote (every manual add, update and +/- adjust writes a fresh
`last_updated`, so a hand-touched row is kept). The delete repeats the
`last_updated` match as a compare-and-delete. Rankings refresh after a
removal. The response adds `entries_removed`; the builder toast reports it.

**Transition.** Boards calculated before this release have no ledger, so the
first recalculation after release deletes nothing and only starts the
ledger. Rows from earlier calculations for players who no longer qualify stay
until staff remove them by hand. From the second recalculation on, only
ledger rows can be removed. If someone saves the board's settings from a
stale copy, the ledger may be stale or missing; the stamp match means that
can only keep rows, never remove a hand row.

Test: `tests/unit/leaderboardAutoRemove.test.js` (real route, in-memory
database: first run deletes nothing; later run removes only the untouched
auto row; edited and hand rows stay; other settings survive).

## 5. Notification to one member

**Finding.** `commander_members` has no profile, user or player account
column (manifest: `id, email, phone, first_name, ...`, no `user_id`,
`profile_id`, `player_id`).
`supabase/migrations/20261207210000_commander_rg_rows_for_room_members.sql`
lines 5-11 state "A room member (commander_members) has no platform
profile". `pages/api/checkin/self.js` and `pages/api/ai/churn-prediction.js`
read `member.user_id`, which the schema does not have (always undefined).
So a member cannot be resolved to a platform account from existing columns.

**Changed.** What is knowable is the member's own roster contact.
`pages/api/notifications/send.js`: the room-roster membership check now
returns the member's `email, phone`; a direct send to a member stores
`metadata.member_id` and `metadata.email` (roster address), and SMS goes to
the typed phone, else the roster phone. Email to a member now reaches the
roster address instead of failing "No Email Address Available"; retries reuse
the stored address. Caller metadata still cannot set `email` or `phone`.

**Not possible without a schema change.** Push and in-app to a member: web
push subscriptions are keyed by platform user, and the player app reads
notifications by profile id. A member with no linked account cannot receive
either. Needed: a column linking `commander_members` to `profiles` (for
example `commander_members.user_id uuid references profiles`), or a link
table. Test: `tests/unit/notificationMemberContact.test.js`.

## 6. Database questions (repository only)

(a) `commander_progressive_jackpots.status` and `'closed'`: not proven either
way. No migration or fixture defines the table or a CHECK on it.
`scripts/ci/commander-check-constraints.json` (generated 2026-12-06 from the
live `pg_constraint`, enum-style IN-list checks only, line 5) has no entry
for the table, which is evidence that no IN-list CHECK existed then, not
proof (a non-IN-list CHECK or a later change would not show). The manifest
types the column as `string | null`. No change made to
`pages/api/promotions/index.js` (Lane 3's file; `JACKPOT_STATUSES` line 108).

(b) `commander_txn_award_comp`: its definition is not in the repository (no
match in `supabase/` or `tests/fixtures/`). Every caller passes the final
amounts (`p_comp_delta`, `p_log_amount`, `p_earned_delta`), e.g.
`pages/api/comps/balances.js` 430-445 and
`pages/api/time-billing/sessions/[id]/stop.js` 162-185, where the amount is
`billableMinutes / 60 * auto_comp_rate`. No code in the repository reads
`weekday_multiplier`, `weekend_multiplier`, `happy_hour_multiplier` or
`vip_multiplier` outside the rates route and form. The comps help now says
so.

## 7. In-page help

Streaming (four steps, starting with "The Stream Runs In OBS Or vMix"),
Leaderboard Builder ("When A Player Stops Qualifying") and Comps (new curated
steps: Dashboard, Issue Comp And Redeem, Auto Rake-Back, Rates And
Multipliers).

## Coordinator follow-up: text safety on the notification route
- Sending to a member's roster phone (new in this change) skipped the per-number
  and per-room text limit that a typed phone goes through (5 an hour per number,
  60 an hour per room, refused when the limiter cannot answer). The roster phone
  now goes through the same limit.
- Pre-existing gap, fixed here: SMS from `/api/notifications/send` never checked
  the suppression list (`fn_sms_number_is_suppressed`: numbers that replied STOP
  or that carriers refused), unlike the waitlist and schedule senders. Every text
  from this route now checks it first; a suppressed number is not texted and the
  row records "Number Has Opted Out Of Text Messages".
- Tests in `tests/unit/notificationMemberContact.test.js`: limit reached (429, no
  text), limiter down (503, no text), suppressed number (no text, reason on row),
  email unaffected.
