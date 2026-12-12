# Two Flaky Tests Fixed At Their Cause

## Login bridge probe: "socket closed before HTTP responds"

`tests/unit/loginBridgeTransport.test.js` failed in CI run 48886994753 with the commander leg reported as `commander_transport_timeout` (REQUEST_TIMEOUT after 20009ms) instead of `commander_transport_connection`.

**Cause.** The test server destroyed each socket the moment it was accepted. On Node 20 (the CI runtime), the first `fetch` a process makes waits for undici's HTTP parser to initialise before it listens to the socket, and a reset that lands in that window is never seen: the fetch stays pending until the probe's own deadline aborts it. Measured on Node 20.20.2: the first fetch in a fresh process hung to the deadline 3 of 3 times, every later fetch failed in a few ms with ECONNRESET; Node 22 and 24 never hung. Whether the test hit it in CI depended on whether an earlier test file in the same vitest worker had already made a real fetch, so it failed only sometimes. The earlier change that raised the test deadline from 1000ms to 20000ms could not help: the fetch was not slow, it was never going to settle.

**Fix.** The test server now waits for the request bytes, records the request line, and then destroys the socket. That is exactly "a server that accepted the request and hung up without an HTTP response", it no longer races undici's setup, and the test now also asserts that the probe's `GET /commander/login` really reached the server. The classification assertion is unchanged. The probe code was right: a connection that genuinely never settles is reported as a timeout by its deadline.

Node 20.20.2, `vitest run -t "socket closed before HTTP"`, one fresh process per run:

- Before: 0 of 50 passed (every run hung to 20s and reported a timeout).
- After: 50 of 50 passed.

## Commander metrics: System Health Score card at 1440

`tests/e2e/commander-metrics.spec.ts` "dashboard and tournament controls center metrics and clear search icons" failed all three attempts in some CI shards: `/commander/admin` never showed the System Health Score card or the PIN gate.

**Cause.** A page bug, not a fixture problem. The CI trace and page snapshot show the Overview replaced by "Failed To Load Venues (200)" while every response was `{ success: true }`. The admin page's load effect depends on `router`, whose identity changes right after hydration, so the effect runs twice and aborts the first run. On a fast machine the abort lands before the first response and `fetch` rejects with AbortError, which was handled. On a loaded CI runner the first response had already arrived (trace: both 200s at .803, second request at .831), so the abort landed while the body was being read; `res.json().catch(() => ({}))` turned that AbortError into `{}`, the aborted run set "Failed To Load Venues (200)", and the live run, which had already cleared the error, never cleared it again. A real user on a slow device sees the same false error.

**Fix.** `loadAdminData` and `loadTelemetry` in `pages/commander/admin/index.js` stop writing state once their signal is aborted (after every await, and in `finally`), so only the current run decides what the page shows. #386 landed on main while this was in progress with the two guards after the venues and exports body reads; this change keeps those and closes the rest of the same race: the exports fetch itself, the aborted run's `finally` (which cleared `isLoading` under the live run), and the telemetry load, which had no guard.

**Proof.** A diagnostic copy of the spec (not committed) forced the CI ordering by delaying `AbortController.abort` 60ms and the body read 150ms, so the first load's response arrives before the re-run aborts it:

- Old build: 3 of 3 failed, each with the exact CI page snapshot ("Failed To Load Venues (200)").
- Fixed build: 25 of 25 passed.

The unmodified spec, `CI=1`, retries off, webpack production build (`npm run build` + `next start`), `--repeat-each=25` over both widths:

- Old build: 50 of 50 passed locally (this machine never reaches the race on its own); CI failed all retries in several shards.
- Fixed build: 50 of 50 passed.
