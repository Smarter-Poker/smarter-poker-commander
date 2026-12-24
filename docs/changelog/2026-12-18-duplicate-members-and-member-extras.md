# Duplicate members, merge plan, lost-card key and expired-ID flag

Date: 2026-12-18

Member identity is the root of most cashier defects: one person on two cards
splits their cage history, Title 31 totals, comps and time; two people under
one name get each other's history. Four gaps, four fixes.

## 1. Duplicate finder (read only)

**Why it was missing.** The enrol route refuses an exact ID number match at
sign-up, but nothing looked back at records already in the roster: CSV
imports, records from before that check, an ID typed with dashes, a missing
state, an accent or swapped first and last names all slipped through.

**Fix.** `src/lib/commander/memberDuplicates.js` (pure) groups likely
duplicates: same normalized ID number with compatible states, or same date of
birth with a similar name (case, accents, spacing ignored; one character
apart, or first and last swapped). `GET /api/commander/members/duplicates`
(managers only, this venue, paged with `limit`/`offset`, `truncated` when more
groups remain, `scan_truncated` past 20,000 records) returns the groups with
names, member numbers, join dates and masked ID numbers only
(`memberRowFor`). Lawfully erased records are left out.

## 2. Merge plan (no merge writes)

**Why it was missing.** A merge database function
(`commander_merge_duplicate_members`, migration 20261215001618) exists, but no
route or screen calls it and nobody could see what it would move. It also
predates two references: `commander_tournament_entries` (`metadata->>member_id`
and `player_id`, with the live-identity unique indexes of 2026-12-17) and the
`player_id` fallbacks in `commander_incidents` and `commander_notifications`;
and it skips `commander_member_events` by design.

**Fix.** `src/lib/commander/memberMergeInventory.js` is the inventory of every
column that points at a member (kind, venue scope, collision rule, whether the
current merge function moves it). `GET /api/commander/members/merge-plan`
(managers only, `keep`/`merge` must both be in this venue) counts each
reference for both members and lists the refusals (erased, different linked
accounts, both seated, both in the same live tournament, or live state
unreadable). A count it cannot read is `null` with `available: false`, never
0. The Members page has a manager-only Duplicate Members section (More Tools)
with a Review Merge view of the plan and an empty `data-slot="merge-members-action"`
for the action; there is no merge button.

## 3. Lost / Stolen Card on the Members page

**Why it was missing.** The vendored Member Detail panel shows its Lost /
Stolen Card key only when the page passes `onReplaceLostCard`; the panel sync
of 2026-12-18 left it unpassed, so the key never appeared on Members.

**Fix.** `pages/commander/members.js` passes it to staff who may reissue cards
(the rotate-qr route's roles). It confirms first (the old QR stops working at
once), calls `replaceLostMemberCard` (`src/lib/commander/memberLostCard.js`:
one POST to `/members/[id]/rotate-qr` with `reason: 'lost_card'`, no retry),
updates the open panel with the new QR and shows the server's own error on
refusal. A network failure is reported as unconfirmed, so staff reload before
trying again instead of revoking a second card.

## 4. Expired-ID warning

**Why it was missing.** The member page decided "ID Expired" with the
device's date; the cashier copied `id_expiry` into its selected player and
never compared it with anything, and the member search did not even return
it.

**Fix.** `src/lib/commander/memberIdExpiry.js` computes `id_expired` by the
venue's calendar day (the same day the missing-ID filter uses; the business
rollover hour is deliberately not applied to a document's expiry date). The
member detail GET/PUT, scan, search (which now selects `id_expiry`), list and
rotate-qr payloads carry it, only where the role filter kept `id_expiry`. The
member page banner reads it. The cashier screen is another lane's file; the
client change it needs is in that lane's handoff.

## Guards

- `tests/unit/memberDuplicates.test.js`: the rules, erasure, placeholder
  birth dates, paging, masking, manager-only and venue scope, 503 on a failed
  read.
- `tests/unit/memberMergeInventory.test.js` (law): any migration column that
  references `commander_members(id)` or is named `*member_id(s)`, and any such
  manifest column, must be in the inventory; `in_merge_function` must agree
  with the newest merge function body. A synthetic migration proves the
  scanner bites.
- `tests/unit/memberMergePlan.test.js`: counts per reference, unreadable
  tables are not 0, nothing written, role/venue/same-member refusals,
  blockers, the empty action slot and no "Available Soon" text.
- `tests/unit/memberIdExpiryAndLostCard.test.js`: venue-day expiry, absent
  for roles without the date, every payload wired, the page reads the server
  flag, the lost-card call, confirm-before-call and no retry.

## Merge wired (same change, 2026-12-18 evening)

- The live `commander_merge_duplicate_members` left three references on a
  deleted member: the member card on tournament entries, incidents and
  win-back notifications. It also did not look at live tournament entries, so
  merging two records that were both entered in one event seated one person
  twice. Migration `20261218043817` (installed; production function identical
  to the file) refuses that case (23505) and moves the three references,
  counted in `moved`. Proof: `tests/fixtures/member-merge-entries-proof.sql`,
  run by `scripts/ci/test-rewards-phase6-master.sh`.
- `POST /api/commander/members/merge` (managers only, this venue, reason
  required) calls that function once and passes its refusals through. An
  unknown error answers 503 and never claims a merge.
- The plan's `action.ready` is true when no blocker applies. The panel then
  shows Merge Into <kept member> behind a reason and a "cannot be undone"
  confirmation (`mergeRequestReady`), and refreshes the list after a merge.
- The inventory now marks those references as handled by the merge function;
  its law keeps that true.

Guards: `tests/unit/memberMergeRoute.test.js`, the panel contract in
`memberMergePlan.test.js`, the inventory law and the Postgres proof.
