# Open items closed (2026-12-24)

## Average stack stood still as players busted

The database keeps `total_chips_in_play` and `average_stack` as a sum of the last
typed counts. A bust sets that player to 0 and nobody recounts the rest, so
every clock and TV went on showing the starting stack (20,000 start, 13 of 20
out: shown 20,000, true 57,143), the projected finish was worked out from it,
and a wrong typed count could never be seen to disagree with the total. Average
stack is chips issued / players left. Every route that sends those columns now
passes its rows through `withChipsIssued` (`src/lib/commander/chipsIssued.js`).
Saving a count answers with chips issued against chips counted: the dealer
tablet and the Players page say so when the stacks add up to more than exist.
The hourly tournament watch had its own copy of the rule, which gave an
alternate seated later no opening stack; it uses this one.
Tests: `chipsIssued.test.js`, `dealerChipCountWarning.test.js`.

## A waiver could change without its version

The version was a label staff had to remember to change, so a signature for old
wording went on counting. The enforced version is now that label plus a
fingerprint of the exact words (`src/lib/commander/clubWaiver.js`), whether they
come from the club's own waiver or its house rules. A desk signature is held to
the same rule as a phone one. No member had signed a waiver before this.
Test: `clubWaiver.law.test.js`. Club JAQK's saved rules still named The Felt
Society, the club's former name; the name was corrected in its settings.

## Library updates (#801)

next 16.5.3, postcss 8.5.35, zxing-wasm 3.1.9, libphonenumber-js 1.13.19,
axe-core 4.11.4, eslint-config-next 16.5.3. next 16.5.2 carries security fixes.

## The orphan alarm and stacked branches

A branch merged into another that then shipped was reported as lost work
(#872). The alarm now asks whether its tip is inside any merged pull request.
Test: `orphanWatchdogRetired.test.js`.

## An import of a name that is gone

Found while testing #870 and #871 together: one removed
`splitTournamentsByStaleness` while the other had started to import it. Git
merged them cleanly, both were green, and the build passed; Add Member then
answered "Could Not Reach The Server" when a tournament entry was added. The
owning branch fixed its side. `import/named` now blocks in `lint:undef`, and
`scripts/ci/eslint-shared-resolver.cjs` lets it read the shared package.
Test: `missingImport.law.test.js`.

## System Info size

The page sat exactly on its first-load limit. Its support file and the two keys
that make it now load with the details panel (`supportDiagnostics.js`).
