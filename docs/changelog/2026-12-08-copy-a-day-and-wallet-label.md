# 2026-12-08: Copy A Day, a director check on copying, an honest wallet label

## Copy A Day (Table Captain "Copy Days")
- New `POST /api/commander/tournaments/copy-day` and a "Copy A Day" button on the Tournaments screen (`CopyDayModal.jsx`, loaded only when opened).
- Copies every non-cancelled event of one venue business day to 1-14 other days (once, daily or weekly) at the same wall-clock time at the venue. It is DST-safe, and an event after midnight stays after midnight.
- A copy whose name and start already exist is skipped, so a double press never duplicates a schedule.
- What a copy carries now lives in one place, `src/lib/commander/tournamentClone.js`, which both the single-event copy and Copy A Day use. The column list there has been wrong three times before; two copies of it would drift.

## Copying is a director action
`/api/commander/tournaments/[id]/clone` used `guardStaff` only, so a dealer or cashier session could create tournaments by copying one. Every other tournament-directing route uses `denyNonDirector` (2026-12-07 sweep B). Clone and copy-day now do too.

## Wallet pass label
The member screen said "Zero-PII Apple & Google Wallet Format" and "Issue & Download Wallet Pass", but the download is a JSON record that no phone wallet accepts. A real pass needs an Apple Pass Type ID certificate and a Google Wallet issuer account. The screen now says "Phone Wallet Signing Not Set Up" and "Issue Pass Record". Spanish is updated.

## Tests
- `tests/unit/copyDay.law.test.js` (9): DST, after-midnight starts, repeat rules, row building, the venue day copy, no duplicates on repeat, director-only, self-copy and empty-day refusals, and the clone role check before any insert.
- `tests/unit/tournamentQaSweepB.law.test.js` now reads the flight-link logic from the shared library.
