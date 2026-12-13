#!/usr/bin/env node
/**
 * CONTINUOUS READ-ONLY CONTRACT PROBE (Phase 4 Item #25)
 *
 * Fast, credential-less, zero-write contract assertions against live
 * https://commander.smarter.poker (run inside `.github/workflows/login-bridge-probe.yml`):
 *   1. Public validation contracts:
 *      - GET /api/public/stream-table (no params) -> 400 + Cache-Control: no-store
 *      - GET /api/public/verify-receipt (no params, optional until deployed) -> 400 + Cache-Control: no-store
 *   2. Public / player page shells -> 200:
 *      - GET /commander/my-promos
 *      - GET /commander/displays/tables?overlay=1
 *      - GET /commander/displays/stream-overlay?bg=transparent
 *   3. Protected API unsigned auth gates -> 401 + Cache-Control: no-store:
 *      - GET /api/comps/expiry
 *      - GET /api/player/my-preferences
 *      - GET /api/notifications/deliverability
 *      - GET /api/promotions/milestones
 *
 * Usage:
 *   node scripts/probe-readonly-contracts.mjs
 *
 * Env overrides (optional):
 *   CONTRACT_PROBE_ORIGIN=https://commander.smarter.poker
 */
import { pathToFileURL } from 'node:url';

export const DEFAULT_ORIGIN = 'https://commander.smarter.poker';

export const READONLY_CONTRACT_CHECKS = Object.freeze([
  {
    name: 'public stream-table rejects missing params with 400 and no-store',
    path: '/api/public/stream-table',
    expectedStatus: 400,
    requireNoStore: true,
    optionalIf404: false,
  },
  {
    name: 'public verify-receipt rejects missing token with 400 and no-store',
    path: '/api/public/verify-receipt',
    expectedStatus: 400,
    requireNoStore: true,
    optionalIf404: true,
  },
  {
    name: 'player my-promos page renders 200',
    path: '/commander/my-promos',
    expectedStatus: 200,
    requireNoStore: false,
    optionalIf404: false,
  },
  {
    name: 'tables overlay page renders 200',
    path: '/commander/displays/tables?overlay=1',
    expectedStatus: 200,
    requireNoStore: false,
    optionalIf404: false,
  },
  {
    name: 'transparent stream overlay page renders 200',
    path: '/commander/displays/stream-overlay?bg=transparent',
    expectedStatus: 200,
    requireNoStore: false,
    optionalIf404: false,
  },
  {
    name: 'protected comps/expiry refuses unsigned GET with 401 and no-store',
    path: '/api/comps/expiry',
    expectedStatus: 401,
    requireNoStore: true,
    optionalIf404: false,
  },
  {
    name: 'protected player/my-preferences refuses unsigned GET with 401 and no-store',
    path: '/api/player/my-preferences',
    expectedStatus: 401,
    requireNoStore: true,
    optionalIf404: false,
  },
  {
    name: 'protected notifications/deliverability refuses unsigned GET with 401 and no-store',
    path: '/api/notifications/deliverability',
    expectedStatus: 401,
    requireNoStore: true,
    optionalIf404: false,
  },
  {
    name: 'protected promotions/milestones refuses unsigned GET with 401 and no-store',
    path: '/api/promotions/milestones',
    expectedStatus: 401,
    requireNoStore: true,
    optionalIf404: false,
  },
]);

export function hasNoStoreCacheControl(headerValue) {
  return /\bno-store\b/i.test(String(headerValue || ''));
}

export function evaluateReadOnlyContracts(observations = []) {
  const failures = [];
  let checked = 0;
  let skipped = 0;

  for (const obs of Array.isArray(observations) ? observations : []) {
    if (obs.optionalIf404 && obs.status === 404) {
      skipped += 1;
      continue;
    }
    checked += 1;
    if (obs.error) {
      failures.push(`${obs.path}: request error (${obs.error})`);
      continue;
    }
    if (obs.status !== obs.expectedStatus) {
      failures.push(`${obs.path}: expected HTTP ${obs.expectedStatus}, got ${obs.status}`);
    }
    if (obs.requireNoStore && !hasNoStoreCacheControl(obs.cacheControl)) {
      failures.push(`${obs.path}: expected Cache-Control to include no-store, got "${obs.cacheControl || '(missing)'}"`);
    }
  }

  return {
    ok: failures.length === 0,
    checked,
    skipped,
    failures,
  };
}

export async function runReadOnlyContractsProbe({
  origin = process.env.CONTRACT_PROBE_ORIGIN || DEFAULT_ORIGIN,
  checks = READONLY_CONTRACT_CHECKS,
  fetchImpl = fetch,
} = {}) {
  const base = String(origin || DEFAULT_ORIGIN).replace(/\/+$/, '');
  const observations = await Promise.all(
    checks.map(async (spec) => {
      try {
        const res = await fetchImpl(`${base}${spec.path}`, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        });
        const cacheControl = typeof res.headers?.get === 'function'
          ? (res.headers.get('cache-control') || '')
          : String(res.headers?.['cache-control'] || '');
        return {
          ...spec,
          status: res.status,
          cacheControl,
          error: null,
        };
      } catch (err) {
        return {
          ...spec,
          status: 0,
          cacheControl: '',
          error: err?.message || 'fetch failed',
        };
      }
    })
  );

  return {
    origin: base,
    observations,
    ...evaluateReadOnlyContracts(observations),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  runReadOnlyContractsProbe()
    .then((result) => {
      if (!result.ok) {
        console.error(`[readonly-contracts-probe] FAILED (${result.failures.length} issue(s), checked=${result.checked}, skipped=${result.skipped}):`);
        for (const f of result.failures) console.error(`  - ${f}`);
        process.exit(1);
      }
      console.log(
        `[readonly-contracts-probe] OK origin=${result.origin} checked=${result.checked} skipped=${result.skipped}`
      );
    })
    .catch((err) => {
      console.error(`[readonly-contracts-probe] ERROR: ${err?.message || err}`);
      process.exit(2);
    });
}
