# Urgent floor call phone alerts (2026-12-11)

An urgent floor call still unclaimed (`pending`) after 60 seconds sends a web
push ("Table 7 Urgent Call Unclaimed 1 Min") to the room's floor staff who are
clocked in (open `commander_time_clock` row) and registered on Floor Calls with
Get Phone Alerts. Still unclaimed at 3 minutes, it escalates once to the room's
managers and owners. Tapping opens `/commander/floor-calls?callId=<id>`.

- Never twice: `commander_floor_calls.urgent_alert_stage` (migration
  `20261211200000_commander_floor_call_urgent_alerts.sql`) is moved with one
  conditional UPDATE (`< stage`, still pending and urgent, RETURNING) before
  anything is sent. Proof: `scripts/ci/test-floor-call-alerts.sh` (two
  sessions claiming at once, one wins).
- Quiet when `room_open = false` or when a manager turns Room Phone Alerts off
  (`tc_config.urgent_call_phone_alerts`, on by default; `PUT
  /api/commander/floor-call-alerts`). Calls older than 30 minutes are ignored.
- `push-subscribe` now records `staff_id` on floor registrations. Phones
  registered before this change are not alerted until the staff member taps
  Get Phone Alerts again (the record could not say whose phone it was).
- Scheduling: `POST /api/internal/floor-call-alerts` takes a relay ticket
  (purpose `commander-floor-call-alerts`, SUPABASE_JWT_SECRET, as the weekly
  owner report) from the World Hub dispatcher, every room; or a staff session
  from an open Floor Calls screen, which asks at the moment one of its room's
  urgent calls falls due. The hub side (relay route plus an every-minute
  Open Claw job) is a World Hub change.
