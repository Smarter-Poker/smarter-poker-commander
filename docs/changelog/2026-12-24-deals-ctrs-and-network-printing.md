# 2026-12-24: Tournament deals, CTR tracking and network printing

Last pass of the audit: the payout route, Title 31, the print station and
network printers, and the kiosk.

## Tournament money

| Fault | Why it happened | Fix |
| --- | --- | --- |
| No deal was ever recorded | The screen sent `payouts` to an action that wanted `players`; the 400 was treated as "old server" and another save was used in its place | One request (`PUT ... deal`). The second action and the fallback are gone |
| Money "saved for 1st" went to the chip leader, win or lose | It was added to the first row of the deal, which is in chip order | Kept in `settings.approved_deal.saved_for_first`; the bust route adds it to whoever wins |
| After a deal, a finisher could be shown (and saved with) another player's share | `final_payouts` was read by place | `recordedDeal.js`: a share is found by entry |
| Saving decided places dropped the shares of players still in | The list was replaced by the finishers only | Their rows are kept |
| Approving a deal, or picking a denomination, could overwrite the clock | Both wrote a whole copy of `settings` | Both go through the settings patch |
| Two prize pools for one event | Seven routes each counted the field; half counted waiting alternates, and the bust route counted rebuys of cancelled entries | `prizePoolCounts.js`, used by all of them |
| A waiting alternate could be projected into a paid place | Not excluded from "still playing" | Excluded |
| Two taps could award a milestone seat twice; the voucher printed "AWARDED" for its code; nothing said the player was not entered in the target event | No guard on the update; the code was read from the wrong field | Guarded; real code; the next step is shown and printed |
| A net of exactly $5,000 was not flagged for a W-2G on nine screens | "More than" typed again on each | `isReportable` everywhere. Shared library: commander-shared #223, which also takes backup withholding on the full winnings |

`calculate_deal`, `satellite_preview`, `tax_forms_preview` and
`express_payout_queue` had no caller and were removed.

## Title 31

- CTR players were recorded, and the day 12 and day 15 alerts logged, only when
  a manager opened the report or pressed the button. The nightly job now does
  both (`ctrTracking.js`), going back three closed days. A venue that cannot be
  read fails the run.
- One member rung up under two names was two people. Rows with the same member
  tag or the same name are now one person.
- "FinCEN XML" was not a FinCEN format and would have been rejected. Removed.
  The CSV is labelled a CTR Worksheet, which is what it is.

Known limit: an open CTR whose cash is voided back under $10,000 stays open. A
manager decides whether it is filed.

## Printing

- A network (CloudPRNT) printer could print a job a second printer had, print a
  voided job, mark it printed or put it back in the queue. Every job now needs
  the claim it was offered with, as bounty vouchers already did, and a stale
  Payout Due slip is voided.
- Its text had its own field list, so a Payout Due slip had no player or amount.
  It now prints the same receipt the paper printers do.
- One failed job stopped automatic printing until the page was reloaded.

## Kiosk

`/api/kiosk/buy-time` had no screen and sold time for cash with no ledger row.
Removed. Time is sold at the cage.

Tests: `tournamentDealMoney`, `ctrTracking`, `print-jobs-pos-v2-api`,
`cashierProbeRoutes`, `wave4-kiosk-tablets`, `r4ComplianceCloseDayTax`.
