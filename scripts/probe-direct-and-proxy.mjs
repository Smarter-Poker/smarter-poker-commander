#!/usr/bin/env node
/**
 * DIRECT + WORLD HUB PROXIED POST-DEPLOY SMOKE PROBE (2026-12-12, r4 Item #5)
 *
 * Verifies both origins serve the same deployed revision and consistent auth /
 * routing behavior without writing a single byte to production:
 *   1. Direct  https://commander.smarter.poker/api/health
 *      Proxied https://smarter.poker/api/commander/health
 *      -> both 200, status === "ok", auth.ready === true, identical version SHA.
 *   2. Guarded Reports & Systems APIs return 401/403 (never 404 or 5xx) on BOTH
 *      direct and World Hub proxied origins when called unsigned.
 *   3. Reports & Systems page shells return 200 (never 404 or 5xx) on BOTH
 *      direct and proxied origins.
 *
 * Usage:
 *   node scripts/probe-direct-and-proxy.mjs
 *
 * Env overrides (optional):
 *   DIRECT_ORIGIN=https://commander.smarter.poker
 *   PROXY_ORIGIN=https://smarter.poker
 */
import { pathToFileURL } from 'node:url';
import { steadyRead } from '../src/lib/probe/steadyRead.mjs';

export const DEFAULT_DIRECT_ORIGIN = 'https://commander.smarter.poker';
export const DEFAULT_PROXY_ORIGIN = 'https://smarter.poker';

export const GUARDED_API_PATHS = [
  '/api/usage',
  '/api/accounting/status',
  '/api/reports/title31',
  '/api/reports/ctr-filings',
  '/api/reports/regulatory-audit-pack',
  '/api/reports/staff-sla',
  '/api/tax/w2g',
];

export const PAGE_SHELL_PATHS = [
  '/commander/reports',
  '/commander/settings',
  '/commander/exports',
  '/commander/downloads',
  '/commander/reputation',
  '/commander/close-day',
];

export function toProxyApiPath(apiPath) {
  return String(apiPath).replace(/^\/api\b/, '/api/commander');
}

export function evaluateDirectAndProxyProbe({ directHealth, proxyHealth, apiChecks = [], pageChecks = [] }) {
  const failures = [];

  if (!directHealth || directHealth.status !== 200 || directHealth.body?.status !== 'ok' || directHealth.body?.auth?.ready !== true) {
    failures.push(`direct /api/health unhealthy: status=${directHealth?.status} body=${JSON.stringify(directHealth?.body || null)}`);
  }
  if (!proxyHealth || proxyHealth.status !== 200 || proxyHealth.body?.status !== 'ok' || proxyHealth.body?.auth?.ready !== true) {
    failures.push(`proxied /api/commander/health unhealthy: status=${proxyHealth?.status} body=${JSON.stringify(proxyHealth?.body || null)}`);
  }
  const dv = directHealth?.body?.version;
  const pv = proxyHealth?.body?.version;
  if (!dv || !pv) {
    failures.push(`missing version field: direct=${dv || 'missing'} proxy=${pv || 'missing'}`);
  } else if (dv !== pv) {
    failures.push(`version skew between direct (${dv}) and World Hub proxy (${pv})`);
  }

  for (const c of apiChecks) {
    if (c.status !== 401 && c.status !== 403) {
      failures.push(`${c.origin} ${c.path}: expected 401/403 unsigned guard, got ${c.status}`);
    }
  }

  for (const c of pageChecks) {
    if (c.status !== 200) {
      failures.push(`${c.origin} ${c.path}: expected 200 page shell, got ${c.status}`);
    }
  }

  return {
    ok: failures.length === 0,
    version: dv || pv || null,
    checkedApis: apiChecks.length,
    checkedPages: pageChecks.length,
    failures,
  };
}

async function fetchJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function fetchStatus(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  return res.status;
}

export async function runDirectAndProxyProbe({
  directOrigin = process.env.DIRECT_ORIGIN || DEFAULT_DIRECT_ORIGIN,
  proxyOrigin = process.env.PROXY_ORIGIN || DEFAULT_PROXY_ORIGIN,
  fetchImpl = fetch,
} = {}) {
  const directBase = directOrigin.replace(/\/+$/, '');
  const proxyBase = proxyOrigin.replace(/\/+$/, '');

  const [directHealth, proxyHealth] = await Promise.all([
    fetchJson(`${directBase}/api/health`, fetchImpl),
    fetchJson(`${proxyBase}/api/commander/health`, fetchImpl),
  ]);

  const apiChecks = [];
  for (const path of GUARDED_API_PATHS) {
    const proxyPath = toProxyApiPath(path);
    const [dStatus, pStatus] = await Promise.all([
      fetchStatus(`${directBase}${path}`, fetchImpl),
      fetchStatus(`${proxyBase}${proxyPath}`, fetchImpl),
    ]);
    apiChecks.push({ origin: 'direct', path, status: dStatus });
    apiChecks.push({ origin: 'proxy', path: proxyPath, status: pStatus });
  }

  const pageChecks = [];
  for (const path of PAGE_SHELL_PATHS) {
    const [dStatus, pStatus] = await Promise.all([
      fetchStatus(`${directBase}${path}`, fetchImpl),
      fetchStatus(`${proxyBase}${path}`, fetchImpl),
    ]);
    pageChecks.push({ origin: 'direct', path, status: dStatus });
    pageChecks.push({ origin: 'proxy', path, status: pStatus });
  }

  return evaluateDirectAndProxyProbe({ directHealth, proxyHealth, apiChecks, pageChecks });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  runDirectAndProxyProbe({ fetchImpl: steadyRead() })
    .then((result) => {
      if (!result.ok) {
        console.error(`[direct-and-proxy-probe] FAILED (${result.failures.length} issue(s), version=${result.version}):`);
        for (const f of result.failures) console.error(`  - ${f}`);
        process.exit(1);
      }
      console.log(
        `[direct-and-proxy-probe] OK version=${result.version} apis=${result.checkedApis} pages=${result.checkedPages}`
      );
    })
    .catch((err) => {
      console.error(`[direct-and-proxy-probe] ERROR: ${err.message}`);
      process.exit(2);
    });
}
