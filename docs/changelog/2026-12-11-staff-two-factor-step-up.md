# 2026-12-11 Staff turn on two-factor, and a gated action asks for the code then retries once

Companion: Club Arena PR (club staff step-up and enrolment, same factor logic).

## What was wrong
#339 and #345 put `guardStaffSecondFactor` / `guardCageSecondFactor` on staff
changes and every cage money write. With a role's row ON in
`public.staff_second_factor_policy` (`commander_owner`, `commander_manager`,
`commander_cashier`), a request passes only when its `Authorization` bearer is
the staff row's linked Smarter.Poker account and that JWT says `aal = 'aal2'`.
Supabase puts aal2 in the JWT only after an authenticator (TOTP) code verifies,
and no Commander screen could enrol a factor or confirm a code. Nothing in the
client understood the 403 either, so the gate could never pass: turning any
row on would have stopped every cage write for that role.

## What changed
- `src/lib/commander/commanderFetch.js` (was a one-line re-export of the
  vendored wrapper): the vendored wrapper still does the headers and the 401
  self-heal; on a 403 `SECOND_FACTOR_REQUIRED` this layer opens the step-up
  prompt and, only after a code verifies, sends the same request again exactly
  once with the aal2 token as its bearer. That header is how aal2 reaches the
  gate; the signed staff session is unchanged (law 3.3). Cancel or a wrong code
  returns the refusal to the page; a second refusal never opens a second
  prompt; refusals that arrive together share one prompt. `commanderFetchJSON`
  rides the same path. Offline replays and `resilientWrite` already go through
  this module.
- `src/lib/commander/secondFactor.js`: the factor steps (find, enrol, challenge,
  verify) and the retry, no React. The secret is shown once and never stored or
  logged; supabase-js saves the aal2 session in `smarter-poker-auth`, which
  `clientAuth.getToken` reads first.
- `SecondFactorDialog` (`src/components/commander/security/`), mounted on demand
  by `secondFactorHost.js`: code entry; QR code, manual key and verify for an
  account with no factor; a PIN-only terminal is told to sign in with its own
  account; an unlinked staff profile (`requiresEnrollment`) is told to get it
  linked.
- Settings > Security & Approvals: `StaffTwoFactorPanel` shows Two-Factor
  On/Off, This Sign In Confirmed/Not Confirmed, and the Venue Rule for the
  caller's role (`GET /api/commander/staff/second-factor`, signed staff session,
  `staffSecondFactorStatus` in auth.js; describes the caller only).
- #SmarterDesign: `sd-panel`, `sd-section-title`, `sd-metric`, `sd-button` with
  one lit `sd-primary`.

No policy row switched on. No migration. No vendor file changed.

## Not covered
- The vendored `AddBuyinModal` posts a session buy-in with plain `fetch` and no
  auth headers at all; nothing in this app imports it (only its shim), so it is
  left as it is.

## Proof
`tests/unit/staffSecondFactorStepUp.test.js` (11 cases) drives the real
`commanderFetch` against a stubbed network whose server is the real
`staffSecondFactorVerdict` with `commander_cashier` ON: refused -> step-up ->
sent exactly once more and the aal2 bearer passes the gate; no verified code ->
no retry; second refusal -> no second prompt; plus enrolment, wrong code, QR
escaping and the Settings status.
