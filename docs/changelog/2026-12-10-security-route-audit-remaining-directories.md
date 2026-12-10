# Security Route Audit: Remaining Directories, Lane CMD-G (2026-12-10)

Branch `wip/security-cmd-g-remaining-directories-2026-12-10`, lane CMD-G, on
top of the combined lanes A to F (PR #294, now on `main`; `main` merged in, no
rebase). Source and tests only: no migration, nothing applied to production,
no deploy. The production database was not read in this lane.

Every fix has a handler test (`tests/unit/cmdg-*.test.js`) that runs the real
route over the in-memory database with the real `auth.js`. Each test file was
also run against a copy of the tree as it stood before this lane
(`CMDG_PRE=<copy>`), and every case named "restricted" failed there. Nothing
was run against a real database, a browser, a TV, a kiosk or production.

This lane was picked up from a previous agent that stopped mid-task. Its
uncommitted edits were read in full and kept, corrected or finished as noted
in the table (none was reverted).

## Fixes

| Severity | File | Cause | Fix | Test |
|---|---|---|---|---|
| High | `responsible-gaming/coalition-alerts.js` | The sister group id is text a room sets for itself; the default is `operator-group-<venue id>`, so naming another room's id joined its coalition (read its security alerts, showed own alerts there). Any staff session could read and toggle. | A sister room must share an owner (owner staff row or active subscription owner) with this room; any read error shares nothing. GET and POST need owner or manager (the page's roles). | `cmdg-incident-and-exclusion-roles` |
| High | `compliance/self-exclusion.js` | Any staff session listed self-excluded players with reasons and lifted an exclusion (`action: 'clear'`). No screen calls this route. | Owner or manager only, as `PATCH /api/responsible-gaming/exclusion` lifts. | same |
| Medium | `responsible-gaming/exclusion.js` (GET) | The registry (names, reasons, expiry) answered any staff session. | Owner or manager (the Responsible Gaming page). Floor still sees the excluded flag in search and check-in. | same |
| Medium | `incidents/[id]/resolve.js` | Closed any incident and sent the full report back for any staff session; `incidents/[id]` already answers INCIDENT_ROLES only. | INCIDENT_ROLES. | same |
| Medium | `notifications/push-subscribe.js`, `notifications/subscribe.js`, `src/lib/commander/webPushSender.js` | Any https address (push-subscribe) or any text (subscribe) was stored as a push endpoint and the server later posted a signed request to it: server-side request to internal or arbitrary hosts. | New `src/lib/commander/pushEndpoint.js`: https, default port, no IP literal, host in fcm.googleapis.com, updates.push.services.mozilla.com, web.push.apple.com, *.notify.windows.com, *.push.apple.com. Both routes refuse others; a OneSignal id must be a UUID; the sender refuses to fetch anything else, so rows already stored are never fetched. DELETE (unsubscribe by hash) still accepts any address. | `cmdg-push-endpoint-hosts` |
| Medium | `settings/logo.js`, `pages/commander/settings.js` | SVG accepted into the public `club-logos` bucket (an SVG runs script when its address is opened), and any bytes stored under an image type. | SVG removed; the bytes must carry the PNG, JPEG, GIF or WebP signature of the declared type. The Settings page no longer offers SVG. | `cmdg-settings-kiosk-house-rules` |
| Medium | `displays/index.js` (POST), `displays/[deviceId]/config.js` (PATCH, DELETE); new `displayRegistration.js` | Any staff session paired, re-pointed or removed a TV; device type, display mode and playlist stored as sent (a TV navigates to its display_mode). (Previous agent's edit, kept.) | DISPLAY_ROLES (the Displays page roles: owner, manager, admin, dual rate, floor, brush); only known types, modes and screens stored. GET stays open (the TV reads its own settings). | `cmdg-display-pairing` |
| Medium | `members/search.js`, `memberPrivacy.js` | The palette search (every role) sent phone, email, comp and time balances, card QR code and exclusion reason. (Previous agent's edit, kept.) | Those fields go only to CASHIER_VIEW_ROLES; others get name, member number, tier, status and the excluded / banned flags the palette shows. | `cmdg-member-reads-by-role` |
| Medium | `members/loyalty-sync.js` | Any staff session read comp balances and stored online points. (Previous agent's edit, kept.) | CASHIER_VIEW_ROLES (the member page's roles). | same |
| Medium | `responsible-gaming/check/[playerId].js` | Any staff session got limits and spend; spend figures summed buy-ins from every room. (Previous agent's edit, kept; verified.) | CASHIER_VIEW_ROLES; spend figures sent are this room's only; the limit verdict still counts every room. | same |
| Medium | `notifications/my.js` | Any staff session read the room's whole log, texts to named players included. (Previous agent's edit, kept; verified `permissions` is on the staff row.) | Without Send Notifications only room-wide rows (player_id null), the same rows the unread count counts. | same |
| Medium | `broadcasts/fill-table.js`, `broadcasts/weekly-recap.js` (POST) | Any staff session posted to the room's public social page (fill-table also pushes to every subscriber) with its own text. | Send Notifications permission (role default or Staff page override). | `cmdg-broadcast-roles` |
| Medium | `admin/venues/[id]/settings.js`; new `adminSettingsFields.js` | Time price list, logo address, house rules, hard stop time and venue type stored as sent. (Previous agent's edit, kept.) | Checked as `PUT /api/settings` checks them; packages rebuilt in the stored shape; logo must be https or a site path. The Admin screen sends none of these fields. | `cmdg-settings-kiosk-house-rules` |
| Low | `kiosk/tournament-register.js` | Typed name used as an ILIKE pattern: "%" read as already registered for every tournament with an entry. (Previous agent's edit, kept.) | `%`, `_` and backslash escaped. | same |
| Low | `tables/house-rules.js` (POST) | Any staff session changed a table's live rules. | TABLE_HOUSE_RULE_ROLES: owner, manager, admin, dual rate, floor, brush, dealer (the dealer and table tablets keep working). Cashier and security refused. | same |
| Low | `leagues/[id]/index.js` (public GET) | Selected every column (organizer account id) and answered for draft leagues. (Column part was the previous agent's edit.) | `PUBLIC_LEAGUE_COLUMNS` and `PUBLIC_LEAGUE_STATUSES` from the public list. | `cmdg-league-detail-public` |

Two existing tests used made-up push hosts (`push.example.invalid`,
`push.example.com`) and were moved to `fcm.googleapis.com` in the same commit:
`w2c-push-subscribe-proof`, `wave-t-social-ops-compliance.law`.

What a room will notice: dealer, brush, cashier and security sessions get a
403 on the routes above where they had answers; no screen those roles open
calls them, except the command palette (fewer fields, same rows) and the table
tablets (house rules still work for dealer and brush). Rooms that set a
coalition group id by hand only see alerts from rooms with an owner in common.
SVG logos can no longer be uploaded (existing SVG logos stay as stored).

## What Was Read, Plainly

| How it was read | Files |
|---|---|
| line: every statement read | `settings/logo`, `notifications/push-subscribe`, `notifications/subscribe`, `notifications/my`, `members/search`, `responsible-gaming/check/[playerId]`, `responsible-gaming/coalition-alerts`, `compliance/self-exclusion` (handler and POST paths), `incidents/[id]/resolve`, `tables/house-rules`, `kiosk/tournament-register` (handler), `leagues/[id]/index` (GET), `home-games/approve-rsvp` (from the lookup on), `home-games/join/[code]` (GET), `auth/sso-exchange`, `commander/verify-sms`, `broadcasts/fill-table` (handler), `checkin/self` (lookups and response) |
| part: the handlers or blocks named | `displays/index`, `displays/[deviceId]/config`, `admin/venues/[id]/settings`, `members/loyalty-sync`, `responsible-gaming/exclusion` (GET, PATCH heads), `responsible-gaming/limits` (auth), `broadcasts/weekly-recap` (handler head), `memberships/auto-renew` (auth: already manager-only, no change), `onboarding/request`, `staff/generate-claim`, `staff/venue/[venueId]`, `ai/wait-time/[venueId]`, `ai/recommendations/[playerId]`, `venues/[id]/analytics`, `player/table-concierge`, `floor/requests` (POST/PATCH), `public/embed-feed` and `public/venue-live-snapshot` (selects only), `venues/index` (selects), `exports/index` and `src/lib/commander/reportExport.js` (`escapeCsvCell`) |
| scanned only (guards, roles, venue scoping, `select('*')`) | every other file under auth, billing, staff, devices, tax, compliance, incidents, memberships, onboarding, player, checkin, floor, freerolls, high-hands, broadcasts, distribution, commander, venues, responsible-gaming, squads, marketplace, leagues, leaderboards, ai, profile, public, hands |
| not opened | Lane E's scan-only list except the files named above (admin/pilots, admin/group-dashboard, displays/room-board, report bodies, home-games rsvp, reviews, announcements, members, recurring, rsvps/[id]), and the root-level files of `pages/api` |

Checked and left unchanged: `exports/index` already escapes formula cells
(leading `= + - @ tab CR` get a quote) through `reportExport.escapeCsvCell`;
`home-games/join/[code]` already returns `toPublicGroup` (no settings);
`memberships/auto-renew` POST already refuses non-managers.

## Left (Confirmed, Not Fixed Here)

- `player/table-concierge.js` POST is public by design (table QR). Anyone can
  fill a room's 100-entry queue and push real requests out; it also rewrites
  the whole `desk_customization` from a stale read (lost update against vault
  and chip-fill writes). The same read-modify-write of `desk_customization`
  is in `tables/house-rules`, `push-subscribe` and `coalition-alerts`. Needs a
  table QR capability and a per-key update; product and schema work.
- `commander/verify-sms.js` returns `valid: true` but records nothing; whoever
  consumes it trusts the client. Not traced further.
- `onboarding/request.js`: no length caps on free-text lead fields and it
  emails any address given (in-memory 3 per minute per address only).
- `home-games/approve-rsvp.js` approves past `max_players`. Product rule.
