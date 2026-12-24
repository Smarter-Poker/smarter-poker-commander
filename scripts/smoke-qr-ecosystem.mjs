#!/usr/bin/env node
/**
 * 1-Command Post-Deploy QR Ecosystem Smoke Script
 * Usage:
 *   npm run smoke:qr
 *   node scripts/smoke-qr-ecosystem.mjs --origin https://commander.smarter.poker
 *
 * Verifies:
 *  1. Cryptographic round-trip of all 5 signed QR formats (v1, SAT1, BOUNTY1, CUST1, SEATREADY1) + Wave 7/8 laws
 *  2. Live /api/health readiness on target origin (when --origin is supplied)
 *  3. Fail-closed 401/400 auth & tamper guards on QR APIs
 *  4. HTTP 200 on core QR / Kiosk / Calibration / Reports routes
 */
import process from 'node:process';
import { execFileSync } from 'node:child_process';

function assert(cond, msg) {
  if (!cond) {
    console.error(`[smoke:qr] FAIL: ${msg}`);
    process.exit(1);
  }
}

function runCryptoLawSmoke() {
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['vitest', 'run', 'tests/unit/qrWave7Hardening.law.test.js', 'tests/unit/qrWave8Hardening.law.test.js'],
    { stdio: 'inherit' },
  );
  console.log('[smoke:qr] OK: All 5 signed QR token formats (v1, SAT1, BOUNTY1, CUST1, SEATREADY1) & Wave 7/8 laws passed.');
}

async function runLiveOriginSmoke(origin) {
  const base = origin.replace(/\/+$/, '');
  const apiPrefix = base.includes('commander.smarter.poker') ? `${base}/api` : `${base}/api/commander`;

  const healthRes = await fetch(`${apiPrefix}/health`);
  assert(healthRes.status === 200, `${apiPrefix}/health returned ${healthRes.status}`);
  const health = await healthRes.json();
  assert(health.status === 'ok', `health status was ${health.status}`);
  console.log(`[smoke:qr] OK: ${base} live health version=${health.version}`);

  const failClosedChecks = [
    { url: `${apiPrefix}/reports/scan-reconciliation`, method: 'GET', expect: 401 },
    { url: `${apiPrefix}/reports/scanner-health`, method: 'GET', expect: 401 },
    { url: `${apiPrefix}/custody/sign-ticket`, method: 'POST', expect: 401 },
    { url: `${apiPrefix}/public/verify-receipt?t=v1.bad.sig`, method: 'GET', expect: 400 },
  ];
  for (const chk of failClosedChecks) {
    const res = await fetch(chk.url, {
      method: chk.method,
      headers: chk.method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: chk.method === 'POST' ? '{}' : undefined,
    });
    assert(res.status === chk.expect, `${chk.method} ${chk.url} expected ${chk.expect}, got ${res.status}`);
  }
  console.log(`[smoke:qr] OK: All ${failClosedChecks.length} fail-closed QR API gates verified on ${base}.`);

  const routes = ['/commander/kiosk', '/commander/qr-code', '/commander/floor', '/commander/comps', '/commander/high-hands', '/commander/reports/staff-activity'];
  for (const r of routes) {
    const res = await fetch(`${base}${r}`);
    assert(res.status === 200, `GET ${base}${r} returned ${res.status}`);
  }
  console.log(`[smoke:qr] OK: All ${routes.length} core QR routes returned HTTP 200 on ${base}.`);
}

async function main() {
  const skipLocal = process.argv.includes('--live-only');
  if (!skipLocal) {
    runCryptoLawSmoke();
  }
  const originIdx = process.argv.indexOf('--origin');
  const origin = originIdx >= 0 ? process.argv[originIdx + 1] : '';
  if (origin) {
    await runLiveOriginSmoke(origin);
  }
  console.log('[smoke:qr] PASSED');
}

main().catch((err) => {
  console.error('[smoke:qr] ERROR:', err?.message || err);
  process.exit(1);
});
