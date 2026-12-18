# Cashier: registration survives a reload, lighter first load, scan feedback (2026-12-18)

## 1. A reload can no longer charge a tournament buy-in twice

**What broke.** The Tournament Registration dialog
(`src/components/commander/cashier/CashierSeatAndTournamentModal.jsx`) sends a
client `idempotency_key`; `pages/api/tournaments/[id]/register.js` replays a
repeated key (`replayed: true`) and charges once. The key lived only in a React
ref. If the answer never arrived (network drop, 5xx) and the cashier reloaded
the page, the ref was gone, the next press made a new key, and the server, seeing
a new key, could record a second entry and a second buy-in.

**Why.** The one fact that made the retry safe (the key of the unanswered
attempt) had no home that outlived the component.

**Fix.** `src/lib/commander/pendingRegistration.js` (pure, storage and clock
injected) keeps unanswered attempts in `localStorage` under
`commander_pending_tournament_registration_v1:<venue>:<staff>`, each with key,
signature (tournament, entrant, re-entry), tournament id and name, entrant,
player name, amount and `startedAt`. The dialog:

- writes the attempt BEFORE the request is sent;
- on the next press for the same signature reuses, in order, the in-memory key,
  then a stored unexpired key, else a new one (`resolveRegistrationKey`);
- clears the stored attempt only when the answer settles it
  (`registrationAnswerSettles`): success or replay, or a deliberate 4xx refusal
  (a refusal records nothing). A 5xx, 408/425/429 or no answer keeps it;
- shows "A Previous Registration Is Being Completed" with the player and
  tournament for every unanswered attempt of the current entrant, so the
  cashier knows the next press completes that attempt and will not charge again.

Attempts expire after 15 minutes; malformed or future-dated entries are dropped;
storage that throws or is missing only loses the reload protection (the
behaviour before this change). The staff id is read once per dialog
(`staffIdFromSession(getStaffData())`, `terminal` when the session has none).

**Guards.** `tests/unit/pendingRegistration.test.js` (save, reuse, expire,
mismatch by tournament/entrant/re-entry/venue/staff, bounded size, throwing
storage, junk JSON, which answers settle). `tests/unit/cashierDialogRegistration.test.js`
adds: reload after a dropped answer reuses the stored key, shows the notice and
clears it on the replay; a 4xx clears it while a 5xx keeps it; another player's
pending attempt is neither shown nor reused. The first two fail on the previous
dialog (confirmed by running them against the pre-change file).

## 2. Cashier page first load

**What was found.** The brief assumed the camera decoder and the large dialogs
were still in the page chunk. They were not: every dialog and drawer is
already `next/dynamic` with `ssr: false`, and the camera decoder already loads on
first scan through `cashierDeviceActions.js`. The hardware keyboard-wedge
listener stays on the page (it must work on first paint).

**What moved.** The chip pre-order pickup banner (its lookup effect, the
dispense write, the receipt print and its JSX, about 150 lines) moved from
`pages/commander/cashier.js` into
`src/components/commander/cashier/CashierPreorderPickupBanner.jsx`, loaded with
`next/dynamic` (`ssr: false`) and rendered only while a player is selected.
`matchChipPreorder` and its helpers moved from `cashierFlow.js` to
`cashierDialogRules.js`, so the page chunk no longer carries them. Behaviour is
unchanged; the pinned source-contract tests now point at the new file and also
assert the page renders it.

**Size.** Not measured: `next build` is not run in the authoring sandbox.
Estimate: roughly 1.5 to 2 kB gzip leaves the page chunk. The cashier budget in
`scripts/ci/first-load-budget.json` is left at 157.0: lower it to CI's measured
value plus 3 kB once CI reports the post-change size, never on an estimate.

## 3. Scan feedback

**What broke.** The page's own scan path (`handleScanResult`: hardware wedge
and page camera) gave no sound or vibration for any outcome; a cashier looking
at the player could not tell a recognised card from a refused one. The dialog
played tones but never vibrated.

**Fix.** `src/lib/commander/scanFeedbackTone.js` (pure) maps an outcome
(`success`, `failure`, `alert`; anything unknown is a failure) to a
`playScanTone` kind and a vibration pattern, and performs both with every call
guarded. Tones are NOT re-implemented: `scanFeedback.playScanTone` already
synthesises distinct success and failure tones with Web Audio, honours the
global mute and the scan sound preference, and handles a missing or suspended
AudioContext; a second oscillator would drift from it. Vibration uses
`navigator.vibrate` where it exists and honours the existing device haptics
preference (`tabletHapticsEnabled`, default on). The page signals through
`cashierDeviceActions.signalCashierScan`, the module each read already loads,
so the first load does not grow. The dialog's card and voucher lookups use the
same helper.

**Guards.** `tests/unit/scanFeedbackTone.test.js`: distinct tones and
patterns, mute, haptics off, throwing dependencies, pattern immutability,
missing `navigator.vibrate`, and source contracts that every outcome in the
page's scan path is signalled and that the page does not import the module
statically.

## Follow-up outside this change

`scripts/staff-spanish-coverage.mjs` should list
`src/components/commander/cashier/CashierPreorderPickupBanner.jsx`. Its strings
already have Spanish entries (they moved from the covered cashier page), but the
coverage law only checks listed files.
