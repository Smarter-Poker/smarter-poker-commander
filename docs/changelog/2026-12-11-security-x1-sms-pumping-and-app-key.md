# 2026-12-11 Security lane X1: SMS pumping guard, Twilio retired from verify-sms, per-app Supabase key

- `pages/api/commander/verify-sms.js` (anonymous staff registration code send):
  - destination guard `src/lib/commander/smsSendGuard.js` (libphonenumber-js max): allowed
    countries read by region (Caribbean +1 refused), personal line types only (premium,
    toll free, shared cost, personal redirect refused);
  - durable caps added: number 8/day, address 20/day, and the platform-wide ceiling
    (`check_rate_limit_strict` keys `sms-guard:global:hour` 60 and `:day` 300, the same keys
    the World Hub counts); the counted address is x-real-ip or the rightmost forwarded hop,
    never the client-written leftmost x-forwarded-for;
  - Prelude only, with `signals.ip` and `signals.user_agent`; no Twilio fallback, and
    TWILIO_AUTH_TOKEN is no longer a fallback HMAC base.
- `src/lib/supabaseSecretKey.cjs`: prefer `SUPABASE_SECRET_KEY` (sb_secret_) over the legacy
  service key, installed in next.config.js and instrumentation.js; `requireServiceRoleKey`
  resolves it at call time.
- Tests: `tests/unit/x1-sms-pumping-guard.test.js`, `tests/unit/x1-supabase-secret-key.test.js`;
  updated w2c-sms-send-limits, smsSafety law, hardening law 6.
- The `twilio` dependency stays: waitlist calls, broadcasts, notifications and settings still
  use it (listed in the PR).
