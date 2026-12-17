# Tournament list: the unfiltered window is anchored on now

2026-12-17

## What was wrong

`GET /api/commander/tournaments?venue_id=...` with no other parameter read
`ORDER BY scheduled_start ASC LIMIT 50` (`listTournaments` in
`pages/api/tournaments/index.js`). That is the venue's 50 OLDEST tournaments.
A venue past 50 events therefore received only history, and every caller that
then filtered the rows for open or running statuses found none. The Cashier's
Tournament Registration dialog listed nothing to register for; the kiosk,
lobby, dashboard pulse bar, print station, stream overlay picker, combined and
split clock displays and the flight merge dialog read the same window.
Nothing in the response said rows had been left out.

A second, separate fault: a tournament left in `scheduled` or `registration`
days after its start was returned like any open event, with nothing to tell a
client it had never run.

## What changed

1. **Default window.** When the caller names no `sort`, no `status`, no
   `from_date`/`to_date` and is not the manager view, the list is now:
   running events and events starting from 24 hours ago onward (soonest
   first), then everything else (finished, cancelled, left-behind schedules),
   most recent first, up to `limit`. Two disjoint reads that together cover
   the venue. Applies to staff and signed-out callers and to `format=ics`.
2. **Truncation is reported.** Every non-manager JSON response carries
   `data.truncated` (boolean) and `data.list_window` (`current_first` or
   `requested`). Staff callers also get `data.total_count` (number, or `null`
   when the database returned no count; a full page is then reported as
   truncated). The manager view is unchanged: it pages by `next_cursor`.
3. **`is_stale_schedule`.** Every row returned to venue staff (default,
   filtered and manager lists) carries `is_stale_schedule: true` when status
   is `scheduled` or `registration` and `scheduled_start` is more than 24
   hours in the past, `false` otherwise. Read-only: no status or row is
   written. Exported as `isStaleSchedule(row, nowMs)` / `STALE_SCHEDULE_MS`.

## What did not change

A caller that sends `sort`, `status`, `from_date` or `to_date` gets the same
single ordered read as before, with the same `limit` default (50) and cap
(500). `view=manager` cursor paging, the cross-venue list (no `venue_id`),
`festival_summary` and `schedule_embed` are untouched apart from the added
fields above.

## Tests

`tests/unit/tournamentListDefaultWindow.test.js` (19 tests; 14 fail against
the previous handler).

## Limits

The two PostgREST `or` filters were exercised against an in-memory stand-in,
not a live database.
