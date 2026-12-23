# Dealer badge scans: refused in error, then unseen

Reported from Club JAQK on 2026-12-22. PRs #809, #813, #814 and #817 shipped without a changelog; this file covers them and the follow-up.

## What was wrong and why

- "This Dealer Badge Was Revoked Or Reissued" on a good card. Both scan routes compared the scanned text with the staff badge code whenever it began with `STAFF-`. Club member numbers can also begin with `STAFF-`, so those cards always failed. The comparison is gone; a badge that really was reissued is still refused in `resolveStaffByQrScan` (#809).
- "Dealer Record Not Found In Active Roster" for floor, manager and owner badges. The role check let them deal, but staff added before the roster sync had no `commander_dealers` row. A verified employee is now enrolled by the scan (#809).
- Every refusal says what to do next, and every scan and refusal is recorded. Staff has Check Every Badge (#814).

## Follow-up

- The rotations feed asked the database to embed the dealer through `dealer_id`, which has no foreign key. It failed twice on every request, then answered without the dealer's details. The dealer is now attached from one separate read. A foreign key was not added: 60 old rotations point at deleted dealers.
- Floor Audit has a Dealer Badge Scan type. Scans were listed as Floor Directive and could not be filtered.
- The hourly sandbox run now sends one real scan of a code that belongs to nobody and fails if the refusal is not recorded. Check mode records nothing, so nothing had proved the record was written in production.
