# Security Route Audit: The Last Unread Route Files, Lane CMD-H (2026-12-10)

## Scope And What Was Read

The scope was every file under `pages/api` that no 2026-12-10 route-audit
changelog marks `line` (every statement read). The list was built from the
per-file tables of the seven earlier changelogs (`line` rows), plus the files
named as `line` in the prose of `remaining-directories` (CMD-G) and
`unread-routes`, compared with `find pages/api -type f` (358 files).

| How it was read in this lane | Files |
|---|---|
| line: every statement read | 66 |
| not opened | 53 |
| total in scope | 119 |

What `line` means here: each file was printed with blank lines, comment-only
lines, lone closing brackets, `timer.flush()` and log lines removed, and every
other statement was read. Lines were cut at 150 to 220 characters, so the tail
of some long select lists and HTML strings was not seen. The order was money
and identity first, then player-facing and public routes, then staff and admin,
then root files. Breadth stopped at 66 files; the 53 not opened are listed in
the table, with the six that are on another open branch marked.

`pages/api/commander/verify-sms.js` is not in the scope (CMD-G read it); this
lane changed it for the inherited item below.

## Fixed

| Severity | File | Cause | Fix | Test |
|---|---|---|---|---|
| High | `members/index.js` POST | Wrote any `comp_balance` / `time_balance_minutes` from the body onto a new member, with no ledger row, for every role that may create members (floor included). | Refused: a new member starts with no balance (the Add Member screen never sends one); comps and time move through their ledgers. | `cmdh-member-opening-balance` |
| Medium | `check-subscription.js`, `my-commander-accounts.js` (POST) | A non-owner staff sign-in got the room's whole subscription row (billing name, address, email, Stripe customer, subscription and payment-method ids, payment history); the client stores it in localStorage on the signing device. | New `src/lib/commander/subscriptionView.js` strips the billing fields on the staff paths; the owner path keeps the whole row. The client reads tier, dates, venue, venue id. | `cmdh-staff-sign-in-hides-billing` |
| Medium | `commander/verify-sms.js`, `create-subscription.js`, `pages/commander/register.js` (CMD-G item) | verify-sms answered `valid: true` and recorded nothing; create-subscription created the owner account with `phone_confirm: true` on the Register page's word. | New `src/lib/commander/phoneProof.js`: verify-sms returns a server-signed `phone_proof` bound to the normalized phone (1 hour); create-subscription refuses a new account without a proof for its phone (`PHONE_NOT_VERIFIED`); Register sends it. Stateless: no migration. | `cmdh-phone-proof` |
| Medium | `create-subscription.js` | Public route; `clubInfo.tables` drove a loop building one row per number (100,000,000 exhausts memory); text fields and `gamesOffered` unbounded. | `registrationFieldError`: tables 0 to 200 (the Register page offers up to 200), text and list bounds. | `cmdh-unbounded-values` |
| Medium | `freerolls/index.js` POST | Any staff session created a room freeroll with any prize pool; the Leagues page (only sender) is supervisor-only. | SUPERVISOR_ROLES; field bounds; GET rate limit. | `cmdh-role-gaps` |
| Medium | `high-hands/index.js` POST | Any staff session recorded an already-verified high hand with any prize. | Verified hands and prizes need SUPERVISOR_ROLES; a dealer tablet's unverified alert (no prize) still files. Prize 0 to 1,000,000; text bounds; search term reduced to letters, digits, spaces, apostrophes, hyphens before `.or()`. | `cmdh-role-gaps` |
| Medium | `marketplace/equipment.js` POST, PATCH | Any staff session published a listing every room sees and cancelled the room's rental orders; the Marketplace page is owner/manager only. | MANAGER_ROLES; https-only images, field bounds. | `cmdh-role-gaps` |
| Medium | `announcements.js` POST, PATCH, DELETE | Any staff session posted, rewrote or deleted what runs on the room's TVs, dealer ticker and staff banner. | DISPLAY_ROLES (the writer pages' roles); text bounds. Reads unchanged. | `cmdh-announcement-roles` |
| Medium | `activity.js` POST | `actor_id` / `actor_name` from the body: an entry in the room's activity log under someone else's name. | Actor is the signed session. | `cmdh-activity-actor` |
| Medium | `home-games/approve-rsvp.js` (CMD-G item) | No cap check; the database trigger turned an over-cap approval into a waitlist entry while the route answered "Approved, Address Unlocked" (with em dashes). No screen sends this route, so no override flag exists. | Refuses past `max_players` before writing (counted as `fn_hg_enforce_rsvp_capacity` counts, guests included), 409 `GAME_FULL`; reports the database's outcome if the trigger moved the player; em dashes removed. | `cmdh-home-games` |
| Medium | `home-games/events/[id].js` PUT `complete` | No state check; each repeat ran `increment_home_game_stats` (not idempotent), adding the game to attendees' and host's counts again. | Completed or cancelled games refuse; the status update is conditional and stats run only when it moved the row. | `cmdh-home-games` |
| Medium | `home-games/recurring.js` | Any membership row that was not banned (pending, declined, removed) with an admin role or `can_host` scheduled series, cancelled others' RSVPs, read RSVP history. | `status === 'approved'` required. | `cmdh-home-games` |
| Medium | `onboarding/request.js` (CMD-G item) | Public form mailed any address given, limit in memory only; free text unbounded. | Every field bounded; durable `fn_rate_limit_hit` per network (5 an hour) and per destination address (2 a day), fail closed; recipients unchanged (the lead and `SALES_EMAIL`). | `cmdh-onboarding-request` |
| Medium | `venues/[id]/reviews.js` | Any signed-in player's review moves the room's public trust score; sub-ratings any number, text unbounded, overall rating not integer-checked; GET unlimited page size and no rate limit. | `venueReviewFieldError`; bounded page; GET rate limit. | `cmdh-venue-reviews` |
| Medium | `cashier.js` | Player name, notes, void reason, chip count and seat unbounded on cage ledger rows. | Bounds (name 120, notes 500, chip count to the amount ceiling, seat 1 to 99). | `cmdh-unbounded-values` |
| Medium | `comps/rates.js` | GET had no rate limit; comp value and multipliers took any number, negative included. | GET rate limit; `compRateFieldError`. | `cmdh-unbounded-values` |

Every test runs the real handler against the in-memory database and was run
against a copy of the tree before this lane (`CMDH_PRE=<copy>`), where each
`restricted` case failed. `tests/unit/roomOwnershipAtRegistration.test.js` and
`tests/unit/rewardPointsRetirement.test.js` were updated for the phone proof
and the freeroll role.

## Inherited CMD-G Items

- `player/table-concierge.js`: on the do-not-edit list (an open branch
  changes it), so not opened or changed here. CMD-G's finding stands: public
  POST can fill a room's 100-entry queue and push real requests, and it
  rewrites `desk_customization` from a stale read. Needs a per-table durable
  limiter and field bounds on that branch.
- `commander/verify-sms.js`: fixed above (server-signed proof checked by the
  only consumer, create-subscription).
- `onboarding/request.js`: fixed above.
- `home-games/approve-rsvp.js`: fixed above.

## Left (Confirmed, Not Fixed Here)

- Medium, `time-billing/sessions/[id]/payment.js`: idempotency is look then
  write (an `[IDEM:...]` note lookup), so two concurrent submits with one key
  can both deduct prepaid time and both add to the session's paid amount; a
  request with no key has no idempotency. A root fix claims the key with a
  unique row before the balance moves, which reorders the money path; left
  for its own change.
- Low items for each read file are in the table's notes column (mostly GET
  routes with no rate limit and free text with no length bound).

## Deploy Notes

No migration. `phoneProof.js` signs with the first of
`COMMANDER_SMS_HMAC_SECRET`, `SMS_VERIFICATION_SECRET`,
`COMMANDER_STAFF_SESSION_SECRET`, `TWILIO_AUTH_TOKEN`, `SUPABASE_JWT_SECRET`
(the staff-session secret is already required). A Register page opened before
this deploy and submitted after it gets `PHONE_NOT_VERIFIED` and must verify
again. `onboarding/request` now needs `fn_rate_limit_hit` (already used by
staff PIN sign-in).

## Per-File Table

| Route file | Read | Verdict | Notes |
|---|---|---|---|
| `activity.js` | line | fixed | FIX Medium: POST took actor_id/actor_name from the body (log entry under another person's name). Low: member_id not checked against the room; metadata size unbounded. |
| `admin/group-dashboard.js` | - | unread | not opened |
| `admin/pilots.js` | - | unread | not opened |
| `ai/churn-prediction.js` | - | unread | not opened |
| `ai/game-start.js` | - | unread | not opened |
| `ai/table-balance/[venueId].js` | - | unread | not opened |
| `ai/wait-time/[venueId].js` | - | unread | not opened |
| `analytics/daily.js` | - | unread | not opened |
| `analytics/multi-venue-rollup.js` | - | unread | not opened |
| `analytics/players.js` | - | unread | not opened |
| `analytics/room-economics.js` | - | unread | not opened |
| `analytics/room-intelligence.js` | - | unread | not opened |
| `announcements.js` | line | fixed | FIX Medium: POST/PATCH/DELETE answered any staff session (room TVs, dealer ticker, staff banner); writers are DISPLAY_ROLES pages. Text unbounded. Low: GET no rate limit |
| `arena-ledger.js` | line | good | good (CASHIER_VIEW_ROLES, room from session, mapped output) |
| `billing/index.js` | line | noted | good (manager guard, owner for checkout/portal, session venue checked). GET no rate limit (Low) |
| `broadcasts/fill-table.js` | - | unread | not opened |
| `broadcasts/weekly-recap.js` | - | unread | not opened |
| `cashier.js` | line | fixed | FIX: player_name/notes/void_reason unbounded; chip_count unbounded (parseFloat, no cap) -> cap |
| `cashier/chip-preorder.js` | line | noted | Low: resolution text unbounded; no money moved. good otherwise |
| `cashier/player-boxes.js` | - | unread | not opened; on the open branch (do-not-edit list) |
| `check-access.js` | line | good | good (owner path shows own billing_name only) |
| `check-subscription.js` | line | fixed | FIX Medium: non-owner staff sign-in gets the room's whole subscription row (billing_name, billing_address, billing_email, stripe ids, payment method id) and it is stored in localStorage on floor devices. Client reads tier, created_at, venue, venue_id. |
| `checkin/self.js` | line | good | good (card QR secret + durable per-room miss lockout; minimal output for non-owners) |
| `clock-presets.js` | line | noted | good (room-bound). Low: any staff role writes; GET no rate limit |
| `compliance/self-exclusion.js` | - | unread | not opened |
| `comps/rates.js` | line | fixed | FIX: GET no rate limit; comp_value/multipliers/per_unit/min_session_hours unbounded (negative multipliers accepted), text unbounded. Manager-only writes (override verified, same venue). |
| `create-subscription.js` | line | fixed | FIX Medium: public signup; clubInfo.tables unbounded -> loop builds/insert N table rows (1e8 -> OOM). Register page max=200. Text fields (club name, phone, website, gamesOffered any JSON, owner name) unbounded -> bound. Low: findUserByEmail dead code that pages through auth users. |
| `dealers/fairness.js` | - | unread | not opened |
| `dealers/push-string.js` | - | unread | not opened |
| `dealers/rotations.js` | - | unread | not opened |
| `dealers/toke-pool.js` | - | unread | not opened |
| `desktop-release.js` | line | good | good |
| `devices/revoke.js` | - | unread | not opened; on the open branch (do-not-edit list) |
| `displays/index.js` | line | noted | good (CMD-G fix in place). Low: GET no rate limit |
| `displays/room-board.js` | line | good | good (names redacted) |
| `distribution/health.js` | - | unread | not opened |
| `distribution/sync.js` | - | unread | not opened |
| `download.js` | line | good | good (allowlisted platform, redirect to catalog URL) |
| `exports/[id]/download.js` | line | good | good (manager, room-bound job, expiry, nosniff, rate limited) |
| `exports/hendon-mob.js` | - | unread | not opened |
| `exports/index.js` | - | unread | not opened |
| `exports/regulatory-packet.js` | - | unread | not opened |
| `floor-call.js` | line | noted | good (room-bound, cancel venue-checked). Low: called_by and table_name text from the body unbounded |
| `floor-calls.js` | line | noted | good (room-bound, category resolved against room settings). Low: called_by from body (display name), description unbounded; GET no rate limit |
| `floor/requests.js` | - | unread | not opened |
| `floor/shift-handover.js` | - | unread | not opened |
| `freerolls/index.js` | line | fixed | FIX Medium: POST any staff session (dealer, cashier, security) creates a room freeroll with any prize_pool/status; Leagues page (only sender) is owner/manager/dualrate/floor. GET no rate limit (Low). Unbounded fields. |
| `game-types.js` | line | noted | good (owner/manager writes, room-bound). Low: PUT stores is_active/sort_order raw; GET no rate limit |
| `health.js` | line | noted | Low: public, no rate limit, no try block; tells anyone which secrets are set and the service-role read error text (120 chars). Health by design. |
| `high-hands/[id].js` | line | noted | good on roles (SUPERVISOR writes, owner/manager pay+delete, pay idempotent by notes CAS + cage sourceKey). Low: plain edit path can rewrite prize/player of a hand already paid; prize unbounded. |
| `high-hands/index.js` | line | fixed | FIX Medium: POST any staff session can record an already-verified high hand (auto_verify) with any prize_amount (it then becomes the paid period winner path); dealer tablet sends auto_verify:false, no prize. Search text in .or() filter strips only %_, (parens/dots pass). Unbounded text. |
| `home-games/[id]/posts.js` | line | noted | good (member-only, bounded). Low: image/video URL scheme not checked |
| `home-games/approve-rsvp.js` | line | fixed | FIX (CMD-G item): no route-side cap check; DB trigger fn_hg_enforce_rsvp_capacity silently turns an over-cap approve into waitlist, yet route answers "Approved, Address Unlocked" (em dashes in message). No page sends this route (no override flag exists) -> refuse past cap before writing (409 GAME_FULL), and report the DB outcome honestly. |
| `home-games/events/[id].js` | line | fixed | FIX Medium: PUT action 'complete' has no state check; each repeat runs increment_home_game_stats (not idempotent) and adds a game to every attendee's games_attended and the host's games_hosted. Low: GET shows every RSVP's private message to all members; GET no rate limit; PUT values (max_players, settings, text) unbounded. |
| `home-games/events/[id]/reviews.js` | line | noted | Low: GET unauthenticated and unlimited (reviews of a private game by UUID); rating not integer-checked; comment unbounded. POST attendance-checked. |
| `home-games/events/[id]/rsvp.js` | line | noted | good (membership/host/manager checks, bounded fields, DB trigger owns capacity). Low: GET no rate limit |
| `home-games/events/index.js` | line | noted | good (member-scoped list, host permission). Low: GET no rate limit; POST values (settings JSON, text, max_players) unbounded |
| `home-games/groups/[id].js` | line | good | good (access helper, normalized updates, owner-only delete) |
| `home-games/groups/[id]/announcements.js` | line | noted | good (admin-only create, member-only read, push only to group members). Low: related_game_id not checked against group; text unbounded; GET no rate limit |
| `home-games/groups/[id]/members.js` | line | good | good (user-scoped RPCs, manager checks, owner/admin protections) |
| `home-games/groups/[id]/subscribe.js` | line | noted | good (member-only, own rows). Low: device_token/name unbounded |
| `home-games/groups/index.js` | line | noted | good (public list minimized by toPublicGroup). Low: POST fields (name, settings JSON) unbounded |
| `home-games/join/[code].js` | line | good | good (code sanitized before .or(), public projection, user-scoped join RPC) |
| `home-games/matchmaker.js` | line | noted | good (own data, public groups/games only). Low: max_results unbounded (goes into the AI prompt) |
| `home-games/recurring.js` | line | fixed | FIX Medium: isAuthorizedHost accepts any membership row not 'banned' (pending, declined, removed) with role admin/host or can_host, so a removed or never-approved admin row can schedule series, cancel others' RSVPs and read RSVP reliability history. Require status 'approved'. Low: stakes/game_type unbounded. |
| `home-games/rsvps/[id].js` | line | noted | good (self/host/group staff; address only for staff/host/confirmed self; honest approval result). Low: self address check uses is_confirmed without response='yes'. |
| `incidents.js` | line | noted | good (INCIDENT_ROLES read, room-bound, reporter from session). Low: description/action_taken/players list unbounded; GET no rate limit |
| `incidents/[id].js` | line | noted | good (INCIDENT_ROLES, room-bound, resolver from session). Low: incident_status any string; GET no rate limit |
| `incidents/[id]/resolve.js` | - | unread | not opened |
| `leaderboards/[id]/entries.js` | line | noted | good on writes (owner/manager adjust/delete/finalize, room-bound). Low: GET (any role, no rate limit) enriches names/photos from commander_members without a venue filter, and a manager-supplied player_key is not checked against the room; 'calculate' (heavy, up to 40k rows) is open to every staff role. |
| `leads.js` | line | noted | Low: public, in-memory limiter only, source/referrer/plan unbounded (no mail sent) |
| `leagues/my.js` | line | good | good (own standings only) |
| `manage-subscription.js` | line | noted | good; note: admin role skips the owner/manage_billing check that billing/index.js enforces (owner only) - product inconsistency, Low |
| `marketplace/equipment.js` | line | fixed | FIX Medium: POST (publish a listing every room sees) and PATCH (cancel the room's rental order) answer any staff role; /commander/marketplace is reachable only by owner/manager (ROLE_ROUTE_ACCESS). images any JSON, text unbounded. |
| `members/index.js` | line | fixed | FIX High: POST wrote any opening comp_balance / time_balance_minutes from the body with no ledger row (floor and cashier-view roles); no screen sends one -> refused. Low: duplicate answers return the matched row select('*') (same roles may see it). |
| `membership-plans.js` | line | noted | good (manager writes bound to venue, GET venue-checked). Low: name/description/tier/perk length and price upper bound unbounded; GET seeds plans (write on read). |
| `memberships/auto-renew.js` | - | unread | not opened; on the open branch (do-not-edit list) |
| `my-commander-accounts.js` | line | fixed | FIX Medium (same as check-subscription): POST switch as non-owner staff returns the room's whole subscription row with billing fields. |
| `notifications/send.js` | - | unread | not opened |
| `onboarding/request.js` | line | fixed | FIX (CMD-G item): every field bounded; durable fn_rate_limit_hit per network (5/h) and per destination address (2/day), fail closed; mails only the lead address and SALES_EMAIL (unchanged). |
| `player/table-concierge.js` | - | unread | not opened; on the open branch (do-not-edit list) |
| `profile/stats.js` | line | good | good (own rows only) |
| `qr-scan.js` | line | noted | Low: GET returns scanners' IP addresses and user agents to any staff role; POST scanned_by/scan_type from the body unbounded. |
| `readiness.js` | line | good | good (manager, room-bound, counts only) |
| `reports/anomaly-radar.js` | - | unread | not opened |
| `reports/audit-logs.js` | - | unread | not opened |
| `reports/close-day-toke-summary.js` | - | unread | not opened |
| `reports/daily.js` | - | unread | not opened |
| `reports/export.js` | - | unread | not opened |
| `reports/regulatory-audit-pack.js` | - | unread | not opened |
| `reports/revenue.js` | - | unread | not opened |
| `reports/staff-sla.js` | - | unread | not opened |
| `reports/summary.js` | - | unread | not opened |
| `reports/table-utilization.js` | - | unread | not opened |
| `reports/tax-packet.js` | line | good | good (CASHIER_VIEW_ROLES, room bound, CSV escaped) |
| `reports/waitlist-metrics.js` | - | unread | not opened |
| `reputation.js` | line | noted | good (room-bound members, bounded ratings/comment). Low: any staff role reads and writes reputation |
| `responsible-gaming/exclusion.js` | - | unread | not opened |
| `responsible-gaming/limits.js` | - | unread | not opened |
| `room-presets.js` | - | unread | not opened |
| `schedule/shifts.js` | - | unread | not opened |
| `seat-preferences.js` | line | noted | Low: venue_id is checked as a UUID but room ids are integers, so every save lands on the player's global (venue_id null) row: staff of any room the player visited overwrite notes every other room reads. No role check (any staff). |
| `settings.js` | - | unread | not opened; on the open branch (do-not-edit list) |
| `shift-handoff.js` | - | unread | not opened |
| `staff/generate-claim.js` | line | good | good (manager of that room, owner rows owner-only, CSPRNG code) |
| `staff/verify-pin.js` | line | good | good (durable limiter fail-closed for unknown callers, PIN budget, response minimal) |
| `sync-tournament-to-club.js` | - | unread | not opened |
| `system-info.js` | line | noted | good (manager roles, room-bound). Low: recent_log rows are select('*') |
| `table-assignments.js` | - | unread | not opened |
| `table-ratings.js` | line | noted | Low: any signed-in user rates any room's table (no visit check); comment/game_type/stakes unbounded; GET no rate limit; non-numeric `days` throws (500). Comments only to that room's staff. |
| `tables/index.js` | - | unread | not opened |
| `tax/w2g.js` | - | unread | not opened; on the open branch (do-not-edit list) |
| `time-billing/sessions/[id]/payment.js` | line | noted | Medium LEFT: idempotency is look-then-write (no unique claim before balance deductions); missing key = no idempotency; notes unbounded (Low). Roles/room OK. |
| `usage.js` | line | good | good (screen path bounded; manager read) |
| `venues/[id]/analytics.js` | - | unread | not opened |
| `venues/[id]/follow.js` | line | noted | good (own rows). Low: GET no rate limit; venue id not checked to exist |
| `venues/[id]/photos.js` | line | noted | good (manager of that room for POST; http(s) URLs only). Low: caption/category unbounded |
| `venues/[id]/posts.js` | line | noted | good (manager of that room). Low: post_type/content/image URLs unbounded |
| `venues/[id]/reviews.js` | line | fixed | FIX Medium: any signed-in player writes a public review that moves the room's public trust_score; sub-ratings (any number, negative), title, content, games list unbounded; overall_rating not integer-checked; GET had no rate limit and an unbounded limit into range(). |
