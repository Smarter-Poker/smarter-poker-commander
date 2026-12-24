# The floor probe presses the keys the screen has

Date: 2026-12-18

Issue #597 said "the production floor workflow may be broken" every hour from
2026-12-13. The floor was not broken: the failure screenshot shows the probe's
call on the screen. The card's "Claim" key had been replaced by "Clear Floor
Call", "Resolve With Note" and "On My Way", and the probe still looked for
"Claim". Everything the probe checks after that step went unchecked as well.

Why it was not caught: the probe's screen steps only ever ran against
production, after the merge. The local variant skipped them.

Fix: the steps live in `tests/e2e/floorCallScreen.ts`, follow the current keys,
and are run by the probe and by `tests/e2e/floor-call-screen.spec.ts`, which is
in the required browser list. Renaming a key now fails the pull request.
