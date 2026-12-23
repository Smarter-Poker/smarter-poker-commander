# Director panels do what they say (2026-12-23)

An audit found Tournament Director panels that reported success for things that
did not happen, showed zeros because nothing wrote the fields they read, or did
damage. Each fault, why it broke, the fix, and the test that holds it. "Server"
is `tests/unit/directorPanelsServer.test.js` (real handlers), "UI" is
`tests/unit/directorPanelsUi.test.js` (real panels, rendered and pressed).

1. **Execute Redraw.** A second redraw lived in the clock route. It seated
   whatever list the browser sent (alternates and cancelled entries included),
   invented tables 1 to N, cleared every seat and logged write errors without
   reporting them. Removed. The button now asks first and posts
   `/seat-draw {redraw_all: true}`. That flag was sent by the Tables page too,
   but `seat-draw.js` never read it, so Full Redraw there only ever answered
   "Every Entry Already Has A Seat". It is now implemented: seated players only,
   assigned tables only, locked seats stay, keep-apart honoured, and if one seat
   cannot be written everyone goes back (`tournamentRedraw.js`).
   Tests: Server 1, UI 1.
2. **Reconcile Clock.** A browser snapshot (level defaulting to 1) was written
   over the server clock after a Wi-Fi drop. The server clock never stops, so the
   write path is gone and the button only reads the clock again.
   Tests: Server 2, UI 2.
3. **Mystery vault lock.** `lock_vault` did not exist and the page ignored every
   answer, flipping a local flag. Implemented, with one server rule for the vault
   (`mysteryVaultState.js`) that the page displays. A vault that opened by its own
   activation rule refuses the lock (409), because the knockout payout in the
   database opens by that rule as well. Tests: Server 3, UI 3.
4. **Shift Handoff And P&L.** The panel sent `wave5_cage_shift_handoff` and
   `cash_crossover_rake`; the allowlist and the report use `wave5_cage_shift` and
   `estimated_cash_crossover_rake`, so every save answered 400. Names are shared
   and validated in `wave5Settings.js`. The report returns the saved inputs, the
   Reports page reads them under every tab, and Save is off until they are read,
   so zeros cannot overwrite a saved handoff. Figures that come from the ledger
   are no longer editable: the report always ignored the edits.
   Tests: Server 4/5, UI 4.
5. **Separation Pair and Zone Settings.** Always 400 (keys not allowed). The pair
   editor duplicated Keep Apart on the same page and is removed; the overflow
   table number is saved and validated. Tests: Server 4/5, UI 5.
6. **Pause All.** The query skipped `final_table` and `hand_for_hand`, resume
   demoted every event to `running`, and the drawer read a count field that is not
   returned. Tests: Server 6, UI 6.
7. **Lifecycle messages.** The button recorded a stage without sending, which
   stopped the scheduled job. The job could not send either: it looked for
   `metadata.push_token` and `metadata.player_phone`, which nothing writes, and
   stamped the stage regardless. Both now use `tournamentLifecycle.js`: linked
   players by push, once per player, honouring push preferences, event mute and
   self-exclusion; a stage is recorded only after a delivery; three tries at most;
   practice rooms skipped. A phone number typed at the desk is unverified, so it
   counts as suppressed, as in `tournamentAlerts.js`. Tests: Server 7, UI 7.
8. **Permanent zeros.** The clock page never asks for entries, so the clock feed's
   floor plan, seat meter and integrity strip were computed from nothing. They are
   now worked out from the floor view the page already has (`tdClockPanels.js`).
   The integrity strip is now a Seating Check for the two things that can be
   known. Last-Longer (no screen could enrol anyone) is removed.
   Tests: UI 8.
9. **Pre-Flight and Hardware.** Read `settings.wave5_hardware`, which nothing
   writes. Both now show `/readiness`. The printer check had no source and is
   gone. `/readiness` matched tablets by a column it did not select, so it judged
   the whole room; it now matches by table number. Tests: Server 9, UI 9.
10. **PA preset and Advance Game.** Said Done on failure. Advance Game also moved
    one hand, not one game, and the banner ignored the saved rotation.
    Tests: Server 10, UI 3/10.
11. **Record Comp Accrual, Emit Webhook.** Wrote a note nobody reads. Removed,
    screen and server. Tests: Server 11, UI 11.
12. **Form 5754 shares.** Always filed under the first live entry, with the entry
    id in `player_id`. The director chooses the player; the server requires the
    entry and reads the player from it. Tests: Server 12, UI 12.
13. **Pulse and P&L.** Read names the report does not send. Tests: UI 13.
14. **Room PA Soundcheck.** Posted an action the takeover route refuses and showed
    success. It now rings each online TV and names any that refused, are muted or
    are blocked. Tests: UI 14.

## Found while putting the branches together

- **Two saves in the same millisecond could erase each other.** `applyTournamentSettingsPatch` writes only if `updated_at` is unchanged, but stamped the row with the current time, which can equal the stamp it read. Two tables finishing a hand together lost one. The new stamp is always later than the one read. Guard: `tournament-clock-is-never-overwritten.test.js`.
- **Automatic Player Reminders is a room switch, off by default** (Tournament Settings, Tournament Tools). The scheduled reminders never reached anyone before; repairing them must not start messaging players nobody chose to message. The Director's own Send button works either way. Guard: `tournamentToolSwitches.test.js`, `directorPanelsServer.test.js`.
