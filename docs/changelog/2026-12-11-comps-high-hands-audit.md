# Comps And High Hands Page Audit (2026-12-11)

Every button, form, filter, export and modal on `/commander/comps` and
`/commander/high-hands` was traced from the page to its API route and back.
This is what was wrong and what changed. No schema change, no vendor change.

## Comps

| What A User Saw | Cause | Change |
| --- | --- | --- |
| Voiding a one-day membership comp expired a member who had paid for a year. | `voidComp` set `membership_status: 'expired'` and `membership_expires: now` for every membership comp. | A membership comp now writes its days at the start of the ledger notes (`30 days - ...`). A void takes only those days off; the membership ends only when nothing is left. Older rows are read from the reason (`Free Membership - 30 Days`, or the page's duration labels). A row that does not say ends the membership as before. `src/lib/commander/compRules.js`, `pages/api/comps/balances.js`. |
| Redeeming comps for Cash Time in a room with no time billing rate took the comp dollars and credited no table time. | `redeem.js` computed 0 minutes and still ran the ledger write. | The route answers 400 before anything is taken. The page disables the button and says why once settings have loaded. |
| A voided redemption showed in the Comp Log as `-$6.00` in red, and the PIN prompt said "Reverse $6.00 From" the member. The void gives the comps back. | The log printed `-` for every void row. | The sign comes from the row (`compLogSign`); the prompt says the amount is returned to the member. |
| The Comp Log stopped at 100 rows ("Showing 100 Of 340") with no way to see the rest, and the CSV held only those 100. | The page asked for `limit=100` and never asked again. | "Show More" loads 100 more at a time up to the 500 one request returns, then says to narrow the dates. |
| Typing in the Comp Log search could leave the results of an earlier, slower request on screen. | One request per keystroke, no ordering. | The search is debounced and only the newest request may write to the page. |
| Member search showed nothing at all for a name with no match, or when the search failed. | No empty state; errors only went to the console. | "No Members Found" for a search that came back empty; a toast when the search fails. |
| A Per Session, Tournament or Bonus comp rate was listed as `$5.00/hr`. | The form always sent `unit_label: 'hr'`. | Choosing the type sets the unit (`hr`, `session`, `entry`, `bonus`). |
| The Enable/Disable PIN prompt did not say which rate or which way. | Generic subtitle. | It names the rate and the action. |
| A second Void could be started while one was in flight. | No busy state. | Void buttons lock and the row says "Working..." until the answer arrives. |
| A receipt could print "New Comp Balance: $0.00" when the answer carried no balance. | `asNumber(null)` is 0. | A missing balance falls back to the member's balance plus the award. |

Dashboard totals: the KPI read is now ordered newest first, so if a room has
more rows than one read returns, the rows left out are the oldest and Today and
This Week stay right. All-Time is still bounded by that read (see Not Done).

## High Hands

| What A User Saw | Cause | Change |
| --- | --- | --- |
| When saving a hand failed, the reason appeared on the page behind the Record High Hand modal, dimmed and partly covered. | The only message banner is on the page. | The modal shows the error above its buttons. |
| Floor and dual rate staff saw Mark Paid, Delete, Close Period and Rollover, and each one failed with a role error. | The routes allow owner and manager only; the page showed the buttons to everyone. | Those controls are disabled with the reason for other roles; Delete and Verify are shown only to roles that can use them. |
| Editing the Description after picking cards was ignored; clicking a Hand Rank after picking cards did nothing. | Submit always used the evaluator's text and score. | The typed description is saved. The rank buttons are disabled with "Set From The Cards Picked" while cards decide the rank. |
| The interval countdown and "Off Schedule" were wrong on a device in another time zone. | It read the device clock against the room's start and end times. | It reads the clock in the venue time zone. Moved to `src/lib/commander/highHandCountdown.js` so it can be tested. |
| Export CSV downloaded an empty file when there was nothing to export. | No disabled state. | Disabled with a reason. |
| (Not reachable today.) The form pre-fills a prize, which the route refuses from a role below supervisor. | The layout only lets owner, manager, dual rate and floor onto the page, and all four may set a prize. | The prize, Auto-Verify and Publish are tied to the supervisor roles anyway, so the form stays right if the page is opened to more roles. |
| The Pool Ledger told non-managers "Manager Role Required To Post Entries" and then let them submit and fail. | The button was not tied to the role. | The button is disabled for them. |

## Tests

`tests/unit/comps-high-hands-audit.test.js` (20 tests): the pure rules, the
real `comps/balances` handler against the in-memory database (two of them fail
against the pre-fix handler), the countdown in a venue time zone, and source
pins for the page wiring. `tests/unit/cmda-comp-redeem-time-ceiling.test.js`:
the no-rate case now expects a refusal with nothing taken (it used to pin the
200 that took the comps).

## Not Done

- A hand recorded as verified by mistake cannot be removed by anyone: the
  delete route refuses verified hands and there is no un-verify. Changing that
  is a policy decision about settled records.
- Comp rates are stored and listed, but nothing in this repository reads them
  when comps are earned. Whether a database function does was not checked.
- All-Time Awarded and Total Redeemed come from one read of up to 5000 rows.
  A room past that, or past the database's own row cap, needs a sum in SQL.
- Weekday and Happy Hour multipliers are saved with a rate but have no fields
  in the form.
