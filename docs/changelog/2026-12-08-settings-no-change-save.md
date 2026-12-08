# 2026-12-08: A settings save that changes nothing writes, logs and pushes nothing

## Found
In the live check after QA Wave 2, The Felt Society (venue 1996, a real public room) showed 36 owner "settings changed" audit entries overnight, about three an hour. All were `{"room_open": true}` with user agent `node`. The source was the login-bridge probe's write-path canary (`src/lib/probe/loginBridgeProbe.mjs`). It signs in as an owner of that room and saves the `room_open` value it just read. Every run upserted the row, wrote an audit entry (visible since the settings audit trail shipped on 2026-12-07) and pushed a refetch to every screen in the room.

## Fix
- `pages/api/settings.js`: an unchanged save returns the current settings with `unchanged: true`. It skips the upsert and the audit entry, and marks the response so no venue push is sent.
- `src/lib/commander/venuePush.js`: new `markNoVenueChange(res)`; a marked response sends no broadcast.
- `src/lib/probe/loginBridgeProbe.mjs`: the comment now says the canary runs on a real room.

## Hardening
- `tests/unit/noChangeSettingsSave.law.test.js`: 4 tests, 3 of which fail on the old code.
- `docs/HARDENING-ROOT-CAUSE-LEDGER.md` Class 11.

## Not changed
The 56 probe audit rows already in `commander_audit_logs` for venue 1996 stay as they are (the audit log is append-only).
