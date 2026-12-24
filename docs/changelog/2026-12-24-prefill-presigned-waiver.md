# A player can sign the club waiver on their phone (2026-12-24)

The lobby pre-fill page (`/commander/prefill?venue=<id>`) shows the club's
current Club Rules and Waiver. The player may tick I Agree, sign with a finger,
and get the usual 15 minute code. When the desk applies the code in Add Member,
the waiver step says who signed, which version and when, and there is nothing
left to sign. Signing is optional. The signature is saved to the member's
private documents by the same upload the desk pad and the counter iPad use.

## Faults found while finishing it, and what guards each one

- **Wrong column name.** The branch wrote `waiver_signature`. Production's
  column is `waiver_signature_data`, beside `waiver_accepted` and
  `waiver_signer_name`, so every signed pre-fill would have been refused. The
  branch was written against its own unapplied migration. A test now compares
  the stored row with the generated live schema manifest.
- **A signature could go on another person's record.** The name was optional
  and nothing compared the signer with the member being added, and applying a
  second code without a signature kept the first player's. Signing now needs the
  full name; Add Member compares it with the member's name and otherwise asks for
  a fresh signature; a new code always drops the last one; and `members/enroll`
  checks the name again. First and whole last name must match. A missing middle
  name is accepted, a different one is not.
- **An empty picture could pass as a signature.** After a failed Generate New
  Code the form came back with a new empty pad while the page still remembered
  ink. A new pad now reports itself empty, and an empty pad encodes to nothing.
- **An old waiver could slip through at the last step.** The version was compared
  when the code was applied, not when the sale was made. `members/enroll` now
  refuses a phone signature for any version but the current one, before money is
  recorded and never on a retry of a sale that already went through. The desk
  also takes the club's newest text with the code.
- **Signatures could stay for days.** A row was deleted only when its code was
  used or somebody else sent a pre-fill. The migration adds a five minute sweep.
- **The player's name went into the lasting audit log** before they were a
  member. The entry now holds the row id, version and result only.

## Limits on the public route

15 pre-fills per address and club, and 30 per address, in 15 minutes (existing);
200 kB body; PNG only, at most 150,000 characters, real PNG header, 40 to 4,096
pixels a side. The signature is never returned by the public route.

## Database

`20261224143000_commander_prefill_presigned_waiver.sql`. Production already has
the five columns, though no migration in this repository made them, so the file
names them as they are and adds the checks and the sweep. The screens work
before it is applied; the sweep does not run until it is.

## Known limit

A waiver is identified by its version. If a club edits the text and keeps the
same version, a signature for the earlier text still counts, as it does for
signatures taken at the desk.
