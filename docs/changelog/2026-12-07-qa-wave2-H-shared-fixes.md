# QA wave 2, agent H: shared-file fixes (2026-12-07)

- **D-1 Manager override at a lower-role terminal.** A manager PIN typed at the
  lock of a page the terminal's role cannot open now starts a manager override:
  verify-pin (`purpose: 'override'`) returns the manager's signed session dated
  to expire 15 minutes later (session_ts is inside the HMAC), the client keeps it
  in sessionStorage scoped to that page family (`lib/commander/staffOverride.js`)
  and `getStaffSession()` sends it for that page only. The page reloads so every
  call uses it; a bar shows who is overriding and until when, with End Override.
  The old unlock flag alone no longer opens a page the role cannot reach.
  Activity shows a refused feed as an error, not an empty feed.
- **A15** Kiosk, lobby, check-in, waitlist status, player/dealer/table tablets,
  tournament public/TV screens and every `/commander/displays/*` TV render with
  no global header and no staff menu (`isPublicScreenRoute` in `_app.js`).
- **A16 / B-22** The Quick Jump toolbar reserves its own height at the bottom of
  every page and lifts above a page's fixed bottom bar
  (`lib/commander/quickJumpDock.js`). The maintenance page patch is gone. The TD
  Activity Log opens from the header icon row instead of a floating button.
- **B-04 / B-25** Create Tournament: rebuy/add-on prices and chips prefill from
  the buy-in and starting stack and cannot save as 0; the default structure and
  all templates pass the structure check (no 200/300 or 300/500 levels);
  `broadcast_to_smarter` follows the Post To Club Page switch. The dialog (and
  three other modals) got a real panel surface (`cmd-panel` has no styles).
- **A27** `/favicon.ico` added (the app icon); it was the one 404 on every page.
- **D-13** A plan lock is enforced on the page: an upgrade card linking to
  Settings > Plan & Billing replaces the page. A room with no recorded plan keeps
  every page. No API is locked.
- **O-8** Add Member starts on No Plan. **B-29** the cashier may open the TD
  Results screen (only that screen under /commander/td).

Vendor files are mirrored on Smarter-Poker/commander-shared branch
`qa/wave2-H-20261207`. Tests: `tests/unit/qaWave2H.law.test.js`.
