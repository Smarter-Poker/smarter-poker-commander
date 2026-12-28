# CI Wall-Clock Timing & Browser Shard Skew Analysis (P6-23)

**Measurement Date:** 2026-12-28  
**Repository:** `Smarter-Poker/smarter-poker-commander`  
**Workflow Inspected:** `.github/workflows/ci.yml` (`CI`, required branch-protection gate: `build`)  
**Primary Measured Run:** GitHub Actions Run `52244954164` (`main`, commit `d9dc22eab8ba76cd0e729ab8d55588628f84508a`, `2026-12-28T07:06:29Z` to `2026-12-28T07:35:14Z`, conclusion: `success`)  
**Comparison Run:** GitHub Actions Run `52230908979` (`main`, commit `908141e20782bdd1e94f2e4a10fad3043056b0f8`, `2026-12-28T05:21:33Z` to `2026-12-28T05:52:42Z`, conclusion: `success`)

---

## 1. End-to-End Pipeline Critical Path Summary

`.github/workflows/ci.yml` executes in three sequential stages behind the required `build` check (`tests/unit/ciShards.law.test.js`):

1. **Stage 1 (Parallel Build & Database Proof):** `verify` and `postgres` start immediately on workflow trigger. `verify` compiles the single shared Next.js production bundle (`.next/`, `public/zxing/`, `public/tesseract/`) and uploads `next-production-build-<run_id>`.
2. **Stage 2 (Parallel Fan-Out, `needs: [verify]`):** 8 `browser (1..8)` shards (`ubuntu-latest`) and 4 `device (1..4)` shards (`ubuntu-24.04`) download the shared production bundle, start `next start -p 3199`, and run their Playwright + API resilience / WebKit suites concurrently.
3. **Stage 3 (Required Gate, `needs: [verify, postgres, browser, device]`):** `build` verifies all 4 upstream job groups succeeded.

| Pipeline Metric | Run `52244954164` (`d9dc22e`) | Run `52230908979` (`908141e`) | Notes |
| :--- | :--- | :--- | :--- |
| **Total Workflow Wall-Clock** | **1,725s (28m 45s)** | **1,869s (31m 09s)** | Trigger -> `build` gate green |
| **Stage 1 Critical Path (`verify`)** | **671s (11m 11s)** | **793s (13m 13s)** | Blocks start of `browser` and `device` |
| **Stage 1 Parallel (`postgres`)** | 128s (2m 08s) | 204s (3m 24s) | Completely hidden inside `verify` |
| **Stage 2 Critical Path (`browser (8/8)`)** | **1,032s (17m 12s)** | **1,051s (17m 31s)** | **Slowest shard in both runs** |
| **Stage 2 Second Slowest (`browser (1/8)`)** | **886s (14m 46s)** | **972s (16m 12s)** | Second straggler shard in both runs |
| **Stage 2 Median Browser Shard (`2..7/8`)** | 348s (5m 48s) | 325s (5m 25s) | Shards 2..7 finish 10-12m before Shard 8 |
| **Stage 2 Max Device Shard (`device (1/4)`)** | 566s (9m 26s) | 490s (8m 10s) | Finishes 7.8m-9.4m before `browser (8/8)` |
| **Stage 3 Gate (`build`)** | 2s | 3s | Immediate jq result check |

**Key Finding:** Total CI wall-clock time (`28.75m`) is determined almost entirely by `verify` (`11.18m`) + `browser (8/8)` (`17.20m`). Eliminating the straggler skew on `browser (8/8)` and `browser (1/8)` toward the median browser shard (`~6.0m`) or `device (1/4)` (`9.43m`) would cut `~7.8 minutes` (`27%`) off every PR's end-to-end wall-clock duration.

---

## 2. Exact Job & Step Durations (Run `52244954164`)

### 2.1 Stage 1: `verify` (`671s` / `11.18m`) & `postgres` (`128s` / `2.13m`)

| Job | Step Name | Duration (s) | Share of Job |
| :--- | :--- | ---: | ---: |
| `verify` | `Install` (`npm install --legacy-peer-deps`) | 11s | 1.6% |
| `verify` | `Undefined identifiers (blocking)` (`npm run lint:undef`) | 31s | 4.6% |
| `verify` | `TypeScript typecheck (blocking)` (`npm run typecheck`) | 99s | 14.8% |
| `verify` | `Test` (`npm test` Vitest unit + law suite) | 229s | 34.1% |
| `verify` | `Build` (`npm run build` single shared Next.js build) | 196s | 29.2% |
| `verify` | `Entry recovery and short-screen dialogs stay usable` | 13s | 1.9% |
| `verify` | `OWASP ZAP passive scan of the build (High alerts block)` | 53s | 7.9% |
| `verify` | Checkout, policy/vendor guards, upload artifact & health boot | 39s | 5.8% |
| **`verify` Total** | | **671s (11.18m)** | **100.0%** |
| `postgres` | `Install` | 12s | 9.4% |
| `postgres` | `Install PostgreSQL 17 for the isolated opening proof` | 13s | 10.2% |
| `postgres` | `Recorded room opening PostgreSQL invariants` (40 SQL/node proofs) | 95s | 74.2% |
| `postgres` | Checkout & setup | 8s | 6.2% |
| **`postgres` Total** | | **128s (2.13m)** | **100.0%** |

### 2.2 Stage 2: `browser (1/8 .. 8/8)` Shards (`ubuntu-latest`)

| Job | Total Wall-Clock | Playwright Step (`browser-specs.txt`) | API Resilience Step (`check-api-resilience.mjs`) | Setup / Install / Artifact | Run `52230908979` Total |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **`browser (1/8)`** | **886s (14.77m)** | **789s (13.15m)** | 69s | 28s | **972s (16.20m)** |
| `browser (2/8)` | 370s (6.17m) | 286s (4.77m) | 59s | 25s | 426s (7.10m) |
| `browser (3/8)` | 325s (5.42m) | 228s (3.80m) | 66s | 31s | 318s (5.30m) |
| `browser (4/8)` | 344s (5.73m) | 243s (4.05m) | 64s | 37s | 328s (5.47m) |
| `browser (5/8)` | 413s (6.88m) | 315s (5.25m) | 67s | 31s | 384s (6.40m) |
| `browser (6/8)` | 352s (5.87m) | 248s (4.13m) | 71s | 33s | 321s (5.35m) |
| `browser (7/8)` | 329s (5.48m) | 217s (3.62m) | 69s | 43s | 308s (5.13m) |
| **`browser (8/8)`** | **1,032s (17.20m)** | **939s (15.65m)** | 64s | 29s | **1,051s (17.52m)** |

### 2.3 Stage 2: `device (1/4 .. 4/4)` Shards (`ubuntu-24.04`)

| Job | Total Wall-Clock | Browser Install (Chromium + WebKit) | Tablets / Room TVs / A11y / Scroll | Cashier / Close Day / Handoff (WebKit) | Run `52230908979` Total |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `device (1/4)` | 566s (9.43m) | 54s | 140s | 343s | 489s (8.15m) |
| `device (2/4)` | 463s (7.72m) | 44s | 244s | 148s | 445s (7.42m) |
| `device (3/4)` | 380s (6.33m) | 41s | 164s | 154s | 490s (8.17m) |
| `device (4/4)` | 388s (6.47m) | 45s | 58s | 257s | 399s (6.65m) |

---

## 3. Forensic Root-Cause Analysis Of `browser (8/8)` & `browser (1/8)` Straggler Skew

Inspecting `playwright test "${SPECS[@]}" --project=chromium --list --shard=i/8` across the 97 specs in `scripts/ci/browser-specs.txt` (`883` total Chromium tests) reveals two structural facts:

1. **Why Reordering `scripts/ci/browser-specs.txt` Alone Does Not Move Shards:**
   - Playwright's CLI normalizes and sorts discovered spec file paths **alphabetically** (`accounting-connections.spec.ts` -> `waitlist-merge.spec.ts`) before partitioning into `--shard=i/8` buckets of equal **test count** (`111, 111, 111, 110, 110, 110, 110, 110` tests per shard). Changing line positions inside `scripts/ci/browser-specs.txt` produces the exact same shard assignment, and `tests/unit/phase3LaneAPerfStrictHardware.test.js` (`P3-10`) enforces specific positional distribution of `tv-soak*.spec.ts` inside `scripts/ci/browser-specs.txt`.
   - Therefore, `scripts/ci/browser-specs.txt` was intentionally left untouched so zero existing shard-position laws (`phase3LaneAPerfStrictHardware.test.js`, `browserSpecList.law.test.js`, `ciShards.law.test.js`) or parallel lane merges are disturbed.

2. **Why `browser (8/8)` (`939s` Playwright) and `browser (1/8)` (`789s` Playwright) Take 3x Longer Than Shards `2..7` (`217s-315s`):**
   - **Test-Count vs. Per-Test Duration Mismatch in `browser (8/8)` (9 files, 110 tests):**
     Alphabetical sorting places **`tablet-soak.spec.ts` (2 tests)** and **all four TV soak files** (`tv-soak.spec.ts`, `tv-soak-b.spec.ts`, `tv-soak-c.spec.ts`, `tv-soak-d.spec.ts` -> 8 tests total via `tvSoakRunner.ts`) into `t*`, right alongside **`waitlist-boards.spec.ts` (last 46 of 70 tests, `138 KB` spec)** and **`waitlist-merge.spec.ts` (31 tests, `83 KB` spec)**. Because Playwright counts each multi-minute memory/DOM soak loop as just `1` test, `browser (8/8)` absorbs all 5 soak suites plus 77 heavy multi-table waitlist tests!
   - **Multi-Window Workflow Concentration in `browser (1/8)` (17 files, 111 tests):**
     Alphabetical `a*` through `co*` clusters **`autoprint-star-tsp100iii.spec.ts` (12 full print tests)**, **`cashier-every-window.spec.ts` (8 full cage-window walkthroughs)**, **`close-day-and-handoff.spec.ts` (21 end-of-day multi-dialog workflows)**, and **all 7 `clock-*` builder/rehearsal specs (42 tests)** into Shard 1.
   - By contrast, **`browser (2/8)`** runs `cobalt-dashboard.spec.ts` (`94` fast DOM assertions) in just `286s`.

---

## 4. Law-Safe Architectural Remediation Blueprint (Next Workflow Maintenance Window)

Because `.github/workflows/ci.yml` is a CODEOWNERS-registered supply-chain file (`/.github/`), workflow topology changes should land in a dedicated CI-tuning PR with a `Security review:` block using one of two zero-test-loss strategies:

1. **Dedicated `soak` Matrix Job or File-Hash Weighting (`-7.5m` Wall-Clock Savings):**
   - Move the 5 long-running soak specs (`tv-soak.spec.ts`, `tv-soak-b.spec.ts`, `tv-soak-c.spec.ts`, `tv-soak-d.spec.ts`, `tablet-soak.spec.ts`) into a parallel 5-shard `soak` job (`needs: [verify]`, added to `build.needs`) or replace `--shard=i/8` with duration-weighted spec lists per shard using historic JUnit/JSON timings, updating `ciShards.law.test.js` and `phase3LaneAPerfStrictHardware.test.js` in the same PR.
2. **Parallelize `Test` (`229s`) and `Build` (`196s`) Inside `verify` (`-3.5m` Wall-Clock Savings):**
   - In `verify`, `npm test` (`229s`) and `npm run typecheck` (`99s`) currently run serially before `npm run build` (`196s`). Splitting `unit-tests` into its own parallel Stage 1 job (`needs` of `build`) allows `verify` to start `npm run build` `328s` earlier, starting all `browser` and `device` shards ~5 minutes sooner and bringing total PR CI wall-clock from **~28.8m down to ~16.5m**.
