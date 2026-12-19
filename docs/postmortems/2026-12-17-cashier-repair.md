# Cashier repair, 2026-12-17: why each defect could happen, and what guards the class

Owner report (2026-12-17): the Tournament Registration tile opened a cash-game
dialog, and scanning threw the cashier out to Add Time. Owner order after the
repair: "go back through each one, figure out why it broke and how, then harden
each and every one so they can't break or regress again".

This record covers every defect fixed by the repair, one entry each. Sources:
the changelogs listed at the end, the tests they name, and the code before and
after (`git show 58b165a^:<file>` is the page and dialog before the repair).

How to read an entry:

- **Saw**: what the person at the cage saw.
- **How**: the mechanism, with the old code path.
- **Why**: the class of mistake that let it happen. The classes are grouped in
  section 2; they are what the new law tests guard.
- **Since**: when it was introduced.
- **Fix** and **Guard**: the repair and the test that pins it.

**About "Since".** This clone is shallow. Its oldest commit is `3080aff`
(2026-12-15). `git log -S` was run for three of the defective code paths
(`pendingModalRef.current = 'addtime'`, `verification_url`, `addon_cost`); each
is already present in `3080aff`. No cashier file was changed between `3080aff`
and the first repair commit `58b165a`. So for every cashier entry below,
"Since: before 2026-12-15, unknown" means: present in the oldest commit
available, true origin not recoverable from this history. Entries with
different evidence say so.

Guards named `cashierHardening.law` and `cashierHardeningContracts.law` are the
class guards added with this record (`tests/unit/cashierHardening.law.test.js`,
`tests/unit/cashierHardeningContracts.law.test.js`). All other test names are
the per-defect tests that shipped with the fixes.

---

## 1. The defects

### A. Reported by the owner

**1. Tournament Registration opened "Seat In Cash Game".**
- Saw: pressed Tournament Registration, got the cash seating dialog.
- How: `CashierSeatAndTournamentModal` loaded the tournament list and, when it
  was empty, called `onChangeMode('seat_cash')` on its own (old line 141 to
  143). It also rendered a two-tab `role="tablist"` offering the other mode.
- Why: one dialog doing two jobs and choosing between them by itself (class
  C4). The emptiness that triggered it was itself wrong (defects 2 and 3), so
  two unrelated faults combined into one visible one.
- Since: before 2026-12-15, unknown.
- Fix: the dialog is single purpose. It opens in the mode the page names and
  stays there. With no open tournament it says so and links to Tournament
  Controls. The only mode call left is for a satellite voucher, which is a
  tournament entry.
- Guard: `cashierTournamentRegistrationScan` "stays on Tournament Registration
  when no tournament is open and never offers cash seating"; class guard
  `cashierHardening.law` 4.

**2. The tournament list was empty when tournaments were open.**
- Saw: "no tournaments" on a day with an open event.
- How: the dialog asked `GET /api/commander/tournaments?venue_id=` with no
  filter. `listTournaments` read `ORDER BY scheduled_start ASC LIMIT 50`: the
  venue's 50 OLDEST events. Past 50 events of history, today's event was never
  in the answer. Kiosk, lobby, dashboard pulse bar, print station, stream
  overlay picker, the clock displays and the flight merge dialog read the same
  window.
- Why: a list endpoint whose default silently truncates, with nothing in the
  response to say rows were left out (class C6).
- Since: before 2026-12-15, unknown.
- Fix: the dialog asks `status=scheduled,registration,running&limit=500`. The
  server default is now anchored on now (running and upcoming first), and every
  non-manager JSON answer carries `truncated` and `list_window`. If the
  windowed read is refused the plain list is served and labelled
  `plain_fallback`.
- Guard: `tournamentListDefaultWindow` (19 cases);
  `cashierTournamentRegistrationScan` "asks only for open tournaments";
  class guard `cashierHardeningContracts.law` 6.

**3. A failed tournament load read as "no tournaments".**
- Saw: the same empty dialog, when the request had in fact been refused.
- How: the loader set the list from whatever came back; a refusal produced an
  empty array, which rendered the empty state (and fed the flip in defect 1).
- Why: a failed request rendered as an empty state (class C5).
- Since: before 2026-12-15, unknown.
- Fix: a refused or failed load is an error with a retry.
- Guard: `cashierTournamentRegistrationScan` "a refused tournament load is an
  error with a retry"; class guard `cashierHardening.law` 5.

**4. A scan threw the cashier out to Add Time.**
- Saw: scanned a card and landed in Add Time.
- How: the page kept `pendingModalRef`, a "return to this flow" target. It was
  written at four call sites (`pendingModalRef.current = 'addtime'` and the
  same for buy-in, membership and the cage operation, old lines 2125 to 2196)
  and cleared in one place, after a successful selection (old line 923). Open
  Add Time, press Find Player, close the search: the target stayed `addtime`.
  The next card read anywhere resumed Add Time.
- Why: state set in many places and cleared in one (class C3). Every exit that
  was not the success path leaked the state.
- Since: before 2026-12-15, unknown.
- Fix: `src/lib/commander/cashierFlow.js` owns the lookup state machine
  (`startLookup`, `settleLookup`). Every outcome except "card not found"
  returns the idle state. The page writes the ref only with values the module
  returns.
- Guard: `cashierFlow` "the abandoned lookup: start from Add Time, cancel, then
  an unrelated selection does NOT resume Add Time" and "no outcome other than
  card_not_found can leave a target behind"; class guard
  `cashierHardening.law` 3.

**5. Scanning closed the dialog.**
- Saw: "Open Camera QR Scanner" inside Tournament Registration closed it.
- How: the dialog called `onRequestScan`, the page closed the dialog and
  started the page camera, then routed the result through the leaking target
  of defect 4. A USB or Bluetooth read was ignored once a player was selected.
- Why: C4 again (the dialog handed part of its job to the page), meeting C3.
- Since: before 2026-12-15, unknown.
- Fix: the camera renders inside the dialog; a hardware read is handled by the
  dialog, also with a player already selected.
- Guard: `cashierTournamentRegistrationScan` "the dialog owns its scanner" and
  "a hardware scanner replaces an already selected player in place".

### B. Found by the audit, first change

**6. Refusals were invisible while a dialog was open.**
- Saw: nothing. Day closed, manager approval required, banned card: no message.
- How: the message was an in-flow strip in the page, beneath the full-screen
  dialogs that raised it.
- Why: messages rendered beneath the surface that raised them (class C8).
- Fix: the stack is `fixed`, above the Satin scrim.
- Guard: `cashierMessageStack`; class guard `cashierHardening.law` 8.

**7. Errors vanished or were overwritten.**
- Saw: a refusal gone before it was read, or replaced by "Selected: ...".
- How: one message slot; every message cleared itself after five seconds and
  the next replaced it.
- Why: one slot and one timer for two kinds of message. A variant of C3 (one
  writer per event, one blanket clear).
- Fix: errors and warnings stay until dismissed; a success expires and never
  removes an error; at most three.
- Guard: `cashierMessageStack` "a later success does not wipe an unread error".

**8. Tournament Cash Out never matched a walk-in member.**
- Saw: a member's payout not offered when their card was scanned.
- How: the register route stores the card id in `metadata.member_id`. The
  reader looked for `entry.member_id`, a column that does not exist. Same on
  the TD payouts page.
- Why: client and server disagreeing on a field name with no shared contract
  (class C7).
- Fix: both readers read `entry.metadata.member_id`.
- Guard: `cashierTournamentRegistrationScan` "matches a tournament payout to a
  walk-in member"; class guard `cashierHardeningContracts.law` 7.

**9. The signed verification link was never on receipts.**
- Saw: buy-in and cash-out receipts with no verification QR.
- How: the client read `data.verification_url`; the signer returns `data.url`.
- Why: C7.
- Fix: `signCashierReceiptUrl` reads `data.url`.
- Guard: `cashierTournamentRegistrationScan` "reads the signed receipt link
  from the field the signer returns"; class guard
  `cashierHardeningContracts.law` 7 (runs the real signer and the real reader).

**10. Rebuy and add-on showed no amount on the customer display.**
- How: the dialog read `tournament.addon_cost` / `rebuy_cost`. The columns are
  `addon_amount` / `rebuy_amount`.
- Why: C7.
- Guard: class guard `cashierHardeningContracts.law` 7 (every money column the
  dialogs read must exist in `scripts/ci/commander-schema-manifest.json`).
  Before this record: none.

**11. A tournament table was offered for cash seating.**
- How: the client filtered on `mode` and `table_purpose` only. The server also
  treats a table with a `tournament_id` as a tournament table.
- Why: client and server holding two copies of one rule (C7, rule rather than
  field).
- Guard: `cashierTournamentRegistrationScan` "does not offer a table that is
  linked to a tournament for cash seating". No class guard (see section 4).

**12. Cash Out "Change Player" threw away the amount, table and notes.**
- How: the page unmounted the dialog for the lookup; its local state went with
  it.
- Why: form state owned by a component that is destroyed mid-task. Related to
  C4: the surface gave its work away and lost its state.
- Fix: the dialog stays mounted during the lookup.
- Guard: `cashierRemainingDefects.law` "12. Cash-Out keeps what was typed while
  a player is looked up" (the dialog is hidden, never unmounted, for a lookup).

**13. Add Time reopened with the previous package selected.**
- How: selection state was not reset when the flow closed.
- Why: C3 (set on use, never cleared on close).
- Guard: `cashierRemainingDefects.law` "13. a fresh Add Time never shows the last
  sale's package": every opening clears the package; the one reviewed
  exception is the return from a player lookup, which keeps the cashier's pick.

**14. The global search "Cashier" link did nothing; a failed deep link was silent.**
- How: `?member_id=` with no `action` was ignored by the page's query handling.
- Why: deep-link parsing open-coded in the page, covering only the cases
  someone had needed. A failed load showed nothing (C5).
- Fix: `parseCashierDeepLink` in the flow module; a failure says so.
- Guard: `cashierFlow` "a link that names only the member selects the player
  and opens nothing".

**15. The Cage Tools & Title 31 drawer refetched and flashed on every render.**
- How: an unstable callback sat in the loader effect's dependencies.
- Why: effect dependency identity. Not one of the classes below.
- Guard: `cashierRemainingDefects.law` "15. the Title 31 drawer does not refetch
  on every page render".

**16. The blind count showed a variance on a correct count.**
- How: the expected amount left out the opening bank that the Daily Cage Drawer
  figure includes.
- Why: two formulas for one number (C7). The API field `expected_cash_drawer`
  is net cash flow, without the bank, despite its name.
- Fix, hardened: one function, `src/lib/commander/expectedDrawerCash.js`, used by
  both the Daily Cage Drawer and the blind count.
- Guard: `cashierRemainingDefects.law` "16. one formula for the cash that should
  be in the drawer" (behaviour, plus a scan that refuses a hand-written second
  formula on the cashier surface; the detector is checked against the old code).
- Not changed: close-day and shift-handoff also show and store that net-flow
  figure as "expected cash". Whether their counts include the bank is a
  financial-record decision outside this repair; reported, not changed.

**17. NFC Tap routed its read with stale state.**
- How: the handler closed over the state captured when the button was pressed.
- Why: stale closure. Close to C9 (asynchronous work acting on a snapshot).
- Guard: `cashierRemainingDefects.law` "17. hardware reads are routed with the
  current state" (NFC and camera both call through the handler's ref).

**18. Player History and the Chip Pre-Order queue showed "nothing found" on a failed load.**
- Why: C5.
- Guard: class guard `cashierHardening.law` 5. Before this record: none for
  these two lists.

**19. The Transaction Log said "200 Transactions Today" on a day with more.**
- How: the count shown was the number of rows loaded (capped at 200).
- Why: C6 (a cap reported as the total).
- Fix: "Showing N Of Total", then Load More (defect 31).
- Guard: `cashierClientContracts` "shows Showing N Of Total with Load More".

**20. Letter shortcuts opened a dialog beneath the camera or a confirmation.**
- How: B, O, T and / were handled whatever was already open.
- Why: a global handler that did not ask what owns the screen (C4 family: two
  surfaces both believing they are in front).
- Guard: `cashierRemainingDefects.law` "20. letter shortcuts never open a dialog
  beneath something already in front".

### C. Second change: flow module and registration hardening

**21. Find By Name closed the dialog and lost the payment method and Rapid Reg.**
- Why: C4, same shape as defect 5.
- Fix: a search box inside the dialog; `onRequestSearch` removed.
- Guard: `cashierDialogRegistration` "searches the member endpoint after a
  pause ... and selects without closing".

**22. "Walk-Up Mode Available" could not register anyone.**
- How: the dialog required a member. A waitlist-only result (`wl-...`) was sent
  as a member id the register route rejects.
- Why: a state the UI advertised with no path behind it; an id of one kind sent
  where another is expected (identity family, C1).
- Fix: Register Walk-Up by name and optional phone; no member id is sent.
- Guard: `cashierDialogRegistration` "cannot register until a walk-up name is
  entered, then registers by name only" and "a waitlist-only search result
  registers by name and phone, not as a member id".

**23. A retry or a double press could make two entries and two buy-ins.**
- How: the register route had duplicate CHECKS (look for an entry, then
  insert), not operation identity. Two requests at the same moment both passed
  the check. A name-only walk-up had no check at all. A sequential repeat
  answered `400 ALREADY_REGISTERED`, which read as a failure for a
  registration that had gone through. The dialog sent no key.
- Why: a look-then-insert check with no constraint, and no operation identity
  (class C10).
- Fix: `idempotency_key` becomes the entry's primary key; the buy-in row is
  claimed on the existing unique index; a repeat answers `200 replayed: true`.
  The dialog makes one key per attempt and reuses it on retry.
- Guard: `tournamentRegisterIdempotency` (12 cases, including two simultaneous
  requests); `cashierDialogRegistration` "a retry after a network error reuses
  the key" and "a second press before the first answer sends one request".
- Still open: two cashiers registering one player at the same moment use two
  keys, and a request with no key has no identity. Closing that needs two
  unique indexes (written out in
  `2026-12-17-tournament-register-idempotency.md`), which is a schema change.

**24. A refused registration repeated the same refusal forever.**
- How: the dialog kept the retry key after every refusal, including ones the
  server will never accept again (`IDEMPOTENCY_KEY_REUSED`,
  `REGISTRATION_CANCELLED`, `INVALID_IDEMPOTENCY_KEY`).
- Why: C3 (the key was set per attempt and cleared only on success).
  Introduced by the fix for defect 23 and caught in the next change the same
  day (`ca75981`).
- Guard: `cashierClientContracts` four refusal cases; class guard
  `cashierHardeningContracts.law` 7 (every code the dialog handles is one the
  route sends).

**25. One request per open tournament, with a fallback match by name.**
- How: the dialog called `floor-view` once per tournament and searched the
  field in the browser; when no id matched it matched `player_name`.
- Why: a display name used as an identity (C1), and an N-request loop.
- Fix: `GET /tournaments/player-entries`, by `player_id` or
  `metadata.member_id` only.
- Guard: `tournamentPlayerEntries.route` "never matches by name";
  `cashierDialogRegistration` "a same-named stranger is not this player".

**26. An unprompted scan on a day with no tournament opened an empty dialog.**
- Why: a default applied without asking whether it had anything to show.
- Fix: the dialog closes and the page says "No Open Tournaments - Player
  Pulled Up". The tile, a deep link, a voucher and a failed load are unchanged.
- Guard: `cashierDialogRegistration` "hands the player back to the page once"
  and "a failed load never triggers it".

**27. A person's name in the address.**
- Saw: nothing; `&member=<full name>` sat in browser history and server logs.
- Why: a name carried where an id was already present (C2).
- Fix: every sender in `pages/` and `src/` sends `member_id` only; the page no
  longer reads a name.
- Guard: `member-id-security-frontend`; class guard `cashierHardening.law` 2.
- Still open: see the reviewed list in section 3.

### D. Member identity (server, then client)

**28. Two members with one name saw each other's Title 31 total, pickup orders and receipts.**
- How: the Title 31 alert, the pre-order pickup banner and Player History each
  found the selected player by display name. `GET /cashier/title31` returned
  `player_id: null` on every row, so the client's "match by id" branch could
  never match and the name branch always decided. Pre-orders stored a name
  only. Player History asked `?player_name=` although the handler already had
  a `member_id` branch nothing used.
- Why: C1. Also C11: the scanner specs' fixtures returned rows WITH a
  `player_id` (and ids like `mem-cash-1` that are not uuids), a shape
  production never had, so the id branch passed in tests while it was dead in
  production. Corrected in `534bd65`.
- Fix: each route answers for one member by id; same-name rows are opt-in,
  marked `matched_by: 'name'`, shown apart, never merged; rows tied to another
  member are never returned.
- Guard: `cashierMemberIdentity`; `cashierClientContracts`; class guard
  `cashierHardening.law` 1.

**29. A walk-up buy-in or cash-out was tied to nobody.**
- How: `commander_cash_transactions` has no member column. The cashier POST
  wrote a name. A `[MEMBER:<uuid>]` tag typed into notes would have been taken
  as a link.
- Why: C1 at the write: identity not recorded at the moment it was known.
- Fix: the POST accepts `member_id`, verifies it against the room, writes the
  ledger's own tag, and removes a typed tag (the tag is an identity claim).
- Guard: `cashierMemberIdentity`; class guard `cashierHardening.law` 10.

**30. Tournament buy-ins were missing from the member's Title 31 total and history.**
- How: `recordBuyInCharge` wrote the row with a name and no tag.
- Why: C1 at the write, in a second writer the first fix did not reach.
- Fix: `buyInChargeNotes` writes the tag for the member the route verified
  (never `body.member_id`); the tag leads the note because two readers anchor
  on its end.
- Guard: `tournamentBuyInMemberLink`; class guard `cashierHardening.law` 10.

**31. The by-member Title 31 total could be lower than the truth.**
- How: after defect 28 the alert used linked rows only. Rows written before the
  tag existed carry no link.
- Why: a fix for over-matching that introduced under-matching, in the
  direction that is dangerous for a cash-reporting alert. Caught the same day.
- Fix: the alert tier is `combined` (linked rows plus same-name rows linked to
  NO member), and says so when unlinked rows are in the figure.
- Guard: `cashierClientContracts` Title 31 cases; `cashierMemberIdentity`.

**32. The ledger returned its first page and no way to read the rest.**
- Why: C6.
- Fix: `offset` paging with `page.has_more` / `next_offset`; the client merges
  pages by id.
- Guard: `cashierMemberIdentity` "offset walks every row exactly once"; class
  guard `cashierHardeningContracts.law` 6.

**33. A typed opening bank silently replaced the recorded one, on that device only.**
- Why: a device-local draft presented as the recorded value, unlabelled.
- Fix: the bar labels a draft, shows the recorded bank beside it and offers it
  back. No route saves a cashier's opening bank, so none was invented.
- Guard: `cashierMemberIdentity` (opening bank draft label).

**34. The League Escrow link `?league_id=` was ignored by the leagues page.**
- Why: C7 between two pages (sender and receiver of a link).
- Guard: `cashierMemberIdentity` (league deep link).

**35. A schedule left "open" days after its start was listed like a live event.**
- Saw: a stale tournament as the 1-tap target.
- Why: status trusted without the date; a list with no notion of stale.
- Fix: the list sends `is_stale_schedule`; the dialog collapses those rows at
  the bottom and never makes one the 1-tap target.
- Guard: `tournamentListDefaultWindow`; `cashierClientContracts` stale cases.

**36. The entry lookup accepted 100 tournament ids; the dialog lists up to 500.**
- Why: C7 on a limit: two numbers for one bound, with nothing tying them.
- Fix: cap 500, read in chunks of 100 on both sides; a failed batch fails the
  whole lookup.
- Guard: `tournamentPlayerEntries.route` "250 tournaments";
  `cashierClientContracts` "batches of 100".

### E. Found while the repair was in CI

**37. A tablet long press on a seat was sometimes cancelled unopened.**
- Saw: the required `build` check failed once on the tablet PIN handoff test
  and passed on rerun. On a tablet: a hold on a player, just after the table
  loaded, that opened nothing.
- How: `useTabletPlayerPress` cancelled the hold from the cleanup of a PASSIVE
  effect keyed on the table scope. React runs passive cleanup after the
  commit, as a separate task. The tablet page's scope includes `data.access`,
  so the commit that first shows the seats also changes the scope. A press
  landing between that commit and the deferred cleanup had its 500 ms timer
  cleared.
- Why: a passive-effect cleanup racing user input (class C9).
- Since: the hook was last changed by `b7a19ac` (2026-12-15), which is the
  oldest change to it in this history. Whether that commit introduced the
  passive teardown or inherited it is unknown.
- Fix: the teardown is a layout effect, inside the commit.
- Guard: `tablet-countdown-and-press` "keeps a hold that begins on the new
  table before the old table teardown has flushed"; class guard
  `cashierHardening.law` 9 (source pin).

### Earlier, related (not part of the 2026-12-17 repair)

`cashier-complete-ledger-reads.md` (totals read 5,000 rows where the gateway
returns 1,000) is class C6. `cashier-atomic-membership-settlement.md` (card
written before the sale) is class C10. Both predate this repair and carry
their own tests.

---

## 2. The classes

| Class | The mistake | Defects |
| --- | --- | --- |
| C1 | A display name used as an identity (to select data, or by not recording the id at the write) | 22, 25, 28, 29, 30 (31 is its over-correction) |
| C2 | A person's name carried in an address | 27 |
| C3 | State set in many places and cleared in one | 4, 7, 13, 24 |
| C4 | A surface doing two jobs, or handing its job to another surface mid-task | 1, 5, 12, 20, 21 |
| C5 | A failed request rendered as an empty state | 3, 14, 18 |
| C6 | A list that truncates without saying so | 2, 19, 32 |
| C7 | Client and server (or two pages) using different names or limits for one thing, with no shared contract | 8, 9, 10, 11, 34, 36 |
| C8 | A message rendered beneath the surface that raised it | 6 |
| C9 | Asynchronous teardown or a stale snapshot racing user input | 37, 17 |
| C10 | A look-then-insert check with no constraint; no operation identity | 23 |
| C11 | A test fixture with a shape production never has | 28 (the dead id branch) |
| none | One-off logic errors | 15, 16, 26, 33, 35 |

---

## 3. What the class guards still allow (reviewed lists, each only shrinks)

Every list lives in the law test beside its detector, with file, fragment and
reason, and a ceiling that must be lowered when an entry is removed. Entries
marked KNOWN DEFECT are real instances of the class that this change was not
allowed to fix (no product source was edited here).

**C1, cashier screen** (`NAME_MATCH_CLIENT`)
- `cashierFlow.js` `sameName(order.player_name, playerName)`: waitlist-only
  and name-only pre-orders; always unconfirmed. By design.
- `CashierSeatAndTournamentModal.jsx` walk-up retry-key scope. By design.
- CLOSED 2026-12-17 (`cageMemberIdentity.js`): boxes and markers belong to a
  member by id. A box or marker tied to no member under the same name is
  shown as "Unconfirmed: Same Name", is never selected for the cashier, and
  money leaves it only after an identity confirmation that the server
  (`player-boxes.js`, `vault-markers.js`) also requires. A typed name no longer
  decides the member id of a new marker. Two reviewed entries remain in
  `cageMemberIdentity.js`, both producing the unconfirmed figure.

**C1, routes** (`NAME_MATCH_API`)
- `pages/api/cashier.js`, `chip-preorder.js`, `title31.js`: the opt-in
  `include_name_matches=1` reads. By design, marked and kept apart.
- `pages/api/cashier.js` `.eq('player_name', ...)`: history for a
  waitlist-only player. By design.
- `pages/api/cashier.js` and `register.js`: idempotent replay comparison and
  fingerprint. By design.
- `register.js` duplicate-seat warning for a name-only walk-up. By design.
- `fills.js`: legacy fill rows carry only the requester's name. By design.
- `pages/api/cashier/vault-markers.js`: a marker is now ATTRIBUTED only to the
  member the cashier selected (`verifiedMemberId`). The remaining name matches
  are the credit gate, which only refuses or lowers (ban, self-exclusion, cap,
  outstanding exposure). Reviewed open point: a venue marker-limit policy keyed
  by name can also raise a namesake's cap up to the venue maximum; closing it
  means re-keying those policies by member id (venue data, not code).
- Not scanned: the venue-wide Title 31 list groups rows by name in
  `src/lib/commander/complianceGuard.js`, outside the cashier surface.

**C2** (`NAME_IN_ADDRESS`)
- `pages/commander/cashier.js` history for a waitlist-only player. By design.
- CLOSED 2026-12-17: the Waitlist Desk links (`members.js`,
  `ScanMemberModal.jsx`, `AddMemberModal.jsx`) carry the member id only; the
  desk already loads the name and phone by id. League badges
  (`KioskAccountPanel.jsx`, `MemberLeagueBadges.jsx`) send a name only for a
  player with no member record; for a member, `player-badges.js` reads the name
  from the member record at the caller's venue. Guard:
  `cashierRemainingDefects.law` "C2. members are identified by id".
- `vendor/commander-shared` (`MemberDetailPanel.jsx`, vendored
  `ScanMemberModal.jsx`): fixed upstream in Smarter-Poker/commander-shared#212
  (merged); the vendored copy follows on the next sync (CLAUDE.md 3.5).

**C5** (`UNCHECKED_REQUESTS`)
- CLOSED 2026-12-17: Find Player and Print Member Card searches show "Could Not
  Search Players" with Retry on a failure (stale answers are dropped by a
  sequence number). The membership quote: a failure is an error with Retry, and
  the desk refuses to collect without a server quote for this member, plan and
  promo. Before, a failed quote fell back to the list price with the member's
  unused-time credit left out. Every production plan id is a UUID, so a quote
  is always available unless the price check itself fails.
- `PrintMemberCardModal.jsx` two preference saves and the print record:
  fire-and-forget, nothing rendered from the answer.

**C6** (`UNLABELLED_LIST_RESPONSES`)
- CLOSED 2026-12-17: the cross-venue list reports `truncated` and
  `list_window: 'cross_venue'` (no total: the caller is anonymous).

**C1 at the write** (`UNTAGGED_LEDGER_INSERTS`)
- CLOSED 2026-12-17: the payout row carries the member tag when the entry's
  `metadata.member_id` is a member of the tournament's venue, read before any
  write (a failed read pays nothing). The tag leads the note; the reconciliation
  reader matches `(ID: <entry>)` anywhere.
- `pages/api/leagues/[id]/season.js` dues: only a league `player_key` is in
  scope.
- Written inside SQL functions, not scannable from JS, a migration would be
  needed: `commander_txn_tournament_rebuy`, `commander_txn_tournament_addon`,
  `commander_convert_tournament_preregistration`,
  `fn_commander_record_tournament_payouts`, `fn_commander_promo_payout_atomic`.
  Until they carry a link, the `combined` Title 31 total (defect 31) is what
  keeps their cash in the member's alert, by name.

---

## 4. Class, guard, and what the guard cannot catch

No guard makes a regression impossible. Each detector was run against a
hand-written copy of the mistake inside its own test, and against a temporary
mutation of the real source (13 mutations, all caught, all reverted).

| Class | Guard (file: test) | What it cannot catch |
| --- | --- | --- |
| C1 select by name | `cashierHardening.law`: "1. a name is not an identity" (screen and routes) | Line based. A comparison split across lines, a name held in a variable not called `*name*`, a helper with an unlisted name, or a match done in SQL. Files outside the cashier surface. It cannot tell a harmful match from a labelled one; that is what the reasons are for. |
| C2 name in address | `cashierHardening.law`: "2. no name in an address" | A query key not in its list (`q`, `search` are allowed because a search box must send typed text), a URL assembled from parts, `vendor/`. |
| C3 one writer | `cashierHardening.law`: "3. the lookup return target is written only through cashierFlow" | Only the lookup target. Other set-many-clear-one state (defects 7, 13, 24) is held by per-defect tests only. A return target kept under a name the detector does not know. |
| C4 one job | `cashierHardening.law`: "4. the registration dialog never chooses its own job" | Only this dialog and `onChangeMode`. A new dialog with two jobs, or a mode switched through a different prop. |
| C5 failed is not empty | `cashierHardening.law`: "5. a failed load is not an empty list" | It proves a success check exists in the same block as the request, not that the failure branch shows an error, nor that the check guards the right response when a block makes several requests. |
| C6 truncation | `cashierHardeningContracts.law`: "6. truncation is never silent" (list, ledger) | The two handlers named. A new list endpoint. Whether a client shows the flag (only the dialog and the Transaction Log are pinned). The filters ran against a stand-in, not a database. |
| C7 one name both sides | `cashierHardeningContracts.law`: "7. contract fields are the same word on both sides" | Only the pairs that were wrong before, plus tournament money columns. A new field pair has no guard until someone adds it. Two copies of a RULE (defect 11) are not covered. |
| C8 message above | `cashierHardening.law`: "8. cashier messages sit above every cashier dialog" | Stacking contexts: a `transform` or `isolation` on an ancestor can put a higher z-index underneath. A dialog on another surface with a z-index above the toast. Only a browser test proves visibility. |
| C9 teardown race | `cashierHardening.law`: "9. the tablet hold is torn down inside the commit" | This hook only. The same race in another hook. The behavioural test in `tablet-countdown-and-press` is the real proof; this is a source pin against reverting it. |
| C1 at the write | `cashierHardening.law`: "10. a money row is tied to the member when the member is known" | Inserts through a variable table name, an RPC, or SQL (listed in section 3). It checks that a link is written, not that the id was verified; `tournamentBuyInMemberLink` holds that for the register route. |
| C10 look-then-insert | none new. `tournamentRegisterIdempotency` | The open case in defect 23 needs a database constraint. A test cannot stand in for it. |
| C11 fixture shape | none | Not automatable here. The fixtures were corrected (`534bd65`); nothing stops a new fixture from inventing a shape. |

---

## Sources

`docs/changelog/`: `cashier-tournament-registration-and-scan-repair.md`,
`cashier-flow-module-and-registration-hardening.md`,
`2026-12-17-cashier-member-identity.md`,
`2026-12-17-cashier-client-identity-contracts.md`,
`2026-12-17-cashier-identity-gaps.md`,
`2026-12-17-tournament-register-idempotency.md`,
`tournament-list-default-window.md`, `tablet-hold-scope-teardown-race.md`.

## Follow-up, 2026-12-18

- The one-live-entry indexes are installed (owner approval); see
  docs/changelog/2026-12-18-cash-rows-carry-member.md.
- C2 is closed on the database side too: the four functions that write cash
  rows inside the database now tag the member through one helper, guarded by
  tests/unit/cashRowsCarryMember.law.test.js and two real-PostgreSQL proofs.
- Marker credit limits stored under a typed name can only lower a cap (#745).


## Follow-up, 2026-12-18 (second pass)

**38. Cancelling a registration could refund a different player.**
- Saw: nothing yet; no staff screen called the route.
- How: the refund voided the newest live buy-in under the player's name.
- Why: C1, a display name used as an identity. The first sweep read the Cashier
  and the register route, not the unregister route.
- Fix: refunds follow the entry id. A buy-in that names no entry is reported.
- Guard: `cancelRegistrationMoney` (same-name players; rows never picked by name).

**39. A failed refund was reported as success, and a retry refunded nothing.**
- How: the entry was cancelled first, then the money voided, and a void error
  was only logged. The retry found a cancelled entry and stopped.
- Why: the step that cannot be repeated ran before the step that can fail.
- Fix: judge, void the money, cancel the entry last; every step is repeatable.
- Guard: `cancelRegistrationMoney` (half-finished cancel; order law).

**40. A second unregister had no role check and no refund.**
- How: `register.js` DELETE kept its own copy of the rule.
- Why: two copies of one rule. Same class as defect 11.
- Fix: it hands over to the one `unregisterPlayer`.
- Guard: `cancelRegistrationMoney` (one unregister).

**41. Cage refusals were invisible to the venue.**
- How: a refused cage request left a server log line and nothing else. The
  health panel also counted dealer pushes and floor calls as scans.
- Why: the panel read every event type instead of naming the ones it means.
- Fix: refusals are counted by code; the panel names its event types.
- Guard: `cashierFailureLog`.

**42. Cashier buttons had no padding.**
- How: the base reset beats the primitive's zero-specificity padding.
- Why: a shared default that never applied, and no test read a computed style.
- Fix: the cashier's buttons state their padding.
- Guard: `cashierButtonPadding.law`, and computed padding in `cobalt-cashier`.

**43. Seeding could give one person two seats, and a league final could be half seated.**
- How: the freeroll and league seeders inserted an entry per qualifier without
  looking for that person's own registration, and the league final wrote 200
  rows at a time, then marked the event in a separate write.
- Why: C10, look-then-insert with no database rule behind it; the one-entry
  indexes had to exempt seeded rows because of these callers.
- Fix: seeding adopts the person's own entry; a final is seated in one
  transaction; the indexes have no exemption (migration 20261218160712,
  installed 2026-12-18 with the owner's approval and read back).
- Guard: `test-seeding-adopts-live-entry.sh`, `leagueFinalSeating.law`.

The cashier probe's sandbox room (venue 3712) was provisioned the same day. Its
hourly run and the nightly drawer check are scheduled by hub PR #4313.

## Follow-up, 2026-12-18 (third pass)

**44. A lost answer left the cashier guessing whether money was recorded.**
- Saw: "Check The Transaction Log" after a dropped connection, every time.
- How: the request could have landed or not, and no route could say which.
- Why: the retry key was written for the database's use only. Nothing could
  read it back, so the screen handed the question to a person.
- Fix: the key is looked up; the notice stays on the page until it is settled.
- Guard: `cashierMoneyAttempt`, `cashierPlayerCard`, lost answers in
  `cashier-every-window.spec.ts`.

**45. With two cashiers working, a shortage belonged to nobody.**
- How: one opening bank and one expected total covered the whole room.
- Why: rows recorded who took the money, but no drawer existed to compare with.
- Fix: a drawer per cashier, tied by the table itself so no writer can forget,
  counted blind, required closed before Close Day, recomputed nightly.
- Guard: `test-cashier-drawers.sh`, `cashierDrawers`, `closeDayRoomClear.law`.

**46. Guards written `! command` proved nothing.**
- How: in a `set -e` script a command after `!` never stops the script, so a
  forbidden write could succeed and the proof still passed.
- Why: the line reads like an assertion. Found by breaking the rule on purpose.
- Fix: a `refused` helper that exits when the command succeeds.
- Guard: each rule in `test-cashier-drawers.sh` was removed in turn (7 of 7
  caught). Every other script in `scripts/ci` was read for the same form.

**47. The server could delete a drawer or rewrite a bank move.**
- Saw: the pre-push table access check, before the code shipped.
- How: Supabase grants a new table to the server role in full; the migration
  granted what it needed and never took the rest away.
- Why: the PostgreSQL proof started from a plain database without those default
  grants, so "refused" passed for a reason production does not share.
- Fix: 20261218194532, installed 1:45 PM Central and read back.
- Guard: the proof now starts from Supabase's default grants and tries both deletes.

**48. The drawers release did not publish on its first merge.**
- Saw: the production build stopped; the previous version kept serving.
- How: the private drawer helper was listed as a server function. The release
  check asks production that the server may call everything on that list.
- Why: the list was filled by hand, and only the production build could tell.
- Fix: the helper is off the list.
- Guard: the manifest check, which runs on every pull request, rejects a listed
  function that a migration keeps from the server role.

**49. A PIN typed quickly lost digits on every other pad too.**
- Saw: the Cashier's pad was fixed; five more screens had the same listener.
- Why: each pad had its own copy of the rule for telling a card scan from typing.
- Fix: one keyboard handler, `usePinPadKeys`, for every pad, the Cashier included.
- Guard: `pinPads.law` fails on any page that reads PIN digits its own way.

**50. Buttons had no padding across Commander, not only in the Cashier.**
- Why: the shared style had no precedence, so the browser reset always won. The
  first fix padded the cashier's buttons one by one and left the cause.
- Fix: the shared style ties the reset and loads after it.
- Guard: `satinButtonPadding.law`, and every staff page measured in a browser.

**51. The hourly check could pass while most cage operations were broken.**
- Why: it only registered a player and undid it.
- Fix: every cage operation, its retry and its undo, with the books compared to
  the start each time. First run 1:42 PM Central, 40 of 40.
- Guard: the check itself, and `test-cashier-probe.sh`, which kills it at every step.

**52. A finished sale left its own "Unconfirmed" warning on screen.**
- Why: messages had no link to the sale they were about.
- Fix: a message names its sale, and that sale's success clears it.
- Guard: `cashierMessageStack`, and the lost-answer browser tests.

**53. The cashier page was 2,498 lines, where these defects hid.**
- Fix: split by job, text moved unchanged.
- Guard: `cashierFileSize.law`; its ceiling only goes down.

**54. The Members page PIN box could take digits from a card scan.**
- How: it read keys its own way, in the shared library, where no pad rule looked.
- Why: the rule that holds every pad to one keyboard only read this repository.
- Fix: the keyboard moved to the shared library; the panel uses it, and a scan
  empties both PIN boxes.
- Guard: `pinPads.law` reads the shared library too and fails on the old panel.

**55. The page behind a window could take a card scan first.**
- Saw: scanning in Station Check also looked the player up on the cashier.
- How: scans were sent at `window` itself. There the browser runs listeners in the
  order they were added, so the page, which was listening first, always won.
- Why a test missed it: the unit test added the page's listener last.
- Fix: scans are sent at the document, so the window on top can ask to go first.
- Guard: `stationCheck` (page listening first) and the browser test, which both
  fail on the old way.

**56. Nineteen cashier files showed English to Spanish-speaking staff.**
- Why: the coverage check read a hand-kept list of files, and nobody added the new
  ones. It reported nothing missing while 165 phrases were.
- Fix: every phrase has Spanish; the check reads the cashier folder itself.
- Guard: `staffSpanishCoverage.law` fails for a new window from its first commit.

**57. Nobody could tell whether a given iPad, printer or drawer worked.**
- Why: everything was proven in browsers on servers, nothing in the room.
- Fix: Station Check, one minute per device, saved with who and when.
- Guard: `stationCheck`, `cashier-station-check` in Chrome and Safari's engine.

**58. Station Check would have failed every iPad's printer.**
- Saw: in the screenshots from Safari's engine, before any room used it.
- Why: the first version asked for a directly connected printer. An iPad cannot
  have one; its receipts print through the device's own print sheet.
- Fix: the test slip goes through the same function as a sale's receipt.
- Guard: `stationCheck` fails unless the slip carries both forms.
