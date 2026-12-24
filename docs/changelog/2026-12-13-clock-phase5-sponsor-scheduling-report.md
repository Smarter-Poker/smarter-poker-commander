# Tournament Clock Builder, Phase 5: Sponsor Scheduling, Screen Time And The Sponsor Report

One slice of Phase 5. A room can now schedule each sponsor, measure what its room TVs really showed, and give a sponsor a report of it. The stream overlay and the phone view behind the clock QR ship separately.

## What A Room Can Do

- **Schedule each sponsor** (Displays, Sponsor And Break Revenue Ad Slots). Share Of Rotation (1x to 10x), Start Date and End Date, and up to four Time Windows per sponsor (days of the week, from and to; a window that ends before it starts runs past midnight, so Fri 18:00 To 02:00 covers early Saturday). No window means all day. Existing sponsors can now be edited. Each row shows its share as a percent of the rotation, its dates and its windows.
- **Every sponsor surface honours it.** The Sponsor Logos clock tile and the sponsor slides on the Promotions and Combined TVs show only sponsors inside their dates and windows, each as often as its share, spread evenly through the cycle (a 3x sponsor never runs as one long block). Equal shares keep the saved order, so rooms that set nothing see the same rotation as before.
- **Screen time.** A paired room TV measures how long each sponsor was actually on its screen and how many times it appeared, per surface (clock tile or sponsor slides). Time stops while the TV page is hidden. The TV sends what it measured every ten minutes and when the page closes.
- **Sponsor Report** (owners and managers). From and To dates (up to 92 days), total screen time, appearances and screens, then per sponsor: screen time, appearances, share of all sponsor screen time and the screens that showed it. Export CSV gives one row per sponsor per screen plus a total row per sponsor. Dates follow the room's business day (time zone and rollover hour). On a phone the report becomes one card per sponsor.

## What Counts And What Does Not

- Only a paired, registered room TV records. The server refuses a staff session, a browser with no TV credential, a table tablet, a TV registered to another room and an unregistered TV. The clock and slide pages never start the meter in a preview or a rehearsal. Editor previews have no meter.
- Sponsor names in the report come from the room's own sponsor records, not from the TV. An id that is not one of the room's sponsors is dropped.
- A TV cannot claim more time than has passed since its last row for that surface (plus five seconds), and one row is at most fifteen minutes.
- No player data is read, sent or stored.

## Stored Shape

- Sponsor slides (`desk_customization.display_slides`) may carry `weight` (2 to 10; 1 is not stored) and `time_windows` (`[{ days, start, end }]`, at most 4). A slide without them is stored exactly as before. The one slide validator checks both on every save.
- Screen time is one `commander_system_log` row per TV per surface per flush: action `sponsor_airtime`, details `{ device_id, screen, surface, sponsors: [{ id, name, seconds, appearances }] }`. The System Info recent activity list leaves these rows out.

No migration. No vendored file, dependency or financial path changed.

## Tests

- `tests/unit/sponsorSchedulingAirtime.test.js`: weights and the even spread, window validation and matching (including past midnight), the stored slide shape, dates and windows on every sponsor reader, the meter (visible time only, part seconds carried), the server check (room sponsors only, names from the room, time cap), the date range, report totals by business date, CSV (formula safe), and the route: a registered TV records; staff, no credential, tablet, other room and unregistered TVs are refused; the time cap; owners and managers get the report, floor staff and other rooms do not.
- `tests/unit/sponsorAirtimeWiring.test.js`: the clock tile announces each sponsor as it turns; a paired TV records both sponsors' measured time with its TV credential and no staff session; a preview, a rehearsal and a screen with no TV credential record nothing; time stops while the page is hidden.
- `tests/e2e/clock-sponsor-scheduling.spec.ts` (production build): share, dates and windows save, edit, refuse a zero-length window and show on the list with 25 / 75 shares; the Sponsor Report loads a chosen range, totals and screens, exports the CSV, and fits a 390px screen; a floor supervisor has no report key; a paired Promotions TV records sponsor screen time and a preview records none.
- The Spanish coverage law now covers the sponsor panel and the report.
