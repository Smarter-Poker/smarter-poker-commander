# The Probe's Password Is Never Recorded

**What was wrong.** `tests/e2e/login-bridge.spec.ts` typed the real
`PROBE_PASSWORD` into the live login form in three browsers every 30 minutes,
with `trace` and `video` set to `retain-on-failure`. A failure uploaded
`test-results/` from this public repository for 7 days (the hourly floor probe:
14 days). A trace stores every `fill()` value, request body and session token
in plain text. GitHub masks secrets in logs, not inside artifacts.

**Why it happened.** The recording settings predate the signed-in checks. Each
later spec that signed in inherited them, and nothing connected "this run holds
credentials" with "this run records everything".

**The fix.**
- `playwright.config.ts`: a run given `PLAYWRIGHT_TEST_PASSWORD` records no
  trace and no video. Screenshots stay.
- The password-form test types a placeholder. Its request to Supabase is
  answered with the session Node was granted for the real password, so the
  form, `completeLogin()`, the staff session and the dashboard are still
  exercised, and the real password is still checked, in Node.
- `tests/unit/probePasswordIsNeverRecorded.law.test.js` pins both.

**Still needed.** `PROBE_PASSWORD` must be treated as exposed and replaced in
the GitHub secret and in `PROBE_LOGIN_PASSWORD` on Vercel together.
