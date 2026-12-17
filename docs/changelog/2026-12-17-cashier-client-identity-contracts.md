# 2026-12-17 Cashier client: wired to the member-id, paging, stale-schedule and retry-key contracts

Follows `2026-12-17-cashier-member-identity.md`, `tournament-list-default-window.md`,
`2026-12-17-tournament-register-idempotency.md` and
`cashier-flow-module-and-registration-hardening.md`. Those added the server
contracts; the cashier screen still asked by name. No API file is changed here.

## What changed

1. **Title 31 in the dialog** (`CashierSeatAndTournamentModal.jsx`). It
   downloaded the room's list and picked the player out by display name. It now
   calls `GET /cashier/title31?member_id=` for a member card (a UUID; never a
   `wl-` row) and the alert is `data.member` only. `data.name_match` is a
   separate note, "Unconfirmed: Same Name, Not Linked To This Card", which can
   say what the day would reach if it is the same person and never changes the
   alert. No member id: no request and no alert.
2. **Chip pre-order pickup** (`pages/commander/cashier.js`). Confirmed match:
   `?member_id=` and `order.member_id`. An order recorded with no member whose
   name is the same is labelled unconfirmed and cannot be dispensed until the
   cashier ticks the identity confirmation; the resolution text records that.
   An order recorded for another member is never shown. No name is sent: the
   unconfirmed candidates come from the room queue the panel already loads.
   `ChipPreorderQueuePanel` receives `member={selectedPlayer}`.
3. **Player History**. A member is read with `member_id=` and no name. Rows
   marked `matched_by: 'name'` are listed in their own "Unconfirmed: Same Name"
   section and are not in the totals. A waitlist-only player can only be found
   by name, so all of those rows are unconfirmed.
4. **Buy-in and cash-out** send `member_id` for a member card. The cash-out
   dialog puts it in its payload beside the name it shows; chip fill and table
   credit never carry one.
5. **Transaction Log**. "Latest 200 Of N" was a dead end. "Showing N Of Total"
   with Load More reads the next page by `offset`; pages are merged one row per
   id, and a refresh after older pages were loaded merges instead of replacing.
6. **Tournament list**. Rows with `is_stale_schedule` go to a collapsed "Past
   Start, Still Open (N)" group at the bottom, are never the 1-tap target and
   do not count as open for the unprompted-scan exit. `truncated` is shown.
7. **Member page**: both Award Comp links send `member_id` only
   (`comps.js` already loads the member by id).
8. **Registration refusals**. The retry key was kept after every refusal, so a
   key the server will never accept again (`IDEMPOTENCY_KEY_REUSED`,
   `REGISTRATION_CANCELLED`, `INVALID_IDEMPOTENCY_KEY`) repeated the same
   refusal until the player was changed. Those three now drop the key.
   `ALREADY_REGISTERED` keeps it, says no second entry or buy-in was recorded
   and re-reads the player's entries.

The decisions live in `src/lib/commander/cashierFlow.js` as pure functions:
`realMemberId`, `matchChipPreorder`, `splitHistoryByMatch`, `title31ForMember`,
`splitTournamentsByStaleness`, `mergeLedgerPages`, `registrationRefusal`.

## Not done, and why

- Player History does not request the same-name opt-in for a member: the
  route takes the name in the address only. The section renders as soon as
  rows arrive marked `matched_by: 'name'`.
- The Title 31 opt-in does send `player_name` in the request address, because
  the route offers no other way and the alternative is no same-name line.
- A tournament buy-in row written by the register route carries no member tag,
  so it is not in a member's by-id Title 31 total or history. That is a server
  change.
- `tests/e2e/cobalt-cashier.spec.ts` is unchanged (not runnable here).

## Tests

`tests/unit/cashierClientContracts.test.js` (34; 32 fail without the source
changes). One pinned string updated in
`wave-v-ops-tv-compliance-resilience.law.test.js`: `<ChipPreorderQueuePanel />`
is now `<ChipPreorderQueuePanel member={selectedPlayer} />`.
