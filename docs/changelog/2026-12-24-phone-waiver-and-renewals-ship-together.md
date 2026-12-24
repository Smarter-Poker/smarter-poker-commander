# The phone waiver, renewals and bundles ship together (2026-12-24)

Combines #620 (a player signs the club waiver on their phone) and #627 (renew
inside Add Member; membership with seat time or a tournament entry in one
payment). Both change `members/enroll.js` and the Add Member window.

Installed in production before this merged, with the owner's approval, and their
live proofs read back true: `20261224174656_commander_prefill_presigned_waiver`
and `20261224174752_commander_member_bundle_obeys_the_cage`. The files carry the
versions the database recorded, and the installed function's body has the same
checksum as the file.

New: `phone-waiver-bundle-and-renew.spec.ts`. Neither feature had been opened in
a browser. It signs on a phone-sized page, files that same signature from the
desk, sells both bundles, signs again when the club changes its waiver, and
loses a renewal's answer without selling it twice.
