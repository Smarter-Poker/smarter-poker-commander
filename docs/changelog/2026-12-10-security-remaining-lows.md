# Security Route Audit: The Remaining Lows, Lane CMD-J (2026-12-10)

## The List

Built from every `docs/changelog/2026-12-10-security-*.md` (lanes CMD-A to
CMD-I): each item marked Low, Medium, left, not fixed or open, re-read on
current `main` (head `6de31e8`) before deciding. "Fixed earlier" means a later
lane already closed it and the code on `main` shows it.

| # | Source | Item | Still true on main? | Outcome here |
|---|---|---|---|---|
| 1 | CMD-I | `time-billing/sessions/[id]/payment.js`: an exception thrown after the claim leaves the claim row | yes | **Fixed** |
| 2 | CMD-I | `notifications/send.js`: typed-phone SMS limited only in memory | yes | **Fixed** (durable) |
| 3 | CMD-I, CMD-F | `dealers/toke-pool.js` GET: every dealer's hours, payouts and employee ids to any role | yes | **Fixed** |
| 4 | CMD-I | `dealers/rotations.js` POST: assign, push onto a table, clock-off for any role | yes | **Fixed** |
| 5 | CMD-I | `responsible-gaming/limits.js` GET any role; limit values unbounded | yes | **Fixed** |
| 6 | CMD-I | `floor/shift-handover.js` GET: tax events and incident log to any role | yes | **Fixed** |
| 7 | CMD-I | `shift-handoff.js`: outgoing staff name from the body | yes | **Fixed** |
| 8 | CMD-I | `exports/index.js`: `filters` any JSON | yes | **Fixed** |
| 9 | CMD-I | `exports/hendon-mob.js`: raw id in the download file name | yes | **Fixed** |
| 10 | CMD-I | `incidents/[id]/resolve.js`: notes and action text unbounded | yes | **Fixed** |
| 11 | CMD-I | `reports/anomaly-radar.js`: floor reads staff-named cage anomalies | yes | **Traced, kept** (see below) |
| 12 | CMD-H, CMD-I | `health.js`: public body says which secrets are set, and the provider's error text | yes | **Fixed** |
| 13 | CMD-I | `ai/wait-time/[venueId].js`: public | yes | **Kept**: aggregate counts per game, the players' wait screen |
| 14 | CMD-H | GET without a rate limit: `billing/index`, `clock-presets`, `floor-calls`, `game-types`, `home-games/events/[id]`, `.../rsvp`, `home-games/events/index`, `home-games/groups/[id]/announcements`, `incidents`, `incidents/[id]`, `table-ratings`, `venues/[id]/follow`, `dealers/fairness`, `home-games/events/[id]/reviews` | yes | **Fixed** (14 routes) |
| 15 | CMD-H | GET without a rate limit: `announcements`, `displays/index`, `leaderboards/[id]/entries` | yes | **Left**: TV screens poll them (see below) |
| 16 | CMD-H | `floor-calls.js` caller label and description unbounded; `floor-call.js` label and table name unbounded | yes | **Fixed** |
| 17 | CMD-H | `incidents.js` description, action, players list unbounded; `incidents/[id]` status any string | yes | **Fixed** |
| 18 | CMD-H | `cashier/chip-preorder.js` resolution text unbounded | yes | **Fixed** |
| 19 | CMD-H | `home-games/events/[id]/reviews.js` rating not integer-checked, comment unbounded | yes | **Fixed** |
| 20 | CMD-H | `home-games/matchmaker.js` `max_results` unbounded (into the AI prompt) | yes | **Fixed** |
| 21 | CMD-C | `tournaments/my` unbounded `limit` | yes | **Fixed** |
| 22 | CMD-C | `tournaments/[id]/story` `media_url` unvalidated | yes | **Fixed** |
| 23 | CMD-E | `streaming/[tableId]/config` lock test `=== false` (0 skips it), `admin` left out | yes | **Fixed** |
| 24 | CMD-G, CMD-H | `player/table-concierge.js` public POST can fill the room's 100-entry queue; in-memory limit only | yes (the desk write was fixed by CMD-RPC) | **Fixed** (durable per table and room) |
| 25 | CMD-B | staff PINs stored in `pin_code` beside the hash | no: trigger `trg_commander_staff_hash_pin` hashes and nulls `pin_code` on every write (catalog read) | Traced, nothing to change |
| 26 | CMD-B | `comps/balances` reads `authorized_pin` from the body | no (CMD-B, line 806) | Fixed earlier |
| 27 | CMD-B | `GET /api/squads/[id]` gives the invite code to anyone | no (`invite_code` removed unless in the squad) | Fixed earlier |
| 28 | CMD-D | waitlist staff writes, `waitlist/[id]/call` free text, `public-join` phone, floor-code secret, `waitlist/[id]` name, `hands/sessions`, `print-jobs`, `tables/[id]` PATCH | no | Fixed earlier (CMD-D, CMD-F) |
| 29 | CMD-D | `services/request` unauthenticated tablet path | no (device credential required, CMD-F) | Fixed earlier |
| 30 | CMD-D, CMD-F | `leagues/[id]` GET columns, `responsible-gaming/check`, `members/search`, `notifications/my`, push endpoints, `tables/house-rules`, `members/loyalty-sync` | no | Fixed earlier (CMD-G) |
| 31 | CMD-E | `settings/logo` SVG, admin settings fields, `kiosk/tournament-register` ILIKE, `displays/index` POST | no | Fixed earlier (CMD-G) |
| 32 | CMD-C | dual custody on tournament money, payout ceiling, fills co-sign, self-exclusion fail-open | no | Fixed earlier (CMD-C) |
| 33 | CMD-A | discover preference notes | no | Fixed earlier (CMD-D) |
| 34 | CMD-H | `seat-preferences`, `qr-scan` GET, `high-hands/[id]` paid edit, `leaderboards/[id]/entries` cross-room names | no | Fixed earlier (CMD-I) |
| 35 | CMD-E | `webhooks/twilio/inbound`: one SMS number for every room | yes | **Left**: product decision (a number per room, or a room code in the text) |
| 36 | CMD-C | cancel before start refunds every buy-in with no dual custody | yes | **Left**: product (whether dual rate needs a manager for a big field) |
| 37 | CMD-C | tournament prize void and buy-in refund ignore a closed business day | yes | **Left**: needs a rule for whether a closed day refuses or moves a tournament correction |
| 38 | CMD-C | `my-chips` up to two billion | yes | **Left**: no stored figure bounds a stack (CMD-C's reasoning stands) |
| 39 | CMD-C | `clock` `next_level` from any display or staff session | yes | **Kept**: by design for TVs |
| 40 | CMD-C | self check-in opens a session at any venue | yes | **Left**: needs a presence rule (product) |
| 41 | CMD-C | markers, paid awards and satellite vouchers have no idempotency key | yes | **Left**: needs a unique claim column per table (schema work; not a Low) |
| 42 | CMD-C | Close Day files the screen's totals; opening bank recorded twice; refund found by name; `hand-for-hand` / `satellite-tickets` stale `settings` rewrite | yes | **Left**: each changes a money or settlement path and needs its own change |
| 43 | CMD-C | reads open to every role: `time-clock`, `comps/balances`, `comps/transactions`, jackpot pools, `player-results` | yes | **Left**: the Time Clock and Comps screens open for those roles; a rule needs each screen mapped first |
| 44 | CMD-C | Lows: seat draws use `Math.random`; `sessions/[id]` PATCH display fields; `time-clock` PATCH raw timestamps; manager edits own timecard; qualifier import no row cap | yes | **Left**: not reached in this lane (see Left) |
| 45 | CMD-B/C | tournament rebuy, add-on, chips, seat, promote, staff register have no role rule; app registration with no payment row; `register` story as the staff-sent `player_id` | yes | **Left**: product (which dealer-tablet actions are allowed); the story is fixed text on the registered player's own entry |
| 46 | CMD-F | toke downs counted from rotation rows a dealer tablet can create | partly | **Narrowed**: pushing a dealer ONTO a table is now floor and above (item 4); `dealer/scan-in` still starts a rotation from a tablet. A manager still finalizes and can override each count. |
| 47 | CMD-F | dealer tablet routes answer cashier and security; `session-action` `tournament_chip_update` from any staff role | yes | **Left**: no permission key covers the dealer tablet; product |
| 48 | CMD-H | Lows not reached: `activity.js` member_id and metadata size; `clock-presets` any role writes; `game-types` PUT raw values; `membership-plans` text and price bounds, GET seeds plans; `venues/[id]/photos` caption; `venues/[id]/posts` text; `home-games/[id]/posts` media scheme; `home-games/groups/[id]/subscribe` token; `home-games/groups/index` fields; `home-games/events` PUT/POST values; `home-games/rsvps/[id]` confirmed check; `leads.js` in-memory limit; `manage-subscription` admin role; `system-info` recent_log `*`; `table-ratings` visit check and `days`; `create-subscription` dead `findUserByEmail`; `members/index` duplicate row `*`; `reputation` any role | yes | **Left**: not reached in this lane (see Left) |
| 49 | CMD-D | `members/seed-member-data` (unconfirmed) | not read | **Left**: unconfirmed |
| 50 | CMD-F | hand history depends on `commander_seats` rows surviving | not verifiable without user rows | **Left**: unverified |

## Fixed

| # | Severity | File | Cause | Fix | Test (handler) |
|---|---|---|---|---|---|
| 1 | Low | `pages/api/time-billing/sessions/[id]/payment.js` | Every returned error released the claim; an exception thrown after the claim (a dropped connection, a bug) left it, so a retry answered "already recorded" for a payment that took no money. | Each money step records not started, in flight (outcome unknown) or committed; the catch releases the claim when nothing committed, returns a committed deduction and then releases, and keeps the claim when the in-flight call's outcome cannot be known (releasing could take the money twice). A deduction returned once is marked so it is never returned twice. | `cmdj-payment-claim-release` |
| 2 | Low | `pages/api/notifications/send.js` | Texts to a typed phone were limited only in memory (20 a minute per network address, reset per server instance). | `fn_rate_limit_hit` per destination number across every room (5 an hour) and per room (60 an hour), on direct sends and on a retried SMS row; fail closed (503); typed phone bounded to 32 characters. In-app sends and broadcasts are not counted. | `cmdj-typed-phone-sms-limit` |
| 3 | Low | `pages/api/dealers/toke-pool.js`, `TokePoolModal.jsx` | GET answered every role with every dealer's hours, downs, employee id and saved payouts. | Owner, manager, admin keep the whole room. Anyone else sees only the dealer row that is theirs (dealer id, the dealer's linked account, or a display name exactly one roster dealer carries) and their line of each saved run, with run notes blanked; `view: 'own'`. The modal hides Save And Finalize and says "Showing Your Own Share". | `cmdj-toke-pool-own-share` |
| 4 | Low | `pages/api/dealers/rotations.js` | Assign, push onto a table and clock-off answered any staff session. | SUPERVISOR_ROLES for those; break, return and push with no table (what the dealer tablet sends) stay open. | `cmdj-staff-role-reads`; `cmdf-floor-write-roles` updated (it pinned a dealer pushing ONTO a table, which no dealer screen sends) |
| 5 | Low | `pages/api/responsible-gaming/limits.js` | Staff GET answered any role; limit values unbounded. | Owner, manager, admin and the platform admin roles (the Responsible Gaming page's test). Money limits at most 10,000,000, time limit at most 744 hours. | `cmdj-staff-role-reads` |
| 6 | Low | `pages/api/floor/shift-handover.js` | GET sent the day's tax events and the floor incident log to any role. | Tax events to CASHIER_VIEW_ROLES (floor and dual rate keep them), incident logs to INCIDENT_ROLES (security keeps them); others get counts, calls and the high hand. | `cmdj-staff-role-reads` |
| 7 | Low | `pages/api/shift-handoff.js` | `outgoing_staff_name` came from the body. | The session's staff row name; the body's `staff_name` is no longer read (the page sends it; harmless). Notes fields at most 4,000, incoming name 120. | `cmdj-staff-role-reads` |
| 8 | Low | `pages/api/exports/index.js` | `filters` stored as any JSON. | A flat object: at most 20 keys of 64 characters, values short text, finite number, boolean or null, 2,000 bytes. No screen sends filters. | `cmdj-route-bounds` |
| 9 | Low | `pages/api/exports/hendon-mob.js` | Raw `tournament_id` in the Content-Disposition name. | Built from the stored row id, letters, digits, `-`, `_` only. | `cmdj-route-bounds` |
| 10 | Low | `pages/api/incidents/[id]/resolve.js` | Notes and action text unbounded. | 4,000 and 2,000. | `cmdj-route-bounds` |
| 12 | Low | `pages/api/health.js`, `src/lib/probe/loginBridgeProbe.mjs`, `pages/api/internal/login-bridge-probe.js` | The public body listed which secrets are set and Supabase's error text. | Public: `status` and `auth: { ready }`. The per-secret rows go only to a caller with a valid X-Probe-Ticket (SUPABASE_JWT_SECRET) or `Bearer <CRON_SECRET>`. The probe route mints a ticket for its own `/api/health` call, so the Open Claw CRITICAL_JOB run keeps every row and its "supabase says" detail. The probe core reads either shape: on the public answer (GitHub CLI leg) it records "auth configuration ready" and "service-role key is accepted by Supabase" (from `status`), both failing the run as before. Health now sends `Cache-Control: private, no-store`. | `cmdj-health-public-answer`; `healthCredential` updated to read the detail as the probe does |
| 14 | Low | 14 GET handlers listed above | Reads had no rate limit. | LIMITS.read (120 a minute per caller and path) before the guard. | `cmdj-read-rate-limits` (real limiter) |
| 16 | Low | `floor-calls.js`, `floor-call.js` | Caller label, description, table name unbounded. | `floor-calls` refuses over 80 / 1,000; `floor-call` (table tablet) cuts to 80 / 60. | `cmdj-route-bounds` |
| 17 | Low | `incidents.js`, `incidents/[id].js` | Report sizes unbounded; any status string. | Description 4,000, action 2,000, players 20 of 120; status one of open, investigating, resolved, closed; resolution 4,000. | `cmdj-route-bounds` |
| 18 | Low | `cashier/chip-preorder.js` | Resolution text unbounded. | Cut to 500. | `cmdj-route-bounds` |
| 19 | Low | `home-games/events/[id]/reviews.js` | Fractional or non-number rating stored; comment unbounded. | Integer 1 to 5; comment text at most 2,000. | `cmdj-route-bounds` |
| 20 | Low | `home-games/matchmaker.js` | `max_results` straight into the AI prompt. | 1 to 20. | `cmdj-matchmaker-result-cap` |
| 21 | Low | `tournaments/my.js` | Page size from the request. | 1 to 100, offset 0 or more. | `cmdj-route-bounds` |
| 22 | Low | `tournaments/[id]/story.js` | `media_url` any value. | An https address of at most 1,000 characters (the only screen sends none). | `cmdj-route-bounds` |
| 23 | Low | `streaming/[tableId]/config.js` | `holeCardSecurityLock === false`: 0 or "off" skipped the role check; admin refused. | Any value other than `true` means off, needs MANAGER_ROLES (admin included) and is stored as `false`. | `cmdj-route-bounds` |
| 24 | Medium | `player/table-concierge.js` | Public POST, in-memory limit only: the room's 100-entry queue could be filled. | `fn_rate_limit_hit` per table (10 in 10 minutes) and per room (60 in 10 minutes) before the queue is read; fail closed. | `cmdj-concierge-durable-limit` |

Every cmdj test was run against a copy of the tree before this lane
(`CMDJ_PRE=<git archive of 6de31e8>`): each restricted case failed there and
passes now; allowed cases pass on both, except where the allowed behaviour is
itself new (admin turning the stream lock off; the health ticket case, whose
pre-run also tripped on the mock reaching the old client).

## Traced, Kept

- `reports/anomaly-radar.js` (item 11): the Dashboard shows the Anomaly Radar
  button to owner, manager, admin, dual rate and floor (`canOpenRoom`), and
  Close Day and Admin embed it. SUPERVISOR_ROLES matches the screens; no change.
- `announcements`, `displays/index`, `leaderboards/[id]/entries` GET (item 15):
  room TVs poll them (`pages/commander/displays/leaderboard.js` reads entries;
  TVs read their own settings and announcements). A per-caller read limit
  could blank a wall of TVs behind one session; left open on purpose.

## What A Room Will Notice

- A dealer or cage session opening the Toke Pool sees only their own share
  (or none) and no Finalize button. Managers see everything as before.
- Cashier and security sessions can no longer assign, push onto a table or
  clock off a dealer. Dealer tablets' break, return and push-off work as before.
- A sixth text to the same typed number within an hour, or a sixty-first
  typed-number text from one room, is refused with "Too Many Text Messages".
- A table's eleventh concierge request in ten minutes is answered "Too Many
  Requests From This Table, A Floor Person Is On The Way".
- `/api/health` without the probe ticket answers `auth: { ready }` only.

## Deploy Notes

No migration. No new environment variable: `fn_rate_limit_hit`,
`SUPABASE_JWT_SECRET` and `CRON_SECRET` already exist. The probe route and
`/api/health` ship together in this change; a probe running against an older
health deploy still reads the old full body (the core accepts both shapes).

## Left (Confirmed, Not Fixed Here)

Items 35 to 50 above, with the reason in each row. Product decisions: 35, 36,
37, 40, 43, 45, 47. Money-path changes that need their own change: 41, 42.
Not reached in this lane's time: 44 and 48 (all Low: bounds and role rules on
non-money routes). Unconfirmed: 49, 50.
