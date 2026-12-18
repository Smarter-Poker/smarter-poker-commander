# Cashier: the defects the class guards exposed, closed (2026-12-17)

Follow-up to the cashier repair (#738, #739, #740) and its root-cause record
(`docs/postmortems/2026-12-17-cashier-repair.md`). The class guards listed
these as KNOWN DEFECT; each is now fixed at its source and its allowlist entry
removed (allowlists only shrink).

## Closed

- **Find Player and Print Member Card searches**: a failed search showed "No
  Players Found". It now shows "Could Not Search Players" with Retry; stale
  answers are dropped.
- **Membership price quote**: a failed quote was stored as "no quote", and the
  sale fell back to the list price without the member's unused-time credit.
  A failure now shows an error with Retry, and the desk will not collect
  without a server quote for this member, plan and promo.
- **Vault markers and safe-deposit boxes**: matched and attributed by display
  name. A marker is now attributed only to the member the cashier selected; a
  box is found by number and its member can no longer be changed by a later
  request. Name-only markers and boxes are labelled "Unconfirmed: Same Name"
  and money leaves them only after an identity confirmation that the server
  also requires (`409 IDENTITY_CONFIRMATION_REQUIRED`).
- **Tournament payout rows** carry the verified member tag, so a member's
  payouts are in their Title 31 total and history.
- **Cross-venue tournament list** reports `truncated`.
- **Blind count expected cash**: one function (`expectedDrawerCash.js`) for the
  Daily Cage Drawer and the blind count.
- **Member names in addresses**: the Waitlist Desk and league badge links carry
  the member id; the badges route reads the name from the member record.

## New guards

`tests/unit/cashierRemainingDefects.law.test.js` covers the defects that had
"Guard: none yet" (12, 13, 15, 16, 17, 20) and the id-only links.
`cageMemberIdentity.test.js`, `cashierFailedLoadStates.test.js` and
`tournamentPayoutMemberLink.test.js` cover the fixes above.

## Reported, not changed

- Close-day and shift-handoff show and store the API's `expected_cash_drawer`
  (net cash flow, without the opening bank) as "expected cash". Whether those
  counts include the bank is a financial-record decision.
- A venue marker-limit policy keyed by name can raise a namesake's cap up to
  the venue maximum; closing it means re-keying those policies by member id.
