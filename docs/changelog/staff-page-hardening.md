# Staff page: every defect found after the redesign, its cause, and what stops it coming back

2026-12-23. Follow-up to `staff-page-simplified.md` (#844). Owner order: finish
everything, fix at the root, then find why each one broke and harden it.

| What was wrong | Why it happened | Fix | What stops it now |
| --- | --- | --- | --- |
| Scanning a badge while Edit was open changed whose form it was but kept the first person's details, so Save wrote them onto the second person. Same with a half-filled Add form | The form loads its fields once, when it mounts, and was reused for the next person; the scan listener never asked what was open | The form is keyed by person; `staffScanAction` refuses a scan while any form is open | `staffPageRules.test.js`; browser test with real scanner keystrokes |
| Saving one field could undo another desk's change (role, permissions, Active Status) | Save sent every field as it was when the form opened | `changedStaffFields` sends only what was changed; nothing changed sends nothing | Same two tests assert the exact request |
| Sync To Dealer Roster always said "Already Up To Date", even after adding dealers or failing | The page read `created_count`; the API has always sent `synced_count` and `failed_count` | `dealerSyncMessage` reads the API's fields and reports failures; other open screens refresh | `staffPageRules.test.js`, browser test |
| The linked card number never showed | It was only added to `GET /api/staff`; the page reads `GET /api/staff/venue/[venueId]` | One helper, `staffMemberLinks.js`, used by both. It looks up the listed people instead of the club's first 500 members | `staffApiHardening.test.js` runs the endpoint the page uses |
| Staff with a connected account (23 rows on `user_id`) were shown as Not Linked | The page looked at `linked_user_id` only; the rest of the app accepts either | The roster returns `user_id` and Edit accepts either | Browser test |
| The badge tester in Settings lost its scan: Edit opened instead | One listener for the whole page, written before the tester existed | With Settings open the scan goes to the tester | Rules test, browser test |
| An unknown badge typed its code into search and emptied the list; a known one left the list filtered after closing | Search was used as the message | A message says the badge is not on your staff; search is left alone | Browser test |
| Deactivating was logged as a plain update | The switch goes through PATCH, which had one log action | PATCH logs a removal when it switches somebody off | `staffApiHardening.test.js` |
| The last owner could take another role and lock the club out of owner tools | The permission rule returns early for owners | PATCH refuses with `LAST_OWNER` | `staffApiHardening.test.js` |
| An unlisted role was labelled Brush | The fallback was "item 4 of the role list" | The row's own role is shown | Reviewed in code |
| Long names were cut off on phones | One line, shared with two keys | Names wrap; keys stack on phones | Browser test at 390px: whole name, no broken word |
| "Rotate Badge QR" for somebody with no badge (14 active staff today) | Written for people who already had one | It reads `Create Badge` | Browser test |

Also simpler: Add and Edit open on name, role, PIN (and Active Status and badge
when editing). Email, phone, government ID, account link and permissions are
behind one `More Details` key.

The badge test existed twice (button and Enter), word for word; it is one
function now. The API tests were run against the previous API code first and
three of the four failed there, as they should. The fourth pins the
self-deactivation rule from #844.

Spanish entries sit beside the page's other entries, not at the end of
`staff-es.json`: adding at the end is what made #844 conflict with the next PR.
