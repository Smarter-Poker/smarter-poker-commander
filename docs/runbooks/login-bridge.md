# Runbook: the Smarter.Poker -> Club Commander login bridge

**Owner:** whoever is on the `login-bridge-probe` issue. **Last incident:** 2026-12-09 (registrar expiration and parked DNS).

## How a sign-in works (read this once)

```
smarter.poker (hub)                              commander.smarter.poker
-------------------                              -----------------------
Supabase session in localStorage                 Supabase session in localStorage
 key 'smarter-poker-auth'                         key 'smarter-poker-auth'  (separate origin!)
        |                                                 ^
        | click Commander orb                             |
        v                                                 |
POST /api/auth/commander-sso  --one-time token-->  /auth/sso?token&uid
 (Bearer = hub access token)                     POST /api/auth/sso-exchange -> magic-link OTP
                                                 supabase.auth.verifyOtp()  -> commander session
                                                 completeCommanderLogin()   (staffSession.js)
                                                   POST /api/commander/check-subscription (Bearer)
                                                   <- { subscription, staff_session (HMAC-signed) }
                                                   localStorage.commander_staff = staff_session
                                                 -> /commander/dashboard
```

Every guarded API needs **two** things: the Supabase Bearer token (`Authorization`)
and the signed staff session (`x-staff-session`). The staff session is derived,
has a 24h TTL (renewable to 48h via `/api/staff-session/renew`, no DB), and is
invalidated by a signing-secret change. When it goes stale, `commanderFetch`
re-mints it from the live Supabase session and retries
**before** anything is shown. Only when the Supabase session itself is gone
does the user see "Your Session Is Not Valid" / "Sign In Again".

`smarter.poker/commander/*` is a Vercel rewrite to the commander app. Its HTML
must load `/_next/*` from `commander.smarter.poker` (`assetPrefix` in
`next.config.js`), or every chunk 404s on the hub origin and the page spins
forever.

## The guards (what fails, and where)

| Layer | What | Where |
|---|---|---|
| Source | `no-undef` blocking lint | `npm run lint:undef`, CI step "Undefined identifiers (blocking)" |
| Source | Login-bridge law (static pins) | `tests/unit/loginBridge.law.test.js` |
| Behaviour | DNS/TLS/socket failure classification and registrar evidence, including registry auto-renew grace | `tests/unit/loginBridgeTransport.test.js`, `tests/unit/domainHealth.test.js`, `tests/unit/loginBridgeProbeRoute.test.js` |
| Behaviour | staffSession suite | `tests/unit/clientStaffSession.test.js` |
| Pull request | Structural probe against the built commit (`next start`, local mode) inside the REQUIRED `build` check | `ci.yml` step "Start the build and probe it" -> `scripts/probe-login-bridge.mjs` with `PROBE_LOCAL=1` |
| Production | Structural + signed-in probe, hourly at :22 (PRIMARY, real cron); two consecutive failures page by SMS | Open Claw on Hetzner (`CRITICAL_JOBS` in the hub dispatcher) -> `smarter.poker/api/commander/internal/login-bridge-probe` -> `pages/api/internal/login-bridge-probe.js` -> `src/lib/probe/loginBridgeProbe.mjs` |
| Production | Structural + signed-in probe, every 30 min (secondary, files the issue) | `.github/workflows/login-bridge-probe.yml` -> `scripts/probe-login-bridge.mjs` (CLI over the same core) |
| Production | Bounded public registrar lookup before authentication; expiration/delegation errors and approaching renewal appear in the same report | Both CLI and HTTP callers use `src/lib/probe/domainHealth.mjs`; the existing GitHub observer remains reachable when the application domain fails |
| Production | Real-browser E2E, every 30 min, in Chromium + WebKit + iPhone Safari, including the hub -> Continue -> dashboard hop | same workflow, job `e2e` -> `tests/e2e/login-bridge.spec.ts` (`playwright.config.ts` projects) |
| Runtime | Browser-local `commander.auth.*` messages and server logs | `src/lib/authFlowMonitor.js` |

The probe files ONE self-updating issue labelled `login-bridge-probe` and closes
it when green. Its title distinguishes an observed login failure, a registrar
failure, and an approaching renewal. A renewal-risk issue does not claim that
login is currently broken.

The browser job (`e2e`: the bridge spec and the signed-in staff header census)
writes its own section into the same issue when it fails, with the failing
legs and every census `FAILURES` line, or opens the issue if none is open
(`scripts/ci/login-bridge-incident.mjs`, since 2026-12-11). The probe job keeps
that section when it rewrites the body and does not close the issue while the
section is there; the browser job clears the section when it passes again and
closes the issue when the probe was green in the same run.

## First: can the custom domain connect?

An `ERR_CONNECTION_CLOSED`, DNS error, or TLS handshake failure happens before
the SSO page executes. Check the actual custom domain and its registration
before editing authentication code. A Vercel deployment marked READY proves
the build exists; it does not prove the parent domain reaches that build.

On 2026-12-09 Namecheap's registrar RDAP recorded expiration at
`2026-12-09T15:58:59Z` (9:58:59 AM America/Chicago). The parking page stated
that registration had expired, and the registrar nameservers changed to
`dns101.registrar-servers.com` and `dns102.registrar-servers.com`. The Vercel
zone and Commander production deployment were still intact. Resolver caches
temporarily let some pages work while fresh lookups reached the parking host.

1. Read `https://rdap.namecheap.com/domain/smarter.poker` and specifically its
   **registrar expiration** event. The registry's later expiration during an
   `auto renew period` does not prove paid renewal at Namecheap.
2. Renew/reactivate the existing domain in the owner's Namecheap account.
   Verify its renewal setting and effective payment method there. The probe
   does not purchase a renewal, change account settings, or edit DNS.
3. Confirm the intended delegation is restored to `ns1.vercel-dns.com` and
   `ns2.vercel-dns.com`. Preserve the existing Vercel DNS zone, including auth,
   engine, and mail records. Do not replace it with a new zone or pin Vercel
   edge IP addresses. Investigate an intentional provider change before
   changing the maintained expected nameserver set.
4. Verify fresh DNS and HTTPS for Commander, the hub, engine, and auth, plus
   the apex MX records. Inspect Vercel's live domain configuration separately
   from its stored project-domain verification. Propagation can differ across
   resolvers after the registrar accepts recovery.
5. Run the existing probe and browser bridge test with a newly generated SSO
   ticket. Old tickets are short-lived and cannot prove restored sign-in.

The public registrar lookup has a four-second deadline covering headers and
body, a 128 KiB response cap, no credentials, and no followed redirects. It
runs only for the canonical production origins, never local/preview checks.
Missing, conflicting, or unreadable RDAP data is **unknown/WARN**; it does not
block authentication or erase application failures. Confirmed registrar expiry
or unexpected delegation blocks only the observer's signed-in requests, while
unsigned application checks still collect transport evidence. It does not
alter the application's login behavior. The CLI forwards a confirmed block to
both existing browser jobs, which are explicitly SKIPPED with a reason rather
than seeding a session into a parked domain. Other failures and unknown RDAP
data still run the independent browser checks.

Renewal is reported as WARN within 60 days and as an explicit **renewal-risk
FAIL** within 30 days, so the existing incident path gives time to act before
expiration. Neither warning asserts that a current login failed. Both
callers retain one report formatter, and the HTTP caller retains registrar
failure codes in its existing `cron_execution_log` and alert response.
An existing registrar/renewal incident stays open through an unreadable RDAP
response, even if cached application requests pass. It closes only after
positive registrar evidence (matching delegation and expiration beyond the
30-day risk window) and successful application checks. Unknown is not recovery.

Official registrar instructions:
[expiration behavior](https://www.namecheap.com/support/knowledgebase/article.aspx/10064/2207/what-happens-to-my-domain-name-after-it-expires/)
and [expired-domain renewal](https://www.namecheap.com/support/knowledgebase/article.aspx/241/2207/how-can-i-renew-my-expired-domain/).

## If the domain connects: is it a 401?

A page reading `CRITICAL /api/internal/login-bridge-probe failed 2x in a row:
HTTP 401 {"error":"Unauthorized"}` is **not** a broken sign-in. That body is
the HUB RELAY's own refusal (World Hub `pages/api/internal/login-bridge-probe.js`),
which happens before Commander is called at all. Commander's own 401 carries a
`ticket` field and the relay adds `relay` and `commander_status`, so a bare
`{"error":"Unauthorized"}` means the dispatcher's `CRON_SECRET` was rejected by
the hub - the probe never ran.

On 2026-09-05 that exact page arrived while the bridge was passing 36/36
checks on both legs. `CRON_SECRET` had been rotated in Vercel at 03:20:56 UTC
and never reached the Open Claw host, so **every** cron job on the estate was
401ing; this probe is just the one wired to page. Confirm in one command,
before opening anything:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -m 90 \
  -H "Authorization: Bearer $CRON_SECRET" \
  https://smarter.poker/api/internal/login-bridge-probe
```

200 (or 500 with failing rows) means the relay let you in and the answer is
real - continue below. 401 means the secret drifted: the fix is
`/etc/openclaw.env` on the Open Claw host - the `EnvironmentFile` that
`openclaw.service` reads - then `systemctl restart openclaw`. Editing
`/opt/openclaw/.env` does nothing; it is only the deploy seed, and the 3.5-hour
repair on 2026-09-05 lost a restart cycle to that. See the World Hub changelog
`docs/changelog/2026-09-05-the-secret-file-that-is-read-and-the-one-that-is-not.md`.

## Triage, fastest first

1. **Open the probe issue.** The table names the exact check. Most-likely rows:
   - `all N chunks ... load as JavaScript` on the **hub** URL -> `assetPrefix`
     lost or the hub rewrite changed. Check `next.config.js`, hub `vercel.json`.
   - `login chunk has no free completeLogin( call` -> someone re-broke
     login.js. The law test should have caught it; check whether CI was skipped.
   - `guarded API rejects an UNSIGNED staff session` failing -> the HMAC gate
     in `src/lib/commander/auth.js` was weakened. Security issue; fix first.
   - `signing secret configured` / `service-role key configured` -> Vercel env
     vars removed. See `staff-session-secret-rotation.md`.
   - `auth configuration ready ...` (CLI run) -> since 2026-12-10 the public
     `/api/health` answers only `auth.ready`; the per-secret rows go to the
     Open Claw run, which presents the probe ticket (or `Bearer CRON_SECRET`).
     Read that run's rows to see which secret is missing.
2. **Run it yourself:** `node scripts/probe-login-bridge.mjs` (add
   `PROBE_EMAIL`/`PROBE_PASSWORD` for the signed-in leg). It prints a table.
3. **Reproduce in a browser:** `CI=1 PLAYWRIGHT_BASE_URL=https://commander.smarter.poker npx playwright test tests/e2e/login-bridge.spec.ts`.
4. **Fix forward.** Never `--no-verify`, never weaken a pin. If a pin is wrong,
   change the code AND the pin in the same PR and say why.

## Secrets this depends on (names only)

| Secret | Where | Used by |
|---|---|---|
| `COMMANDER_STAFF_SESSION_SECRET` (fallbacks: `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`) | Vercel: smarter-poker-commander | signing + verifying `x-staff-session` |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel: smarter-poker-commander, hub-vanguard | check-subscription, sso-exchange, commander-sso |
| `PROBE_EMAIL`, `PROBE_PASSWORD` | GitHub repo secrets | signed-in probe leg + Playwright signed-in spec (a Commander owner test account) |

Until `PROBE_EMAIL`/`PROBE_PASSWORD` exist, the GitHub probe and E2E run their
signed-out legs only and say so in the log. The Open Claw job uses
`PROBE_LOGIN_EMAIL`/`PROBE_LOGIN_PASSWORD` (Vercel env on
smarter-poker-commander, already set) and so runs the signed-in leg.

| `SUPABASE_JWT_SECRET` | Vercel: smarter-poker-commander AND hub-vanguard (same Supabase project, so the same value by construction) | signs/verifies the `X-Probe-Ticket` the hub relay presents to the Open Claw probe route |
| `CRON_SECRET` | Vercel: smarter-poker-commander (optional; must equal hub-vanguard's to be useful) | manual/curl access to the probe route; NOT what Open Claw uses since 2026-09-04 - a copy drifted on its first day |

The Open Claw run is visible three ways: the dispatcher journal on the
`openclaw-dispatcher` VM (`journalctl -u openclaw`), a row per run in
`cron_execution_log` (`job_name = '/commander/internal/login-bridge-probe'`,
which the hub's `check-cron-liveness.mjs` and `cron-staleness-watchdog` read),
and on failure the Commander server error log. Run it by hand:
`curl -H "Authorization: Bearer $CRON_SECRET" https://smarter.poker/api/internal/login-bridge-probe`
(the hub relay; it mints the ticket and returns Commander's answer verbatim).
Two consecutive non-200s from that relay page by SMS (`CRITICAL_JOBS`).
