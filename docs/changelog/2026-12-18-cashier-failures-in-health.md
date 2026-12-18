# Cashier failures in the venue health panel; the panel stops calling everything a scan

Date: 2026-12-18

## What was missing
A refused registration or a failed cage write was seen only by the cashier who
got the message. The Venue Scanner & Station Health panel counted successful
scans, so a room whose registrations had started failing looked healthy.

## What was wrong in the panel (found while adding to it)
It counted every `commander_activity_log` row as a scan at the Front Desk:
dealer pushes, floor calls, table transfers. A desk with a dead scanner showed
Healthy with hundreds of "scans", and the stale and reject-rate warnings were
computed over the wrong rows. Root cause: the log gained other event types
after the panel was written, and the panel never said which rows it meant.
It now reads only the types in `SCAN_TELEMETRY_EVENT_TYPES`.

## What was added
- `src/lib/commander/cashierFailureLog.js`, attached in `applyRateLimit` next to
  the venue push, so every current and future refusal in a cage route is counted
  without a writer remembering to. One row per turned-away request: action, code,
  status. Never a name, message text, amount or card.
- Only a request with a staff session we signed is counted. 401, 405 and 429 are
  not: they say nothing about the cage, and a stranger could fill the log.
- The answer waits for the write for at most 600 ms, only when it is a refusal,
  and is sent unchanged if the write fails.
- The panel lists failures (5xx, ours to fix) before refusals (a rule
  answering). If the log cannot be read it says so; it never shows zero.
- The Activity page, floor audit and scan reconciliation leave the counters out.

## Cashier sandbox
`scripts/sandbox/provision-cashier-sandbox.sql` creates the hourly cashier
probe's own room and prints the four Vercel values. The staff row has no
account and no PIN, so nobody can sign in as it.

## Guards
`tests/unit/cashierFailureLog.test.js`.
