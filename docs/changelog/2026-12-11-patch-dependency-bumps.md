# Patch dependency bumps (replaces Dependabot PR #338)

Eight patch releases, the same versions Dependabot proposed in #338, applied on current main through an owned branch:

| Package | From | To |
| --- | --- | --- |
| libphonenumber-js | 1.13.11 | 1.13.18 |
| stripe | 22.1.0 | 22.1.1 |
| swr | 2.4.1 | 2.4.2 |
| twilio | 6.0.0 | 6.0.2 |
| zxing-wasm | 3.1.3 | 3.1.8 |
| @types/node | 22.19.17 | 22.19.21 |
| autoprefixer | 10.5.0 | 10.5.6 |
| postcss | 8.5.23 | 8.5.34 (Next keeps its own nested 8.5.23) |

Stripe 22.1.1 restores the multipart processor for `/v1/files` uploads (broken since v22). Commander does not upload files to Stripe; the pinned API version is unchanged, so payment intents, refunds, subscriptions and the webhook handler keep their behaviour. Twilio 6.0.2 keeps `validateRequest` and the client factory the SMS guard uses.

The lockfile is the Dependabot lockfile verbatim (main's package.json and lockfile were unchanged since its base), so every entry resolves from registry.npmjs.org with a sha512 hash; `scripts/ci/check-lockfile-integrity.mjs` passes. Local checks on the exact candidate: `npm ci`, `npm test` (309 files, 3586 tests including the Stripe webhook idempotency and SMS guard suites), production build, first-load budget and the blocking undef lint.
