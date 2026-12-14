# Tournament Clock Builder, Phase 5: Phone View Behind The Clock QR And The Clock Tiles Stream Overlay

The second slice of Phase 5 (sponsor scheduling and the Sponsor Report shipped separately).

## What A Room Can Do

- **Phone view** (`/commander/tournaments/[id]/phone`). The QR on the tournament clock now opens a phone page: level, a live countdown, current blinds and ante, the next level, players remaining (of total entries), average stack (with big blinds), prize pool, places paid, payouts (first nine, then Show All Payouts) and the room's own clock tiles in one column. It reads the clock every ten seconds and on returning to the page, and counts down in between. No sign-in. A Spanish phone (or `?lang=es`) gets Spanish labels. The public tournament page the QR used to open is unchanged and still reachable.
- **Clock tiles stream overlay** (`/commander/displays/stream-overlay?mode=clock`). The existing stream overlay page gains a clock mode for OBS and vMix 1920 x 1080 browser sources: level and time, current blinds, and either a chosen set of tiles (`tiles=`) or a clock preset's tiles (`preset=`, any preset of the event's own room; default the event's preset). Placements: Lower Third, Top Bar, or Corner (top or bottom, left or right), all inside the 5 percent title-safe area. Transparent background (or `bg=chroma`). The stage scales to the browser source size. Each card carries the clock's bevelled steel frame, accent glow, inset highlight and cast shadow. The classic overlay is unchanged without `mode=clock`.
- **Link builder.** The Streaming page has a Clock Tiles Overlay panel: tournament, Clock Preset or Choose Tiles, Placement and corner, Background, Copy Overlay URL and Open Overlay.

## Privacy

The phone view and the overlay read only the public feeds, with no staff session and no TV credential (`credentials: 'omit'`), even in a browser that is signed in to Commander. Every player name they can show (chip leaders, last player eliminated, league standings) is therefore the public alias the feed gives a stranger. Sponsor logos, room images and announcements need a room credential and are left out of both. The public clock feed now takes `preset_id` for the overlay; the lookup stays scoped to the event's own room, so another room's preset reads as none.

## Spanish

New TV words (Live, Final Table, Clock Paused, Show All Payouts and others) are in `tvBilingual.js`; the link builder's labels are in `staff-es.json`, and the Spanish coverage law now covers it.

No migration. No vendored file, dependency or financial path changed.

## Tests

- `tests/unit/clockPublicViews.test.js`: the view model from the public feed (level, time, blinds, next level, field, payouts, room tiles without the core ones or credential-only tiles), Show When rules, paused and running countdowns, the feed query, overlay options, cards per placement and the link; wiring (clock mode, the QR target, no credentials sent); the feed's preset choice scoped to the room; aliases only without a credential, full names still for the room's own staff.
- `tests/e2e/clock-phone-overlay.spec.ts` (production build): the phone view at 390 x 844 (no overflow, one column, readable sizes, payouts expand, live countdown and a live change from the next read, no credential headers, aliases only); a Spanish phone; the overlay at 1920 x 1080 in Lower Third, Top Bar and Corner (transparent page and transparent PNG corners, every card inside the title-safe area with its frame and no clipped text); chroma and Spanish; the Streaming page link builder.
