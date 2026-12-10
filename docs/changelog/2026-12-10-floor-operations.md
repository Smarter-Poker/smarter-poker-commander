# Tables and Floor operations

The dashboard restores a bookmarked floor category after sign-in. Needs Attention links staff to urgent calls, tables without dealers and available must-move transfers. Shift Handoff includes outstanding floor work. Tables links to Must-Move, and existing Must-Move bookmarks still open the transfer desk.

The map finder opens a table and keeps its context when staff move into assignments, dealer coverage, cash setup or tablet preview. Staff can fit the room, edit its layout, save or discard changes. Unknown occupancy stays visible when the floor can verify a count but cannot identify a chair.

Cash opening, dealer pushes, bulk allocation and must-move transfers use room-scoped database transactions. A retried request can recover its original result. Staff see which waitlist entries were marked called and how many notifications were confirmed. Tablet preview is available without pairing the operator's browser. A paired tablet reuses its credential when it sends a queued request after reconnecting.

## Verification

The existing CI PostgreSQL step installs the migration on a disposable schema, exercises conflicting operations, and checks the resulting seats, timers, players and dealer shifts. The dashboard browser suite covers the map, tablet and operator views, review screens and return navigation.

On the physical Android and Apple tablets, use an isolated beta room on camper internet. Pair each tablet to its assigned table and confirm its identity in Table Tablets. Disconnect one tablet, submit a service request, reconnect, and check that the floor receives one request for the correct table. Resolve a floor call from a second operator session and verify the result after reloading the tablet. Record the device, browser, room and observed result for each run.
