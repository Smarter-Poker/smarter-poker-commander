# 2026-12-17 Cashier: A Name Is Not An Identity

## What was wrong

- **Title 31 alert, chip pre-order pickup banner, Player History** each found
  the selected player by display name. Two members with the same name saw each
  other's cash totals, pickup orders and receipts.
  - `GET /api/commander/cashier/title31` returned `player_id: null` on every
    row, so the client's "match by id" branch could never match and the name
    branch always decided.
  - Chip pre-orders stored a name only.
  - Player History asked `?player_name=`; the handler already had a
    `?member_id=` branch that nothing on the cashier screen used.
- `commander_cash_transactions` has no member column. A row is tied to a
  member only through its table session, the membership and prepaid card
  settlement links, or the `[MEMBER:<uuid>]` note tag those settlements write
  (`src/lib/commander/cageTags.js`). A walk-up buy-in or cash-out carried a
  name and nothing else.
- The Daily Cage Drawer let a cashier type an opening bank that silently
  replaced the one recorded at Open Day, on that device only, with no label.
- `/commander/leagues?league_id=` (the League Escrow panel's link) was ignored.
- The ledger GET returned the first `limit` rows and no way to read the rest.

## What changed

- `pages/api/cashier/title31.js`: `member_id=` answers for one member from
  rows tied to that member by id. `include_name_matches=1&player_name=` adds
  same-name rows tied to no member, reported apart and marked. Rows tied to a
  different member are never included. The venue list is unchanged.
- `pages/api/cashier.js`
  - GET `member_id=` also returns rows tagged `[MEMBER:<id>]`; the same opt-in
    name fallback, marked per row.
  - GET `offset=` pages the ledger (`page` object, floor-view style).
  - POST accepts `member_id`, verifies it is a member of the room and writes
    the ledger's existing `[MEMBER:<id>]` tag. A tag typed into notes without a
    verified id is removed: the tag is an identity claim.
- `pages/api/cashier/chip-preorder.js`: POST stores a verified `member_id` in
  the order's existing JSON; GET returns it and filters by `member_id=`.
- `ChipPreorderQueuePanel.jsx`: optional `member` prop; orders with no member
  are labelled Name Only.
- `CageReconciliationBar.jsx` / `cashierUtils.js`: the bar says whether it is
  adding up the recorded bank or a device-only draft, shows the recorded bank
  beside a draft and offers it back. No route saves a cashier's opening bank
  (the only writer is Open Day, `fn_commander_open_day`), so none was invented.
- `pages/commander/leagues.js`: `league_id` opens that league.

## Not done here

- No schema change. A `member_id` column on `commander_cash_transactions`
  would be the durable owner of this link; the note tag is what exists.
- The cashier page and its modals (owned elsewhere) still call the name
  routes until they pass `member_id`.

## Tests

`tests/unit/cashierMemberIdentity.test.js`.
