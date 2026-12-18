# 2026-12-18 One path for the cage ledger member tag

## What broke and why

A cage ledger row (`commander_cash_transactions`) is tied to a venue member by
the note tag `[MEMBER:<uuid>]`. Title 31 by-member totals, Player History and
member merge read it.

There was no owner for that tag. Each writer remembered it on its own:

- the cashier POST checked the member with its own `commander_members` SELECT
  and put the tag LAST;
- tournament register and tournament pay each had their own check and put it
  FIRST (`buyInChargeNotes`, `payoutNotes`, `verifiedEntryMemberId`);
- league dues called the database rule and built the tag with its own template;
- `title31.js` held `memberTagFor` / `MEMBER_TAG_PATTERN`, imported by some
  writers and not others.

The writers that did not remember it simply wrote rows with a name and no
member: four database functions (rebuys, add-ons, converted
pre-registrations, promotion payouts; fixed by migration 20261218024235 with
`commander_member_cash_tag`), league season prizes (`recordPromoPayout` had no
way to carry a winner) and league dues before that day. A member's money then
dropped out of that member's history and Title 31 total, and readers fell back
to matching typed names. Separately, the time-billing payment kept a staff
typed note as is, so a typed `[MEMBER:...]` there would have outranked the
session's own member.

## The fix

`src/lib/commander/cashMemberTag.js` is the only app code that decides and
places the tag:

- `resolveMemberCashTag(supabase, venueId, { memberId, playerId })` calls the
  database's one rule, RPC `commander_member_cash_tag(p_venue_id, p_member_id,
  p_player_id)`. No call when both ids are empty; an RPC error throws so the
  caller writes nothing; anything that is not one well-formed tag is `''`.
- `placeMemberTag(notes, tag, { maxLength })` strips any typed tag, then puts a
  confirmed tag FIRST, or LAST when the note starts with a classifying prefix
  (`[PROMO PAYOUT]`, `[CHIP FILL]`, `[TABLE CREDIT]`). A cap trims the text,
  never the tag. It throws on anything that is not a confirmed tag.
- `stripMemberTags`, `memberTagOf`, `isMemberTag`, `noteRoomBesideTag`,
  `normalizeMemberId`, `memberTagFor` (read side only, throws on a bad id),
  `MEMBER_TAG_PATTERN`. `title31.js` re-exports the old names.

Writers moved onto it:

| Writer | Before | Now |
| --- | --- | --- |
| `pages/api/cashier.js` POST | own SELECT, tag last | RPC (404 `MEMBER_NOT_FOUND` on `''`, 503 `MEMBER_CHECK_UNAVAILABLE` on error, same as before), tag first unless a classifying prefix |
| `pages/api/tournaments/[id]/register.js` | id verified earlier, own builder | `recordBuyInCharge` resolves with the verified member id and the player account; a lookup error writes no row (the keyed retry completes it) |
| `pages/api/tournaments/[id]/entries/[entryId]/pay.js` | own SELECT on `commander_members` | RPC with the entry's stored member id and player account; error stops before any write, as before |
| `pages/api/leagues/[id]/season.js` dues | RPC plus own template | RPC plus `placeMemberTag` |
| `pages/api/leagues/[id]/season.js` season prize | untagged | winner from the `m:` / `p:` key passed to `recordPromoPayout`, tag last |
| `src/lib/commander/cageTags.js` `recordPromoPayout` | untagged | optional `memberId` / `playerId`; error returns `{ error }` and writes nothing |
| `pages/api/time-billing/sessions/[id]/payment.js` | typed note kept | typed tag stripped; the member stays carried by `session_id` |

Behaviour change on purpose: register and pay now also pass the player
account, so an app player who is the single member of the venue on that account
is tagged even when no card was scanned (the same rule the database functions
use). A Bad Beat Jackpot payout has several winners and passes no id.

## The guard

`tests/unit/cashMemberTag.law.test.js`:

- unit tests of every helper and of `recordPromoPayout` tagging;
- every JS insert/upsert into `commander_cash_transactions` under `pages/` and
  `src/` must be in a file that imports `cashMemberTag.js` (and uses it), or be
  on `NO_PLAYER_ROWS` with a reason (empty today);
- no file other than `cashMemberTag.js` builds `'[MEMBER:'` by template,
  concatenation or join, `title31.js` only re-exports, and `memberTagFor` never
  reaches a note.

`tests/unit/cashierHardening.law.test.js` section 10 now recognizes
`placeMemberTag`; its untagged-writer list is empty and its ceiling is 0. The
in-memory test database (`tests/unit/helpers/memoryDb.js`) emulates
`commander_member_cash_tag` as the migration defines it.

## Readers that look at how a note begins (found in review, same change)

Tagged notes start with the member tag, so three readers that tested the raw
note against a pattern anchored at its start stopped recognising tagged rows:

- `src/lib/commander/tournamentChargeReplay.js` (`/^Tournament Rebuy:/`,
  `/^Tournament Add-?on:/`): since 20261218024235 put the tag first on rebuy
  and add-on rows, a retried paid rebuy or add-on for a member was no longer
  recognised as already charged, so the route answered "Maximum Rebuys
  Reached" / "Already Taken Their Add-On" instead of replaying it. The
  database still never charged twice, but the cashier was told the charge
  failed.
- `pages/api/tournaments/[id]/reconciliation.js`: tagged rebuys and add-ons
  were classed by row type instead of kind.
- `pages/api/cashier.js` and `pages/commander/cashier.js` (`/^Time Purchase:/`):
  a tagged prepaid card sale was not recognised as one when voided.

Root cause: the tag's position was a writer's choice that readers depended on
without saying so. Fix: `noteBody(notes)` (the note without its tag) is what
every start-anchored reader tests. Guard: `cashMemberTag.law.test.js` fails on
any `/^Word.../.test(...notes...)` in pages/ or src/ that is not given
`noteBody(...)`, and a behaviour test replays a tagged rebuy.
