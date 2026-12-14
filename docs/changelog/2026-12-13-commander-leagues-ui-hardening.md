# 2026-12-13 Commander Leagues staff screens hardening

Seventeen confirmed defects in the Poker Leagues staff screens (Leagues page,
League Builder, Season Console, rules poster, TV leaderboard, Members check-in).
Every guard is in `tests/unit/leaguesUiHardening.test.js` (section number = item).
New shared helpers: `src/lib/commander/seasonUi.js` (display rules) and
`src/lib/commander/weeklySchedule.js` (venue-local weekly dates, used by both the
console and `POST /api/commander/tournaments`).

| # | Fix | Root cause | Guard |
|---|-----|-----------|-------|
| 1 | Builder blocks saving a payout ladder over 100% (error shown, Save disabled, page refuses too) | The total was only coloured red; nothing stopped the save | section 1, `payoutLadderError` |
| 2 | Leagues toast is a fixed layer at z-index 100000 | The toast was in page flow, under the Satin scrim (z-index 99999), so console feedback was invisible | section 2 |
| 3 | Schedule weeks keep the same local time in the venue zone; skip dates match the local date; a one-week block and the single-event API path honour skip dates | Weeks were `+ 7 x 86400000 ms` (DST drift), skip dates compared with the UTC date (evening events never matched), the single-event path ignored `skip_dates` | section 3, `weeklyOccurrences` |
| 4 | No-show panel reloads after Seat N Qualifiers | It loaded once per event id; the seat action used `reload: false` and nothing told it to refetch | section 4 (console `revision`) |
| 5 | Championship picker asks for `status=upcoming` from earlier today, soonest first | `status=scheduled&limit=100` ascending started at the oldest stale events and excluded open registration | section 5, `championshipEventsUrl` |
| 6 | Player breakdown reloads after an adjustment or merge | Its effect depended only on the player key | section 6 |
| 7 | Season checklist, revenue, insights and payouts reload after actions | Loaded once on mount | section 7 |
| 8 | Saved templates appear under the template gallery with Use and Delete | Save As Template wrote rows nothing ever read | section 8 |
| 9 | Poster `scan`, `To` and `Place N` translated; English scan line no longer the literal `{T.scan}` | A placeholder was committed as the English value and the footer was hard-coded | section 9 |
| 10 | TV shows the funded pool (`summary.prize_pool`) and the server payout ladder; poll uses `&sync=0` | The TV read `league.prize_pool`, the target, and each 30 s poll re-scored the season | section 10, `leagueTvFunding` |
| 11 | Empty filter line is Title Case | The raw status id was interpolated | section 11, `noLeaguesFoundText` |
| 12 | Dues receipt prints through the shared 80mm cashier receipt (`receiptTemplates`) | A hand-written popup document with its own inline style block | section 12, `duesReceiptPayload` |
| 13 | Money always shows two decimals when there are cents | `maximumFractionDigits` only, so $12.5 | section 13, `formatMoney` |
| 14 | New payout rows are labelled 2nd, 3rd, 11th, 21st ... | Hard-coded `th` suffix | section 14, `ordinal` |
| 15 | Console shows the error with a Retry button when the season does not load | The header stayed on Loading Season with no way back | section 15 |
| 16 | Check-in league strip clears at each new check-in, names the player and can be dismissed | It was only ever replaced on success, never cleared, and did not say whose standing it was | section 16 |
| 17 | Builder sends `scoring_system` only when the formula actually changed, using the server's comparison, with season-owned keys taken from the stored league | The builder always sent its stale copy; after a console action changed a season-owned key the server saw a rules change on a name-only edit of a locked league and asked for a PIN (and would have reverted the key) | section 17, `rulesEditPayload` |

Not changed: `pages/commander/members.js` counter pre-fill sign (the other
`document.write` with a style block) is a printed sign, not the dues receipt
helper, and was left as is.
