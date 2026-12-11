# 2026-12-11 TV hub device control (swarm lane 2)

Branch `claude/tv-hub-device-control`.

## What was missing

- A screen row on the TV Displays hub could only be copied, previewed or opened. Putting it on a paired TV meant finding the TV under Connected TVs & Devices and changing its mode there.
- A TV that stopped checking in only turned grey. Nothing said since when, the heading showed only "x/y Online", and nothing outside the hub mentioned it.
- There was no way back to a known state after takeovers and hand changes, short of editing every TV.
- A TV showed the same screen all day and at full brightness when the room was closed.
- The waitlist board colour editor had "Reset Colors To Defaults" but no SmarterDesign standard look.

## What changed

1. **Send To TV** on every screen row (`pages/commander/displays/index.js`, `src/components/commander/displays/TvDeviceControls.jsx`). It lists the paired TVs (offline ones are marked) and choosing one PATCHes `display_mode` (plus `clock_tournament_id` for a tournament clock) through the existing `/api/displays/:deviceId/config` route. It shows Sending, then "Sent To <TV>" or "Not Sent: <reason>", with a toast. It is disabled with a reason when no TV is paired. Rows that are not a TV mode (lobby, player table views, structure and seating charts, combined split screens) show "Send To TV: Link Only", disabled with a reason, because a paired TV follows a display mode and those screens have none (a combined layout would lose its layout on the TV's redirect).
2. **TV offline alert.** On the hub, an offline device shows "Offline Since <venue-local time>" (or "Never Connected") in red, and the heading adds an "N Offline" badge. Offline is the existing server rule: no heartbeat for two minutes. On the dashboard, `src/components/commander/dashboard/TvOfflineAlert.jsx` (one line added to `pages/commander/dashboard.js`) reads the existing `/api/displays/status` route every 60 s and shows one red line, "1 Room TV Is Offline. Check TV Displays", linking to the hub. TVs only (tv, monitor, projector), not table tablets. No SMS, push or external alerting.
3. **Reset All TVs To Standard** in Room-Wide TV Controls, behind a confirm. It is a new `reset_all_tvs` action on the existing `POST /api/displays/takeover`, which already requires owner or manager (`guardManager`), the same rule as the takeover clear it includes. In one request it expires the active takeover, writes the cleared takeover with a new reload nonce (so open TVs reload at once), sets every paired TV in the room (not tablets) to its standard, and logs `tv_fleet_reset`. It answers a result for each device, and the hub lists each TV as reset or failed. Non-manager staff see the button disabled with a reason. Each TV row also has **Save As Standard** (`save_as_standard: true` on the config PATCH), which stores the TV's current mode, playlist and interval in `config.standard`. A TV with no saved standard resets to the pairing default playlist (Waitlist, High Hand, Promotions, 30 s).
4. **Time-of-day schedule and Dim When Room Is Closed.** Each TV row has a Time-Of-Day Schedule editor: up to 4 named time ranges, each mapped to a screen or a playlist, plus closed hours and "Dim When Room Is Closed". It is stored in the existing `commander_table_displays.config` JSON as `config.tv_schedule` (merged; other config keys are kept). The schedule is evaluated lazily in `src/lib/commander/tvSchedule.js` when the TV polls `GET /api/displays/:deviceId/config`: `display_mode` and `rotation_screens` in the response are what the TV should show now, the stored values are kept as `stored_display_mode` and `stored_rotation_screens`, and the response adds `dimmed`, `schedule_slot` and `schedule_held`. `GET /api/displays/:deviceId/content` uses the same evaluation and adds `dimmed` and `schedule_slot`. Times are venue-local and use the existing venue time zone helpers (`fetchVenueTimeZone`, `zonedParts`, `zonedTimeToDate`).
5. **Use SmarterDesign Standard** in the waitlist desk's Desk Customization colours tab (`src/components/commander/waitlist/WaitlistSecondaryModals.jsx`, `src/lib/commander/waitlistBoardPreset.js`). One click sets the six board colour keys to Cobalt headers (#1981EC), Silver accent (#BDD0E2), Ink background (#040D18), Surface bars (#0A1829), Frost text (#F2F7FF) and Slate borders (#445E77), all approved swatches. Logo, ticker, game types, font size and any other key are untouched. The desk behind the dialog previews the change live, the button shows a mini board swatch, and Save keeps it, as with the existing colour controls.

The hub's "?" help has four new steps covering these.

## Decisions

- **Open hours are not stored in a usable form.** `poker_venues.hours`, `hours_weekday` and `hours_weekend` are free text ("Open 24/7", "10AM - 4AM"), so they are not parsed. Closed hours are marked on each TV's schedule instead.
- **A screen sent by hand during a time range holds** until that range ends (`config.schedule_hold_at`, set by the config PATCH when a schedule is on). Without this, Send To TV would look broken during a scheduled range. Reset All TVs drops the hold so the schedule resumes.
- **Reset keeps schedules.** The standard screen is what a TV shows outside its time ranges. Reset returns the base screen and the schedule still applies at its times.
- **First matching range wins** when ranges overlap. A range whose start equals its end is refused. Ranges are half-open [start, end), and a range with end before start crosses midnight.
- **DST:** ranges are wall-clock minutes of the venue-local day, so they follow the clock across both changes. A hold's range start is found with `zonedTimeToDate` (the later valid instant in a spring-forward gap, the first in a fall-back overlap).
- **Reset as one server action**, not N client PATCHes, so the takeover clear and the TV changes share the manager-only rule and one request, and the reload nonce goes out with them.
- Send To TV changes only `display_mode`, not the playlist, so switching back to Auto-Rotate keeps the playlist.

## Tests

- `tests/unit/lane2-tv-device-control.test.js` (22): time evaluation across midnight, both 2026 US DST changes (Mar 8, Nov 1) and two zones; hold semantics; schedule validation; offline rule; the real config route (schedule merge and clear, Save As Standard, hold, role refusal, GET evaluation with a fixed clock); the real takeover route (`reset_all_tvs` refused for floor, per-device results for manager, tablets and other rooms untouched, takeover cleared, other desk keys kept); the preset (approved swatches, colours only).
- `tests/e2e/tv-hub-device-control.spec.ts` (7, Chromium, synthetic API fixtures): Send To TV success, server refusal and no-TV states; Offline Since in venue time, offline count and the dashboard alert link; Reset confirm and per-device results; the floor role disabled state; saving a schedule.

## Not done / needs another lane

- **The TV pages do not dim yet.** The TV pages are another lane's files. The config response already carries what they need (see the PR description). `useDisplayHeartbeat` already follows the scheduled `display_mode` and `rotation_screens`, because the response answers them, so scheduled screens work on TVs without a TV page change.
