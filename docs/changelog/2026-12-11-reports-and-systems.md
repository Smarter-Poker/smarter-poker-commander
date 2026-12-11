# Commander Reports & Systems

Owner request, 2026-12-11: remove the generic glyphs from the summary boxes on the Reports & Systems pages, rebuild Settings, Exports, Downloads and Reputation, decide Marketplace, and audit every page for wiring defects.

## Look

- Summary boxes on every listed page show the value and label only. Reports Hub period comparisons stay in the Shift Packet and printout.
- Settings is rebuilt as eight tabs (side rail on desktop, chip row on phones) with one save model: switches save instantly, everything else waits for the Unsaved Changes bar. The switch matches the Club Arena hamburger menu switch. Default Game and Default Stakes are selects. The dashboard tile and subtitle read Settings.
- Exports is one flow: pick a dataset, pick range and format, download. Frames use the rendered poker-tools art. Downloads preselects the visitor's operating system, has one primary download, and carries a chrome medallion in place of the old banner.
- Reputation has a first-use panel, a roster picker, keyboard star ratings and full review history.
- Marketplace is removed from the dashboard. It has had no bookings or rental orders, and no screen lets a dealer list. The URL still works.

## Defects repaired

- Reports Hub and Revenue windows end at the close of the business day; a bad custom range is refused instead of silently becoming Today; Revenue pages past 5,000 rows.
- Total Overlays is pool minus collected pool (it could never be non-zero before).
- Daily Summary shows Unavailable instead of $0.00 when the cashier ledger fails, counts desk seatings, and uses venue time.
- Staff scorecards no longer print 100% punctuality and cage accuracy from no data; punctuality is measured against posted shifts.
- Player Activity panels follow the selected period. Table Utilization counts sessions that cross the window start. Waitlist Metrics shows No Data instead of 0 Min.
- Tax Compliance annual figures and the 1096 export always cover the full year; payer details save on their own; labels say Generated, not Filed. Thresholds and withholding are unchanged and need separate tax-year validation.
- Churn Prediction reads 365 days of sessions. Activity Feed shows table opens, check-ins and clock punches from their real sources and names any source that failed. Analytics reads the member roster and can fill missing daily rollups.
- Responsible Gaming limits count member-card buy-ins and table time, and still fail closed.
- Close Day withholds readiness and sign-off when a source fails, no longer blanks on background refresh, returns to the checklist if the room changes during sign-off, and labels its step indicator.
- The day close is refused on the server too while a table is open, a time session is running or a name is on the list, and when that cannot be read (`src/lib/commander/roomClear.js`). The screen reloads its checklist when that happens.
- System Info test-data and offline-action panels are styled; the kiosk PIN can be seen as set and removed in Settings.
- Exports marks expired and empty jobs honestly, reports the 10,000-row cap, and refuses empty accounting journals. Room snapshots require every source.
- Reputation reviews send the roster id, start unrated, and no longer show verification badges the API never supplied.
- The PIN gate strips the URL fragment before matching a route. A gated page used to open without the PIN when the address carried a hash. The same fix is prepared for commander-shared and must merge there before the next vendor sync of CommanderLayout.

## Known limits

- Preset report windows start N days before now, not on a business-day boundary (vendored helper).
- The regulatory audit pack hash chain is built at export time.
- Nothing purges expired export files.
