# 2026-12-12 - r4 Phase 1A: single shared Next.js CI build artifact and direct + World Hub proxied / sandbox probes

## 1. Single shared Next.js build across all CI browser & device shards
- **Root cause:** Every PR ran 11 independent `npm run build` executions (`verify`, 6 `browser` shards, 4 `device` shards), burning ~20 redundant runner-minutes per PR and congesting the GitHub Actions queue — and even wasting 10 shards when `verify` failed.
- **Fix:** `verify` now uploads the compiled `.next/` output (excluding `.next/cache/`) plus prebuild assets (`public/zxing/`, `public/tesseract/`) using pinned `actions/upload-artifact` (`v4.6.2`). Both `browser (1-6/6)` and `device (1-4/4)` declare `needs: [verify]` and download that exact verified bundle using pinned `actions/download-artifact` (`v4.3.0`) instead of rebuilding. The required `build` check keeps `needs: [verify, postgres, browser, device]`.
- **Guard:** `tests/unit/ciShards.law.test.js` enforces exactly one `npm run build` across `.github/workflows/ci.yml` and artifact reuse in both `browser` and `device`.

## 2. Direct + World Hub proxied smoke check & read-only unlocked Reports & Systems sandbox probe
- **Root cause:** Automated production probes previously checked `commander.smarter.poker` without comparing direct vs proxied `smarter.poker/commander/*` & `/api/commander/*` parity, and did not sweep unlocked Reports & Systems pages inside the read-only sandbox venue.
- **Fix:** Added `scripts/probe-direct-and-proxy.mjs` wired into `.github/workflows/login-bridge-probe.yml`, and `tests/e2e/reports-systems-sandbox-probe.spec.ts` wired into `.github/workflows/floor-sandbox-probe.yml` (and registered in `scripts/ci/browser-specs-excluded.txt`).
- **Guard:** `tests/unit/directAndProxyProbe.test.js` and `tests/unit/browserSpecList.law.test.js`.
