# 2026-12-14 - Tournament watch (Phase 4)

Every real room's tournaments are now checked automatically, without anyone
opening a screen. The rules are in `src/lib/commander/tournamentWatch.js`. The job
route is `pages/api/internal/tournament-watch.js`, reachable only through the
World Hub's Open Claw relay with a signed, single-purpose ticket. Both runs are
read-only.

## Hourly: live check
For every running, paused or final-table event:
- The room's money report still loads. If it fails, the screens staff are using
  are failing.
- The cage has not paid out more than the prize pool (guarantee and bounties included).
- No more chips are on the tables (or in Day 1 bags) than were ever issued.
  Issued means opening stacks, rebuys and add-ons.

## Nightly at 3:29 AM Chicago: money check
Every event that finished in the last 36 hours must close out with:
- no reconciliation errors;
- nothing over or short.

## When something is wrong
- The run answers 500 and names the event and the problem.
- The run is recorded in `cron_execution_log` as
  `/commander/internal/tournament-watch/live` or `/money`.
- The hub dispatcher pages through its existing critical-job SMS path:
  - live: after 2 failing hours in a row;
  - money: on the first failing night.

## What is skipped
Test events and sandbox rooms.

## Error visibility
In line with CLAUDE.md 3.2, no error-reporting service or new error table was
added. The live check exercises the same reads the tournament screens use, in
every real room, every hour.
