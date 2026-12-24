# Vendored ScanMemberModal: cashier link by member id only (2026-12-17)

Synced `vendor/commander-shared/src/components/commander/members/ScanMemberModal.jsx`
from Smarter-Poker/commander-shared#212 (upstream e359e2b) with
`scripts/sync-vendor-from-upstream.sh`. The Add Time link into the cashier no
longer carries the member's name (browser history, server logs); the cashier
loads the member by `member_id`.

`MemberDetailPanel.jsx` has the same upstream fix but was NOT synced: the
vendored copy is behind upstream by unrelated work (a "Temporary Paper ID"
ID type and a lost-card button). Commander's server does not know that ID
type, so a whole-file sync would offer staff an option the server rejects.
That file needs its own sync with the ID type supported first.
