# The weekly owner email leaves a record, and a manager can send it (2026-12-07)

## What happened

The first Monday run (7:00 AM Central, 2026-12-07) sent nothing. The main
site's digest did run and did call Commander, but the only trace of the
answer was a console warning, and the hosting logs had already expired by
the time anyone looked. Nobody can say why it failed.

## What changed

- Every call to `/api/internal/weekly-owner-report` that carries a relay
  ticket is recorded in `cron_execution_log` as
  `/commander/internal/weekly-owner-report`, including a refused ticket (with
  the reason: expired, bad signature, malformed) and a failed send (with the
  provider's message). The hub's watchdogs read that table.
- A manager can send their own room's report from Settings, Notifications:
  "Send Last Week's Report Now". It goes through the normal manager guard,
  only ever covers the manager's own room, and sends again even if the week
  was already sent. This also splits the problem: if the button works and the
  Monday run does not, the fault is between the two sites.
