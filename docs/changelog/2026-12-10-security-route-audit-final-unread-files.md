# Security Route Audit: The Final Unread Route Files, Lane CMD-I (2026-12-10)

## Scope And What Was Read

Scope, in order: the Medium CMD-H left in
`time-billing/sessions/[id]/payment.js`; the 47 route files CMD-H's table
(`2026-12-10-security-route-audit-last-unread-files.md`) marks "not opened"
and that are not on the open branch's do-not-edit list; then CMD-H's Lows that
have a safe rule.

How each file was read is in the table's Read column:

| Read | Meaning | Files |
|---|---|---|
| line | every statement read (blank, comment-only, lone-bracket and log lines stripped; lines cut at about 170 to 200 characters, so the tail of some long select lists was not seen) | 36 |
| scan | the handler, guards, role checks, venue binding, every write and every filter built from caller text were read; pure computation helpers (metric math, CSV builders) were not read line by line | 11 |
| total | | 47 |

The eleven `scan` files hold no money writes. None was skipped.

## Fixed

| Severity | File | Cause | Fix | Test |
|---|---|---|---|---|
| Medium | `time-billing/sessions/[id]/payment.js` (CMD-H item) | Idempotency was look then write (a notes `ilike` for `[IDEM:key]`), so two submits with one key both deducted prepaid time and both added to `amount_paid`; a request with no key had no protection. | The payment CLAIMS its key first: its cage ledger row is inserted with `idempotency_key = tb_pay:<room>:<session>:<key>` (unique index `commander_cash_transactions_idempotency_key_uidx`, read from the catalog) before any balance moves; a second submit's insert is refused (23505) and answers from the first row. A failed attempt deletes its claim (it never took money) so the key can be retried. A key is required (the Time Billing screen, the only sender, makes one per payment). The comp deduction's key is bound to the claim row, so a retry after a failed and returned comp deducts again instead of replaying the returned deduction (that was a free payment). Notes bounded to 500. No migration. | `cmdi-time-payment-claim` |
| Medium | `notifications/send.js` | `player_id` was any platform account (push, the profile's email, the profile's phone), and the body's `metadata` was copied onto the row, where `metadata.email` is the address the email dispatcher sends to (any address, any text). Title and message unbounded. | A direct send needs a player this room knows (a member id of the room, or a player id in the room's stats, waitlist or check-ins); caller metadata loses the delivery keys (`email`, `phone`, `error`, provider ids) and is bounded; title 120, message 1,600. Typed phone numbers are unchanged (the composer and churn screens send them). | `cmdi-notification-recipients` |
| Medium | `compliance/self-exclusion.js` | `clear` lifted every open row for the player, including a self-exclusion inside the seven-day cooling-off `responsible-gaming/exclusion.js` enforces and a room's venue ban; set and clear moved `membership_status` from whatever it was, so clearing re-activated a banned or suspended member. | Clear lifts only rows this route may lift (never `venue_ban`; a player-requested type only once seven days have passed or it expired; 400 `COOLING_PERIOD` when nothing may be lifted). A member goes back to active only from `self_excluded`; a ban or suspension keeps its status. | `cmdi-exclusion-rules` |
| Medium | `responsible-gaming/exclusion.js` POST (staff) | A staff-assisted exclusion answered any staff session (a dealer could bar any member from play); the page is owner and manager. | MANAGER_ROLES (or platform admin). Player-path reason bounded. | `cmdi-exclusion-rules` |
| Medium | `analytics/room-economics.js` POST win-back | Read the balance, added the offer, wrote the sum back, after a read-only "already credited today" check: concurrent submits (or a desk comp in between) lost or doubled money, and the credit left no comp-ledger row. | The credit goes through `commander_txn_award_comp` (atomic, `p_idempotency_key = win_back:<room>:<day>:<member>`, unique index on `commander_member_comp_log`); a replay skips. The credit now appears in the comp ledger as type `award`, category `win_back` (it did not before), so comp reports count it. | `cmdi-winback-credit-once`; `cmda-winback-comp-permission` updated (it seeds the comp function) |
| Medium | `sync-tournament-to-club.js` | Publishes a public, approved post on the room's Club Page as its owner; it answered any staff session and printed whatever `tournament` object the body carried (name, guarantee, prize pool), with no check the event exists or is the room's (the `tournament.venue_id` check only ran when the body sent one). | SUPERVISOR_ROLES (the tournament screens' roles); the tournament is loaded by id and must be the room's; the post is built from the database row. Standings and summary from the results screen are kept (they carry projections and satellite seats the rows do not) but bounded. | `cmdi-club-page-and-recap` |
| Low | `broadcasts/weekly-recap.js` | `week_key` was any text and keys the once-a-week guard, so each new string posted the recap again. | Must be this ISO week or the last one. | `cmdi-club-page-and-recap` |
| Low | `seat-preferences.js` (CMD-H Low) | The code treated `venue_id` as a uuid column; it is an integer. Every save went to the shared `venue_id` null row (and nulls are distinct under the unique key, so a new row per save). | Saves go to the caller's room row; reads prefer it and fall back to the older shared row; seats and notes bounded. | `cmdi-route-lows` |
| Low | `qr-scan.js` GET (CMD-H Low) | Returned scanners' IP addresses and browser strings to any staff role. | Named columns without them; POST stores a single bounded IP and user agent. | `cmdi-route-lows` |
| Low | `high-hands/[id].js` (CMD-H Low) | A plain edit rewrote a paid hand's winner, prize and notes (the notes carry the `[PAID]` marker the pay path checks). | A paid hand refuses edits (409); prize 0 to 1,000,000. | `cmdi-route-lows` |
| Low | `leaderboards/[id]/entries.js` GET (CMD-H Low) | Member names, photos and tiers looked up across every room. | Filtered to the board's room. | `cmdi-route-lows` |

Every test runs the real handler against the in-memory database and was run
against a copy of the tree before this lane (`CMDI_PRE=<copy>`): every
`restricted` case failed there and passes here.

## Left (Confirmed, Not Fixed Here)

- Low, `notifications/send.js`: a staff member with Send Notifications can
  still text a typed phone number any message (the composer and churn
  screens' feature); the limit is in memory (20 a minute per network). A
  durable per-room SMS limit would need a product number.
- Low, `dealers/toke-pool.js` GET: any staff role reads every dealer's hours
  and saved toke runs (payouts, employee ids). The Time Clock page opens the
  modal for every role, so restricting it is a product call.
- Low, `dealers/rotations.js` POST: assign, push and clock-off of any dealer
  answer any staff role (the dealer tablet legitimately sends `break`).
- Low, `responsible-gaming/limits.js` GET: any staff role reads a member's
  limits (the page is manager-only); limit values have no upper bound.
- Low, `floor/shift-handover.js` GET: any staff role reads the last day's tax
  events and incident logs; `shift-handoff.js` takes `staff_name` (outgoing
  name) from the body (the actor is recorded from the session).
- Low, `exports/index.js`: `filters` stored as any JSON; `exports/hendon-mob.js`
  puts the raw tournament id in the download file name.
- Low, `incidents/[id]/resolve.js`: notes and action text unbounded.
- Low, `ai/wait-time/[venueId].js`: public and unauthenticated (counts per
  game only; looks intended for players).
- Low, `reports/anomaly-radar.js`: SUPERVISOR_ROLES (floor) see staff-named
  cage anomalies while Reports is an owner and manager page.
- Low, `health.js` (CMD-H Low, not changed): the public body keeps the
  presence booleans and Supabase's error text for a refused key. The
  login-bridge probe (an Open Claw CRITICAL_JOB) asserts the booleans and
  prints the text in its page ("supabase says: ..."), and
  `tests/unit/healthCredential.test.js` pins the text. Booleans and a
  120-character provider message, no secret values; moving them behind the
  probe ticket is a monitoring change for its own lane.
- Low, `time-billing/.../payment.js`: an exception thrown between the claim
  and the end leaves the claim row (a retry then answers "already
  recorded"); every returned error path releases it.

## Deploy Notes

No migration and no new environment variable. The payment claim uses the
existing unique index on `commander_cash_transactions.idempotency_key`; the
win-back credit uses the existing `commander_txn_award_comp`. A Time Billing
page loaded before this deploy already sends a key. `tournament-settings`
sends a tournament without an id only when the create returned nothing; that
case now skips the Club Page post instead of posting unsaved details.

## Per-File Table

| Route file | Read | Verdict | Notes |
|---|---|---|---|
| `admin/group-dashboard.js` | line | good | resolveAdminScope; venues limited to allowed ids |
| `admin/pilots.js` | line | good | platform admin only; bounded fields |
| `ai/churn-prediction.js` | line | good | MANAGER_ROLES, room-bound |
| `ai/game-start.js` | line | good | staff of the room |
| `ai/table-balance/[venueId].js` | scan | good | floor or manager, room-bound |
| `ai/wait-time/[venueId].js` | scan | noted | Low: public (aggregate counts) |
| `analytics/daily.js` | scan | good | guardManager, room-bound, upsert keyed on room and date |
| `analytics/multi-venue-rollup.js` | scan | good | guardManager; venues from the caller's own staff rows |
| `analytics/players.js` | scan | good | guardManager, room-bound |
| `analytics/room-economics.js` | line (handler, GET and campaign) | fixed | FIX Medium: win-back credit not atomic or idempotent |
| `analytics/room-intelligence.js` | scan | good | guardManager, room-bound, bounded days |
| `broadcasts/fill-table.js` | line | good | send_notifications, bounded schema, excluded players skipped |
| `broadcasts/weekly-recap.js` | line | fixed | FIX Low: week_key |
| `compliance/self-exclusion.js` | line | fixed | FIX Medium: clear bypassed cooling-off, lifted bans, re-activated banned members |
| `dealers/fairness.js` | line | good | apply needs SUPERVISOR_ROLES; assignments validated against the room. Low: GET no rate limit |
| `dealers/push-string.js` | line | good | advance needs SUPERVISOR_ROLES |
| `dealers/rotations.js` | line | noted | Low: assign/push/clock-off any role |
| `dealers/toke-pool.js` | line | noted | finalize MANAGER_ROLES, no money moved. Low: GET any role |
| `distribution/health.js` | line | good | room-bound |
| `distribution/sync.js` | line | good | guardManager, room-bound |
| `exports/hendon-mob.js` | line | noted | guardManager, room-bound. Low: id in file name |
| `exports/index.js` | line | noted | guardManager, room-bound jobs. Low: filters any JSON |
| `exports/regulatory-packet.js` | line | good | guardManager, session room, PII redacted |
| `floor/requests.js` | line | good | session room, bounded |
| `floor/shift-handover.js` | line | noted | Low: GET any role (tax events) |
| `incidents/[id]/resolve.js` | line | noted | INCIDENT_ROLES, room-bound. Low: text unbounded |
| `notifications/send.js` | line | fixed | FIX Medium: any account as recipient; metadata.email; unbounded text |
| `reports/anomaly-radar.js` | line | noted | Low: floor reads staff-named cage anomalies |
| `reports/audit-logs.js` | line | good | guardManager, search reduced before `.or()` |
| `reports/close-day-toke-summary.js` | line | good | guardManager |
| `reports/daily.js` | line | good | guardManager |
| `reports/export.js` | line | good | guardManager, CSV escaped |
| `reports/regulatory-audit-pack.js` | line | good | guardManager |
| `reports/revenue.js` | line | good | guardManager |
| `reports/staff-sla.js` | line | good | guardManager, bounded days |
| `reports/summary.js` | line | good | guardManager |
| `reports/table-utilization.js` | line | good | guardManager |
| `reports/waitlist-metrics.js` | line | good | guardManager |
| `responsible-gaming/exclusion.js` | line | fixed | FIX Medium: staff create any role |
| `responsible-gaming/limits.js` | line | noted | updates manager-only with relaxation cooling. Low: GET any role |
| `room-presets.js` | scan | good | read/apply owner, manager, dual rate, floor; manage owner, manager |
| `schedule/shifts.js` | scan | good | writes verifyManagerSession, room-bound staff and shifts |
| `shift-handoff.js` | line | noted | SUPERVISOR_ROLES, PIN-verified acknowledgement. Low: outgoing name and notes from body |
| `sync-tournament-to-club.js` | line | fixed | FIX Medium: any role, body-supplied event on the public Club Page |
| `table-assignments.js` | scan | good | SUPERVISOR_ROLES, session room |
| `tables/index.js` | scan | good | permission-gated writes (CMD-B), room-bound |
| `venues/[id]/analytics.js` | scan | good | staff of that room or owner path |
