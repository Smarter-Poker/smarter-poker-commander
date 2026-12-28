# Busy-Night Load & Concurrency Benchmark Runbook (P6-20)

**CLI Entry Point:** `scripts/ops/busy-night-load-test.mjs`  
**Automated Regression Suite:** `tests/unit/phase6BusyNightLoadTest.test.js`  
**Domain Helpers Exercised:** `src/lib/commander/waitlistDeadline.js`, `src/lib/commander/kioskMembership.js`

---

## 1. Production Safety Lock (Mandatory Exit Code `2`)

Synthetic load tests must **never** blast fake players, seat calls, or financial traffic against live poker rooms or live databases. `validateTargetSafety` in `scripts/ops/busy-night-load-test.mjs` enforces a hard fail-closed boundary:

- Any non-loopback `--base-url` (`commander.smarter.poker`, `smarter.poker`, `*.smarter.poker`, `*.supabase.co`, `*.vercel.app`, LAN IPs, or public IPs) is **immediately refused with exit code `2`** before a single socket is opened.
- Full multi-route read/write concurrency benchmarks are permitted **only** in `--mode harness` (ephemeral `127.0.0.1:0` in-memory room fixture) or against an isolated local loopback server (`http://127.0.0.1:<port>` or `http://localhost:<port>`).
- Passing `--read-only-health` permits **only** read-only `GET /api/health` checks (`allowWrites: false`) and suppresses all synthetic waitlist/seat-call/kiosk/cage requests.

---

## 2. Simulated Busy-Night Poker Room Traffic Mix (`--mode harness`)

`--mode harness` boots an isolated local Node HTTP server on `127.0.0.1:0` backed by an in-memory Friday-night poker room fixture (`18` tables, `14` active cash games, `72` waiting/called patrons, a `140`-entry running tournament at Level 6, `36` active table sessions, `96` cage cash transactions, and `40` active QR cards) with realistic async DB I/O jitter (`--jitter-ms 3` default):

| Traffic Share | Workload Key | HTTP Method & Route | Domain Logic Exercised |
| ---: | :--- | :--- | :--- |
| **30%** | `waitlist_poll` | `GET /api/commander/waitlist?venue_id=9601` | Seat-call deadline expiration (`deadlineElapsed`, `callWindowMinutes`) & live queue ETA projection |
| **30%** | `tournament_clock` | `GET /api/commander/tournaments/<id>/clock` | Blind level index, clock countdown seconds, chip-average & prize-pool calculation |
| **20%** | `cage_ledger_read` | `GET /api/commander/cashier/session-totals?table_number=<1..12>&venue_id=9601` | Non-voided buy-in / cash-out penny-exact aggregation across active table sessions |
| **10%** | `brush_seat_call` | `POST /api/commander/waitlist/call` | Optimistic status check (`409` if ineligible), monotonic `nextCallTimestamp`, 8-minute call window & `webpush_first` stamp |
| **10%** | `kiosk_card_read` | `POST /api/commander/kiosk/account` | QR-card scoped lookup, `kioskMembershipNeedsPayment` & `isPendingKioskMembership` check |

---

## 3. CLI Usage Examples

### 3.1 Deterministic Self-Contained Harness Benchmark (Recommended For CI & Operator Preflight)
```bash
node scripts/ops/busy-night-load-test.mjs --mode harness
```

### 3.2 Machine-Readable JSON Output With Custom Request Count / Jitter
```bash
node scripts/ops/busy-night-load-test.mjs --mode harness --concurrency 25 --total-requests 240 --jitter-ms 3 --json
```

### 3.3 Benchmarking An Isolated Local Next.js Build On Loopback
```bash
node scripts/ops/busy-night-load-test.mjs --base-url http://127.0.0.1:3004 --concurrency 25 --duration-sec 10
```

---

## 4. Measured Baseline Benchmark Results (2026-12-28)

Executed on the Phase 6 production-equivalent verification environment via `node scripts/ops/busy-night-load-test.mjs --mode harness` (`25` concurrent HTTP keep-alive workers, `240` concurrent requests, `jitterMs = 3`):

### 4.1 Aggregate Run Summary

| Metric | Run 1 (CLI Text) | Run 2 (`--json`) | Acceptance Target |
| :--- | ---: | ---: | :--- |
| **Concurrency** | `25` workers | `25` workers | `>= 25` workers |
| **Completed Requests** | `240` | `240` | `>= 200` requests |
| **Elapsed Wall Time** | `57.06 ms` | `59.32 ms` | `< 5,000 ms` |
| **Throughput** | **`4,205.99 req/s`** | **`4,045.54 req/s`** | `>= 200 req/s` |
| **Latency `p50`** | **`4.90 ms`** | **`5.05 ms`** | `< 50 ms` |
| **Latency `p95`** | **`11.56 ms`** | **`10.84 ms`** | `< 120 ms` |
| **Latency `p99`** | **`14.72 ms`** | **`13.79 ms`** | `< 250 ms` |
| **Latency `max`** | `19.39 ms` | `17.89 ms` | `< 500 ms` |
| **Unhandled `5xx` Errors** | **`0`** | **`0`** | **`0` (Zero Tolerance)** |
| **Socket / Transport Errors** | **`0`** | **`0`** | **`0` (Zero Tolerance)** |
| **RSS Memory Delta** | `+14.31 MB` | `+14.13 MB` | `< +64 MB` |
| **V8 HeapUsed Delta** | `+2.64 MB` | `+2.29 MB` | `< +32 MB` |

### 4.2 Per-Workload Latency Breakdown (Run 1 / Run 2)

| Workload | Requests (`n`) | `p50` (ms) | `p95` (ms) | `p99` (ms) | `5xx` Errors |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `waitlist_poll` | `72` | `4.91 / 4.84` | `12.16 / 11.23` | `14.72 / 13.48` | `0` |
| `tournament_clock` | `72` | `4.65 / 4.71` | `12.04 / 13.23` | `19.39 / 17.89` | `0` |
| `cage_ledger_read` | `48` | `5.90 / 6.05` | `12.19 / 13.34` | `12.66 / 13.79` | `0` |
| `brush_seat_call` | `24` | `4.50 / 4.67` | `9.82 / 10.24` | `10.36 / 10.81` | `0` |
| `kiosk_card_read` | `24` | `3.49 / 3.51` | `10.22 / 10.69` | `10.27 / 10.78` | `0` |
