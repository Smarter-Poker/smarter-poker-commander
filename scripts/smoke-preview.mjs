#!/usr/bin/env node
/**
 * RELEASE SMOKE FOR A PREVIEW DEPLOYMENT (2026-12-11)
 *
 * Opens the 20 Reports & Systems pages of a Vercel preview in a real browser
 * and fails on:
 *   - a console error or an uncaught page error,
 *   - any 5xx answer from the preview while a page loads,
 *   - an empty main region (no page content after the header), or the
 *     "Something Went Wrong" error boundary,
 *   - any API route the page called answering 5xx to a plain request with
 *     no credentials (a route that cannot even start answers 500; a healthy
 *     one refuses with 401/403).
 *
 * No production credential, password or PIN is used or needed. The browser
 * carries the same LOCAL FIXTURE session the e2e specs use
 * (tests/e2e/reports-systems-lane-*.spec.ts): an owner staff record in
 * localStorage with an invalid signature, and a commander_admin_session
 * cookie signed here with SMOKE_SESSION_SECRET. Every /api/* call the pages
 * make is answered inside the browser with fixture data, so nothing reads or
 * writes a real room; Supabase calls are answered with empty lists and other
 * hosts get an empty reply. The fixture session is never accepted by the
 * preview's server: the unauthenticated API probe proves the routes start.
 *
 *   SMOKE_SESSION_SECRET=<any local value> node scripts/smoke-preview.mjs https://<preview>.vercel.app
 *
 * Optional:
 *   VERCEL_AUTOMATION_BYPASS_SECRET  Protection Bypass for Automation token of
 *                                    the Vercel project, when previews are behind
 *                                    Vercel Authentication (sent as the
 *                                    x-vercel-protection-bypass header).
 *   SMOKE_ROUTES=/commander/settings,/commander/exports   a subset of pages
 *   SMOKE_JSON=1                     print the result as JSON
 *   SMOKE_API_PROBE=0|1              skip or force the no-credential API probe
 *                                    (default: on for a preview, off for a local
 *                                    build, which has no database behind it)
 *
 * Production hosts (commander.smarter.poker, smarter.poker) are refused: this
 * checks a preview before it is promoted. Runbook: docs/runbooks/preview-smoke.md
 */
import { createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** The 20 Reports & Systems pages (docs/changelog/2026-12-11-reports-and-systems.md). */
export const SMOKE_ROUTES = Object.freeze([
  '/commander/reports',
  '/commander/reports/daily-summary',
  '/commander/reports/revenue',
  '/commander/reports/tournament-results',
  '/commander/reports/player-activity',
  '/commander/reports/staff-activity',
  '/commander/reports/table-utilization',
  '/commander/reports/tax-compliance',
  '/commander/reports/waitlist-metrics',
  '/commander/activity',
  '/commander/analytics',
  '/commander/churn-prediction',
  '/commander/responsible-gaming',
  '/commander/settings',
  '/commander/system-info',
  '/commander/close-day',
  '/commander/exports',
  '/commander/downloads',
  '/commander/reputation',
  '/commander/marketplace',
]);

const PRODUCTION_HOSTS = new Set(['commander.smarter.poker', 'smarter.poker', 'www.smarter.poker']);
const FIXTURE_VENUE = 990001;

/** The preview's origin, or an error message. https only, except a local build on loopback. */
export function previewOrigin(raw) {
  let url;
  try { url = new URL(String(raw || '')); } catch { return { error: 'Give The Preview URL, For Example https://smarter-poker-commander-abc123.vercel.app' }; }
  const host = url.hostname.toLowerCase();
  if (PRODUCTION_HOSTS.has(host)) return { error: `Refused: ${host} Is Production. This Smoke Runs Against A Preview.` };
  const loopback = host === '127.0.0.1' || host === 'localhost';
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return { error: 'Refused: Use An https Preview URL (Or A Local Build On 127.0.0.1).' };
  return { origin: url.origin };
}

export function isLoopback(origin) {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(String(origin || ''));
}

/** The fixture admin cookie value: base64url({ userId, exp }).HMAC-SHA256, as the e2e specs sign it. */
export function signFixtureSession(secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret) throw new Error('SMOKE_SESSION_SECRET Is Required');
  const payload = Buffer.from(JSON.stringify({ userId: 'preview-smoke-fixture', exp: nowSeconds + 600 })).toString('base64url');
  const signature = createHmac('sha256', String(secret)).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

/** Fixture answer for an /api/* call made by a page. Shapes match what the pages read. */
export function fixtureAnswer(apiPath, method) {
  if (method !== 'GET') return { success: true, data: {} };
  if (apiPath === '/staff/verify-pin') return { success: true, data: { valid: true, staff: { id: 'fixture', role: 'owner' } } };
  if (apiPath === '/settings') return { success: true, data: { venue_id: FIXTURE_VENUE, room_open: true, venue_profile: { id: FIXTURE_VENUE, name: 'Preview Smoke Room', timezone: 'America/Chicago' } } };
  if (apiPath === '/reputation') return { success: true, data: { scores: [], truncated: false } };
  if (apiPath === '/exports') return { success: true, data: { exports: [] }, exports: [] };
  if (apiPath === '/desktop-release') return { available: false, stale: false, release: null };
  if (apiPath === '/health') return { status: 'ok' };
  if (/^\/(tables|waitlist|game-types|time-billing\/sessions)$/.test(apiPath)) return { success: true, data: [] };
  return { success: true, data: {} };
}

/** True for console noise the browser prints about the smoke's own blocked hosts. */
export function isOwnNoise(text) {
  return /ERR_BLOCKED_BY_CLIENT|WebSocket connection to .* failed|Download the React DevTools/i.test(String(text || ''));
}

async function smokeRoute(browser, origin, route, secret, bypass) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 900 },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' } : {},
  });
  const result = { route, ok: true, problems: [], apiPaths: [] };
  const fail = (msg) => { result.ok = false; result.problems.push(msg); };
  try {
    await context.addCookies([{ name: 'commander_admin_session', value: signFixtureSession(secret), url: origin, httpOnly: true }]);
    await context.routeWebSocket('**/*', (socket) => socket.close());
    await context.addInitScript((venue) => {
      const now = Date.now();
      localStorage.setItem('commander_staff', JSON.stringify({
        id: 'fixture', role: 'owner', venue_id: venue, venue_name: 'Preview Smoke Room', display_name: 'Preview Smoke',
        auth_type: 'pin', pin_verified: true, sig: 'invalid-local-fixture', session_ts: now,
        expires_at: new Date(now + 864e5).toISOString(),
      }));
      localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venue, tier: 'enterprise', status: 'active', created_at: new Date(now).toISOString() }));
      localStorage.setItem('commander_venue', JSON.stringify({ id: venue, name: 'Preview Smoke Room', timezone: 'America/Chicago' }));
      localStorage.setItem('commander_venue_timezone', JSON.stringify({ venue_id: venue, time_zone: 'America/Chicago' }));
    }, FIXTURE_VENUE);
    const apiPaths = new Set();
    await context.route('**/*', async (r) => {
      const req = r.request();
      const url = new URL(req.url());
      const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
      if (url.origin === origin && url.pathname.startsWith('/api/')) {
        const apiPath = url.pathname.replace(/^\/api(?:\/commander)?/, '');
        if (req.method() === 'GET') apiPaths.add(url.pathname);
        return r.fulfill({ headers, json: fixtureAnswer(apiPath, req.method()) });
      }
      if (url.pathname.startsWith('/rest/v1/')) return r.fulfill({ headers, json: [] });
      if (url.origin !== origin) return r.fulfill({ status: 204, headers, body: '' });
      return r.continue();
    });
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !isOwnNoise(m.text())) fail(`Console Error: ${m.text().slice(0, 300)}`); });
    page.on('pageerror', (e) => fail(`Page Error: ${String(e?.message || e).slice(0, 300)}`));
    page.on('response', (res) => {
      if (res.status() >= 500 && new URL(res.url()).origin === origin) fail(`HTTP ${res.status()}: ${res.url()}`);
    });
    const nav = await page.goto(origin + route, { waitUntil: 'load', timeout: 45000 });
    if (!nav) fail('No Response For The Page');
    else if (nav.status() >= 400) fail(`Page Answered HTTP ${nav.status()}`);
    // The client PIN gate some pages show: the fixture verify-pin answers it.
    const pin = page.getByPlaceholder('• • • •');
    if (await pin.isVisible({ timeout: 2500 }).catch(() => false)) {
      await pin.fill('0000');
      await page.getByRole('button', { name: 'Unlock', exact: true }).click().catch(() => {});
    }
    const content = await page.waitForFunction(() => {
      const skip = 'header, nav, footer, [role="banner"], [role="navigation"], script, style, noscript, .cmd-sd-header';
      if (/Something Went Wrong/i.test(document.body.innerText)) return { boundary: true };
      const mains = [...document.querySelectorAll('main')];
      const roots = mains.length ? mains : [...document.body.children];
      let text = '';
      for (const root of roots) {
        if (root.matches(skip)) continue;
        const clone = root.cloneNode(true);
        clone.querySelectorAll(skip).forEach((n) => n.remove());
        text += ' ' + clone.textContent;
      }
      const len = text.replace(/\s+/g, ' ').trim().length;
      return len >= 20 ? { len, main: mains.length > 0 } : false;
    }, null, { timeout: 20000, polling: 250 }).then((h) => h.jsonValue()).catch(() => null);
    if (!content) fail('Main Region Is Empty');
    else if (content.boundary) fail('The Error Boundary Is Showing (Something Went Wrong)');
    await page.waitForTimeout(1200);
    result.apiPaths = [...apiPaths].sort();
  } catch (err) {
    fail(`Smoke Could Not Run: ${String(err?.message || err).slice(0, 300)}`);
  } finally {
    await context.close().catch(() => {});
  }
  return result;
}

/** Plain requests, no credentials: a route that starts refuses (401/403/400/405); one that cannot start answers 5xx. */
async function probeRoutes(origin, paths, bypass) {
  const problems = [];
  for (const p of paths) {
    try {
      const res = await fetch(origin + p + (p.includes('?') ? '&' : '?') + `venue_id=${FIXTURE_VENUE}`, {
        headers: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
        redirect: 'manual',
      });
      if (res.status >= 500) problems.push(`API ${p} Answered HTTP ${res.status} To A Request With No Credentials`);
    } catch (err) {
      problems.push(`API ${p} Could Not Be Reached: ${String(err?.message || err).slice(0, 200)}`);
    }
  }
  return problems;
}

export async function runSmoke({ url, secret, bypass, routes = SMOKE_ROUTES, chromium, probeApi }) {
  const target = previewOrigin(url);
  if (target.error) throw new Error(target.error);
  if (!secret) throw new Error('SMOKE_SESSION_SECRET Is Required (Any Local Value; It Signs Only The Fixture Session).');
  const browser = await chromium.launch();
  const results = [];
  try {
    for (const route of routes) results.push(await smokeRoute(browser, target.origin, route, secret, bypass));
  } finally {
    await browser.close();
  }
  const apiPaths = [...new Set(results.flatMap((r) => r.apiPaths))].sort();
  // A local build has no database behind it, so its public routes answer 500
  // by design there; the route probe is for a deployment with its own server env.
  const apiProbe = probeApi ?? !isLoopback(target.origin);
  const apiProblems = apiProbe ? await probeRoutes(target.origin, apiPaths, bypass) : [];
  return { origin: target.origin, results, apiPaths, apiProbe, apiProblems, ok: results.every((r) => r.ok) && apiProblems.length === 0 };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const url = process.argv[2];
  const routes = process.env.SMOKE_ROUTES ? process.env.SMOKE_ROUTES.split(',').map((s) => s.trim()).filter(Boolean) : SMOKE_ROUTES;
  try {
    const { chromium } = await import('@playwright/test');
    const probeApi = process.env.SMOKE_API_PROBE === '1' ? true : process.env.SMOKE_API_PROBE === '0' ? false : undefined;
    const out = await runSmoke({ url, secret: process.env.SMOKE_SESSION_SECRET, bypass: process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '', routes, chromium, probeApi });
    if (process.env.SMOKE_JSON === '1') console.log(JSON.stringify(out, null, 2));
    else {
      for (const r of out.results) {
        console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.route}`);
        for (const p of r.problems) console.log(`      ${p}`);
      }
      if (out.apiProbe) console.log(`${out.apiProblems.length ? 'FAIL' : 'PASS'}  ${out.apiPaths.length} API Routes Answer Without 5xx`);
      else console.log(`SKIP  API Route Probe (A Local Build Has No Database; Set SMOKE_API_PROBE=1 To Run It)`);
      for (const p of out.apiProblems) console.log(`      ${p}`);
      console.log(out.ok ? '\nPreview Smoke Passed' : '\nPreview Smoke Failed');
    }
    process.exit(out.ok ? 0 : 1);
  } catch (err) {
    console.error(`[smoke-preview] ${err?.message || err}`);
    process.exit(2);
  }
}
