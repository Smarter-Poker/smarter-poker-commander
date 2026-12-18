# Cash rows written in the database carry the member; live-entry indexes installed

Date: 2026-12-18 (America/Chicago 2026-12-17 evening), owner-approved.

## 1. One live tournament entry per person: installed

`supabase/migrations/20261218023535_commander_tournament_entry_live_identity.sql`
(moved from `docs/database/pending/`). Pre-flight at install: 0 conflicting
groups among 2,112 entries. Live proof true. The route handling shipped in
#744 is now active.

## 2. Database-written cash rows carry the member tag

### What broke and why
The cage ledger links a cash row to a venue member by the note tag
`[MEMBER:<uuid>]`. The API writers were fixed on 2026-12-17 (#740, #741), but
four functions write cash rows inside the database and never had it:
`commander_txn_tournament_rebuy`, `commander_txn_tournament_addon`,
`commander_convert_tournament_preregistration` and
`fn_commander_promo_payout_atomic`. A member's rebuys, add-ons, converted
online registrations and promotion payouts were missing from that member's
cage history and Title 31 total, which then fell back to the typed name (class
C2, docs/postmortems/2026-12-17-cashier-repair.md). Root cause: the tag was a
convention each writer had to remember, so the writers outside the API did not.
(`fn_commander_record_tournament_payouts`, named in the 2026-12-17 report,
writes no cash row; nothing to change there.)

### Fix
`supabase/migrations/20261218024235_commander_cash_rows_carry_member.sql`:

- `commander_member_cash_tag(venue, member_id, player_id)` is the one place
  that decides the tag. It returns `[MEMBER:<uuid>]` only for a member of THIS
  venue: the given member id, else the single member of this venue linked to
  the player account; otherwise `''`. Never a guess, never another venue's
  member. Server-only grants.
- The four functions call it. Tournament notes put the tag first (directorDesk
  originalBuyIn, the entry receipt and the charge replay anchor on the closing
  "(ID: <entry>)", exactly as the API's buyInChargeNotes does); the promotion
  note keeps the "[PROMO PAYOUT]" prefix that cashierUtils classifies by and
  puts the tag last, within the 500-character limit.
- Every other line of the four bodies is the live definition of 2026-12-18.

### How it was installed
The bodies total 43 KB. Production was changed by a server-side rewrite of the
live definitions that replaces only the edited lines and raises if any anchor
is not found exactly once. It was rehearsed on copies of the live bodies, then
production was compared with a database built from this repository file:
`md5(pg_get_functiondef)` and the grants match for all five functions. Live
proof true; helper spot-checked on a real member (own venue tags, another
venue and junk do not).

## Guards
- `scripts/ci/test-cash-rows-carry-member.sh` (CI postgres job): helper venue
  isolation, account fallback, ambiguous account, junk; rebuy, add-on and
  pre-registration notes with the tag first and "(ID: <entry>)" last; replay;
  grants.
- `tests/fixtures/promo-payout-member-tag-proof.sql`, run by
  `scripts/ci/test-comps-and-promotions.sh`: payout by member id, by account,
  neither, another venue's member, and a 700-character label that still ends
  with the whole tag inside 500 characters.
- `tests/unit/cashRowsCarryMember.law.test.js`: the newest definition of each
  of the four calls the helper with the tag in the right place; nothing else
  builds `[MEMBER:` in SQL; any new cash-writing function calls the helper or
  is listed with a reason.
