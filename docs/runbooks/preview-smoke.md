# Preview release smoke (Reports & Systems)

`scripts/smoke-preview.mjs` opens the 20 Reports & Systems pages of a Vercel
preview deployment in headless Chromium and fails when any page:

- prints a console error or throws an uncaught page error;
- gets a 5xx answer from the preview while it loads;
- shows an empty main region (nothing after the header) or the
  "Something Went Wrong" error boundary.

After the pages, every API route they called is requested once more from the
script with no credentials. A route that starts refuses (401, 403, 400); a
route that cannot even start answers 5xx, and the smoke fails.

## What it signs and what it never uses

No production credential, password or PIN is used, requested or needed.

The browser carries the same local fixture session the e2e specs use
(`tests/e2e/reports-systems-lane-*.spec.ts`): an owner staff record in
localStorage with an invalid signature, and a `commander_admin_session` cookie
signed by the script with `SMOKE_SESSION_SECRET`. Every `/api/*` call the
pages make is answered inside the browser with fixture data, Supabase calls
get empty lists and every other host gets an empty reply, so nothing reads or
writes a real room. The preview's server never accepts the fixture session.

`SMOKE_SESSION_SECRET` can be any local value. It only signs the fixture
cookie; the pages it opens do not depend on the cookie being accepted.

Production hosts (`commander.smarter.poker`, `smarter.poker`) are refused.

## Run it

```bash
# against a preview (find its URL on the pull request or in the Vercel deployment list)
SMOKE_SESSION_SECRET=local-smoke-only \
  node scripts/smoke-preview.mjs https://smarter-poker-commander-<hash>.vercel.app

# previews behind Vercel Authentication: add the project's
# "Protection Bypass for Automation" token (Vercel > Project > Settings > Deployment Protection)
VERCEL_AUTOMATION_BYPASS_SECRET=<token> SMOKE_SESSION_SECRET=local-smoke-only \
  node scripts/smoke-preview.mjs https://smarter-poker-commander-<hash>.vercel.app

# against a local production build
COMMANDER_PIN_SESSION_SECRET=local-commander-metrics-test-only npx next build
npx next start -p 3204 -H 127.0.0.1 &
SMOKE_SESSION_SECRET=local-commander-metrics-test-only node scripts/smoke-preview.mjs http://127.0.0.1:3204
```

Options: `SMOKE_ROUTES=/commander/settings,/commander/exports` checks a subset;
`SMOKE_JSON=1` prints the result as JSON; `SMOKE_API_PROBE=0|1` skips or forces
the no-credential API probe. The probe runs by default against a preview and is
skipped for a local build on 127.0.0.1, which has no database behind it (its
public routes, such as `/api/commander/tournaments`, answer 500 there by design). Exit code 0 is a pass, 1 a failure,
2 a refusal (bad URL, production host, no secret).

The Playwright browser must be installed once: `npx playwright install chromium`.

## Reading a failure

Each failing page lists what failed: the console text, the 5xx URL, or
"Main Region Is Empty". A console error from a page usually means the page
mis-read a fixture answer shape the real API also sends; reproduce it with
the page's e2e spec against a local build before blaming the preview.
