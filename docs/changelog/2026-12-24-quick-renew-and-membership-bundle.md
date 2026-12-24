# Quick Renew and the membership bundle in Add Member (2026-12-24)

**Quick Renew.** When Add Member finds a returning member whose membership ended, staff renew it in
place: plan, payment, employee PIN, receipt. A new ID scan is asked for only when the ID on file has
expired or the club waiver changed. Open In Cashier stays for a promo code or an expired-ID override.

**Bundle.** The payment step can add first seat time or a tournament entry to the membership: one
payment, one PIN, one receipt plus the entry ticket. `commander_enroll_member_bundle` writes both
parts in one transaction or neither.

Built on 2026-12-13 and never merged. The cage changed under it, and these were wrong:

| Fault | Why | Guard |
| --- | --- | --- |
| A renewal could be charged twice: a lost answer, then another PIN or method, made a new key | The key followed the form, not the sale | `quickRenewPanel.test.js` |
| A renewal ignored the unused-term credit, referral bonus, member event, self-exclusion and daily limit | It called the sale function as it was before those existed | `member-quick-renew-bundle.test.js`; both desks share `membershipSale.js` |
| The bundle's buy-in row did not name the member | Written before `cashMemberTag.js` | `test-member-bundle-checkout.sh` |
| The bundle refused a paused event, passed waiting alternates, and would clash with an online sign-up | Own copy of the registration rules | Every gate is `registerPlayerForTournament`; the function repeats them under the lock |
| Cash on an expired ID went through on the enrollment override | The Title 31 stop came later | Route test, law test and the Postgres script |
| The tournament list asked for no status, so a long history hid today's event | Fixed at the Cashier later | It uses the Cashier's `OPEN_REG_QUERY` |
| A repeated sale could seat and award again, and an alternate's ticket read as a seat | The replay was treated as a first sale | `member-quick-renew-bundle.test.js` |

Database: `20261214040354` was installed on 2026-12-14 but was missing from this repository.
`20261224174752_commander_member_bundle_obeys_the_cage.sql` replaces the function and must be
installed before this ships. Late registration is decided by `registrationWindow.js` alone; the
function refuses if the event's clock moved after it was judged. The drawer is set by the table's
own trigger.

Not bundled, by design: re-entries, discounts, vouchers, dealer bonuses, split payments, alternates
and online sign-ups. Staff are told to take those at the Cashier.
