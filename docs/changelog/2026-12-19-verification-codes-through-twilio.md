# Verification codes go through Twilio again

**Owner direction, 2026-12-19:** the Twilio account is topped up and back up.
Prelude had been added while Twilio was locked out; it is removed everywhere and
Twilio is the one SMS provider.

**Codes.** `POST /api/commander/verify-sms` mints the 6-digit code itself
(`crypto.randomInt`) and texts it through the vendored `sendSMS`
(commander-shared `twilio.js`, synced at `baad9925`). Commander's Vercel project
holds no Twilio credentials, so the text goes through the World Hub's signed
`commander-sms` relay, which holds the platform's Twilio account and checks
suppression and STOP opt-outs before sending. The token the browser keeps binds
code, phone and expiry; verify needs the real code. A token is returned only for
a code the relay accepted: a suppressed or opted-out number answers 400, a relay
that cannot send answers 503 (platform) or 502 (provider), and with no SMS
transport the route answers 503 before any counter is spent. Every earlier guard
stays: allowed country and line type, in-memory and database limits, the
platform-wide ceiling and the 60-second repeat-tap guard (a fresh token for the
same number sends nothing).

**Every other Commander text** (seat calls, waitlist timeouts, payouts,
break-table moves, end-of-day digests) reaches Twilio through the same relay
with the synced `sendSMS`; before, those senders answered "Twilio not
configured" on Commander and texted nobody.

The Prelude keys are removed from the `smarter-poker-commander` Vercel project
after the live deployment is verified. Open PR #493 (Prelude seat-open
delivery) is closed unmerged.

Tests: `tests/unit/verify-sms-twilio-relay.law.test.js`,
`tests/unit/verify-sms-repeat-tap-keeps-code.law.test.js`,
`tests/unit/w2c-sms-send-limits.test.js`, `tests/unit/x1-sms-pumping-guard.test.js`.
