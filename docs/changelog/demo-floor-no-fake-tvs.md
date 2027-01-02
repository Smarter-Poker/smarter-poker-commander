# Sample Floor No Longer Invents Or Stamps TVs (2027-01-02)

Symptom: the Club JAQK dashboard said "3 Room TVs Are Offline" with two TVs
paired and both online.

Cause: `syncClubJaqkChurnCompsActivityStreamingAndReports` inserted three
made-up TVs and two made-up tablets into `commander_table_displays` for venue
1996, the same room that has the real Fire TVs. Each 15-minute run then set
`is_online`, `last_heartbeat`, `reported_at` and `clock_tournament_id` on every
display in the room. The made-up TVs aged out two minutes after each run and
were counted offline. The same stamp could show a real TV online while it was off.

Fix:

- The sample floor never inserts a display or writes a heartbeat.
- It still moves an unlocked clock TV off a finished sample event, because a
  pinned clock does not advance by itself. It writes only the event.
- The made-up "65-Inch Waitlist TV" is gone from hardware telemetry.
- Device Inventory and Ops Telemetry trusted a stored `is_online` flag that is
  never cleared on power loss. Both now use the two-minute heartbeat window the
  dashboard and TV Displays page use.

Guard: `tests/unit/demoSeederLeavesRealTvsAlone.law.test.js`.
