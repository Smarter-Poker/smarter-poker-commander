# Export files move to private Storage, and exports read every page (2026-12-11, round 3 lane 6)

## What changed

- **Export files are no longer kept in the database.** A finished export used
  to be stored as a base64 text blob in `commander_export_jobs.file_url`
  (player names, emails and cash figures in a column every backup carried).
  New exports are written to a private Supabase Storage bucket,
  `commander-exports`, at `<venue_id>/<job_id>.csv` (or `.json`). The job keeps
  only that path in the new `storage_path` column; `file_url` stays empty.
- **Only the server can reach the bucket.** It is private, and a restrictive
  policy refuses every signed-in or anonymous read or write of its objects,
  whatever other storage policy exists. The download route reads the file with
  the service role after its usual checks (manager session, same room, not
  expired, finished) and streams it. A stored path outside the job's own room
  folder is refused.
- **Older exports still download** from `file_url` until their seven days are
  up, as before.
- **Expired files are removed.** `POST /api/internal/purge-expired-export-files`
  removes expired export files through the Storage API (Storage refuses direct
  deletes from its tables, and production has no `pg_net`, so the database's
  own hourly purge cannot do it) and stamps `storage_purged_at` on each job. It
  accepts only a relay ticket signed for `commander-export-purge` and records
  every run in `cron_execution_log` as
  `/commander/internal/purge-expired-export-files`. Each new export also clears
  that room's expired files.
- **Exports read every row, in pages of 1,000.** They used to ask for 10,000
  rows in one request, which the database API cut to 1,000 without saying.
  Every source is now read 1,000 rows at a time until done, up to 250,000 rows.
  An export that stops there is marked `row_limit_reached`, and the Exports
  page says "Row Limit Reached (250,000). Export A Shorter Date Range To Get
  The Rest." both in Recent Exports and in the message after the download.

## Database

Migration `20261211226000_commander_export_storage.sql` adds the three columns
(`storage_path`, `storage_purged_at`, `row_limit_reached`), a partial index for
the purge, the private bucket and the restrictive policy. It changes no
existing row. Proven on PostgreSQL 17 by `scripts/ci/test-export-storage.sh`.

## Still to wire

The World Hub's Open Claw dispatcher needs an hourly relay to the new purge
route (a hub route that mints the `commander-export-purge` relay ticket, the
same way `src/lib/commanderWeeklyReport.mjs` calls the weekly owner report).
Until then expired files are removed whenever the room makes a new export.
