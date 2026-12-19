#!/usr/bin/env node
/**
 * NO STAFF PAGE WHITE-SCREENS ON A BAD API ANSWER (2026-11-28)
 *
 * Opens every route in src/components/commander/shared/pageHeaders.js against
 * a running build (`next start`), with every /api/** answer replaced by one
 * of these, in turn:
 *   empty-array   200 {"success":true,"data":[]}
 *   empty-object  200 {}
 *   null-data     200 {"success":true,"data":null}
 *   error-body    200 {"success":false,"error":"x"}
 *   http-500      500 {"error":"x"}
 *   http-401      401 {"error":"x"}
 * A page passes when the browser raised no uncaught page error and the page
 * drew its approved header (Cobalt on the dashboard, the page image elsewhere), or the PIN
 * gate, or (401 only) left for sign-in. Before this check nine staff pages
 * crashed to "Application error" on at least one of these, because they read
 * `x.y.z` straight off the response, and four Tournament Director screens
 * drew their error state without the layout (no header, no way back but one
 * button).
 *
 * Usage (CI runs it in the browser shard jobs the required `build` check
 *   waits on, after `next start`):
 *   COMMANDER_ORIGIN=http://127.0.0.1:3199 node scripts/check-api-resilience.mjs
 * Options: RESILIENCE_ROUTES=<regex>, RESILIENCE_MODES=empty-object,http-500,
 *   RESILIENCE_SHARD=<i>/<N> (this shard's share of the routes; see SHARDS),
 *   CHROME_PATH=/usr/bin/google-chrome (default: the system Chrome when present,
 *   else Playwright's own Chromium).
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ORIGIN = process.env.COMMANDER_ORIGIN || 'http://127.0.0.1:3199';
const ONLY = process.env.RESILIENCE_ROUTES ? new RegExp(process.env.RESILIENCE_ROUTES) : null;

export const MODES = {
  'empty-array': { status: 200, body: { success: true, data: [] } },
  'empty-object': { status: 200, body: {} },
  'null-data': { status: 200, body: { success: true, data: null } },
  'error-body': { status: 200, body: { success: false, error: 'x' } },
  'http-500': { status: 500, body: { error: 'x' } },
  'http-401': { status: 401, body: { error: 'x' } },
  // Same answers as empty-array, opened at 390px wide (see PHONE WIDTH below).
  'phone-width': { status: 200, body: { success: true, data: [] }, viewport: { width: 390, height: 844 } },
};
const modes = (process.env.RESILIENCE_MODES || Object.keys(MODES).join(',')).split(',');

const registry = readFileSync(`${ROOT}/src/components/commander/shared/pageHeaders.js`, 'utf8');
const staffRoutes = [...registry.matchAll(/^ {2}'(\/commander\/[^']+)': \{/gm)].map((m) => m[1]);
const parsedRoutes = [...staffRoutes, '/commander/choose-club'].filter(r => !ONLY || ONLY.test(r));
if (parsedRoutes.length < 80 && !ONLY) throw new Error(`registry parsed ${parsedRoutes.length} routes`);
// Optional fail-fast ordering: test changed/priority routes first so PR CI fails
// in <60s instead of waiting for all 85+ pages when a modified page crashes.
const PRIORITY_RE = process.env.RESILIENCE_PRIORITY_ROUTES ? new RegExp(process.env.RESILIENCE_PRIORITY_ROUTES) : null;
// SHARDS (2026-12-11). CI opens the routes in parallel jobs: RESILIENCE_SHARD=2/4
// takes every 4th route starting at the 2nd, in registry order, so the shards
// together cover every route exactly once and a route added to the registry
// lands in a shard by itself. Every answer mode runs in every shard.
export function shardRoutes(list, spec) {
  if (!spec) return list;
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  if (!m || Number(m[2]) < 1 || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) throw new Error(`RESILIENCE_SHARD must be i/N with 1 <= i <= N, got ${spec}`);
  const index = Number(m[1]) - 1;
  const total = Number(m[2]);
  return list.filter((_, k) => k % total === index);
}
const SHARD = process.env.RESILIENCE_SHARD || '';
const shardedRoutes = shardRoutes(parsedRoutes, SHARD);
const routes = PRIORITY_RE
  ? [...shardedRoutes.filter((r) => PRIORITY_RE.test(r)), ...shardedRoutes.filter((r) => !PRIORITY_RE.test(r))]
  : shardedRoutes;
const FAIL_FAST = process.env.RESILIENCE_FAIL_FAST === '1';

const concrete = (route) => route.replace('[tournamentId]', 't1').replace('[id]', 'probe-id');

function launchOptions() {
  const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].filter(Boolean);
  const executablePath = candidates.find((p) => existsSync(p));
  return { args: ['--no-sandbox'], ...(executablePath ? { executablePath } : {}) };
}

// PHONE WIDTH (2026-12-06). The Waitlist Desk title ran 310px off the side of a
// phone and nothing noticed, because every check opened pages at desktop
// width. One extra pass opens every route at 390px and fails a page that
// scrolls sideways. Pages that already did when the check was added are listed
// in scripts/ci/phone-overflow-baseline.json; that list may only shrink.
const PHONE_BASELINE_PATH = `${ROOT}/scripts/ci/phone-overflow-baseline.json`;
const phoneBaseline = existsSync(PHONE_BASELINE_PATH) ? JSON.parse(readFileSync(PHONE_BASELINE_PATH, 'utf8')).routes || [] : [];
const PHONE_TOLERANCE_PX = Number(process.env.PHONE_TOLERANCE_PX ?? 4);

async function visit(ctx, route, mode) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.split('\n')[0].slice(0, 160)));
  // React reports a render crash through console.error, not as a page error.
  page.on('console', (m) => {
    if (m.type() === 'error' && /TypeError|ReferenceError|is not a function|Cannot read|undefined is not|Minified React error/.test(m.text())) errors.push(m.text().split('\n')[0].slice(0, 160));
  });
  try {
    if (mode === 'empty-array') {
      await page.goto(ORIGIN + '/commander/dashboard?card=tournaments', { waitUntil: 'domcontentloaded' });
      await page.getByRole('dialog', { name: 'Tournaments & Events' }).waitFor({ state: 'visible' });
    }
    await page.goto(ORIGIN + concrete(route), { waitUntil: 'load', timeout: 45000 });
  } catch (e) {
    errors.push(`navigation: ${e.message.split('\n')[0]}`);
  }
  // A page settles when it draws its header, the PIN gate, or sign-in.
  const headerSelector = route === '/commander/dashboard'
    ? '[data-cobalt-page-header]'
    : route === '/commander/choose-club' ? '[data-club-picker]'
      : route === '/commander/cashier' ? '[data-cashier-station]'
        : '[data-page-image-header]';
  const settled = page.locator(`${headerSelector}, [data-pin-gate], input[type="password"]`);
  await settled.first().waitFor({ state: 'attached', timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1500); // late fetches that throw after first paint
  const url = page.url();
  const header = await page.locator(headerSelector).count();
  const pinGate = /\/commander\/admin\/pin-entry/.test(url) || (await page.getByText(/Enter An Authorized PIN/i).count()) > 0;
  const signIn = mode === 'http-401' && /\/commander\/login/.test(url);
  const crashed = (await page.getByText(/Application error: a client-side exception/i).count()) > 0;
  const text = header ? '' : (await page.evaluate(() => document.body.innerText).catch(() => '')).replace(/\s+/g, ' ').slice(0, 140);
  let overflow = 0;
  if (mode === 'phone-width') {
    overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth).catch(() => 0);
    if (overflow > PHONE_TOLERANCE_PX && !phoneBaseline.includes(route)) errors.push(`scrolls sideways by ${overflow}px at phone width`);
  }
  if (mode === 'empty-array') {
    try {
      // The approved landing has the World Hub link and no redundant Back
      // button. Browser history still has to restore the originating menu.
      if (route === '/commander/dashboard') {
        await page.goBack({ timeout: 5000, waitUntil: 'domcontentloaded' });
      } else {
        const back = page.getByRole('button', { name: 'Go Back', exact: true }).filter({ visible: true }).first();
        await back.click({ timeout: 5000 });
      }
      await page.waitForURL(ORIGIN + '/commander/dashboard?card=tournaments', { timeout: 5000 });
      await page.getByRole('dialog', { name: 'Tournaments & Events' }).waitFor({ state: 'visible', timeout: 5000 });
    } catch (err) {
      errors.push('Back did not restore the originating tool menu: ' + err.message.slice(0, 2400));
    }
  }
  await page.close();
  const ok = errors.length === 0 && !crashed && (header > 0 || pinGate || signIn);
  return { route, mode, ok, header, pinGate, signIn, crashed, url: url.replace(ORIGIN, ''), errors, text, overflow };
}

async function main() {
  const browser = await chromium.launch(launchOptions());
  const failures = [];
  const phoneOverflowing = [];
  let runs = 0;
  for (const mode of modes) {
    const answer = MODES[mode];
    if (!answer) throw new Error(`unknown mode ${mode}`);
    const queue = [...routes];
    const worker = async () => {
      // Staff and club state is shared across tabs. Parallel fixture workers need independent sessions.
      const ctx = await browser.newContext({ viewport: answer.viewport || { width: 1280, height: 900 } });
      await ctx.addInitScript(() => {
        localStorage.setItem('commander_staff', JSON.stringify({ id: 'probe', user_id: 'probe', venue_id: 1, role: 'owner', expires_at: new Date(Date.now() + 5e8).toISOString(), venue_name: 'Probe Club' }));
        // A newly activated club keeps the unrelated marketing reminder out of the Back test.
        localStorage.setItem('commander_subscription', JSON.stringify({ tier: 'enterprise', status: 'active', created_at: new Date().toISOString() }));
        localStorage.setItem('commander_venue_id', '1');
        localStorage.setItem('commander_security_gate', 'off');
        const user = { id: 'probe', email: 'probe@example.com', aud: 'authenticated', role: 'authenticated', user_metadata: {} };
        localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: 'probe.probe.probe', refresh_token: 'probe', token_type: 'bearer', expires_in: 432000, expires_at: Math.floor(Date.now() / 1000) + 432000, user }));
      });
      const user = { id: 'probe', email: 'probe@example.com', aud: 'authenticated', role: 'authenticated', user_metadata: {} };
      await ctx.route('**/auth/v1/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) }));
      await ctx.route('**/rest/v1/**', (r) => r.fulfill({ status: answer.status === 200 ? 200 : answer.status, contentType: 'application/json', body: answer.status === 200 ? '[]' : JSON.stringify({ message: 'x' }) }));
      await ctx.route('**/realtime/v1/**', (r) => r.abort());
      await ctx.route(`${ORIGIN}/api/**`, (r) => r.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) }));
      try {
        while (queue.length) {
          if (FAIL_FAST && failures.length > 0) break;
          const route = queue.shift();
          const res = await visit(ctx, route, mode);
          runs += 1;
          if (!res.ok) failures.push(res);
          if (res.overflow > PHONE_TOLERANCE_PX) phoneOverflowing.push(route);
        }
      } finally {
        await ctx.close();
      }
    };
    await Promise.all(Array.from({ length: Number(process.env.RESILIENCE_CONCURRENCY || 3) }, worker));
    if (FAIL_FAST && failures.length > 0) break;
  }
  await browser.close();
  for (const f of failures.filter((x) => !x.baseline)) {
    console.log(`FAIL ${f.mode.padEnd(12)} ${f.route} -> ${f.url} header=${f.header} crashed=${f.crashed} ${f.errors.join(' | ')}${f.text ? ` text: ${f.text}` : ''}`);
  }
  if (modes.includes('phone-width')) {
    const fixed = phoneBaseline.filter((r) => routes.includes(r) && !phoneOverflowing.includes(r));
    if (process.env.PHONE_BASELINE_WRITE === '1') {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(PHONE_BASELINE_PATH, JSON.stringify({ note: 'Routes that scrolled sideways at 390px when the check was added. May only shrink.', routes: [...new Set(phoneOverflowing)].sort() }, null, 2) + '\n');
    } else if (fixed.length && !ONLY) {
      console.log(`FAIL phone-width  baseline lists ${fixed.length} route(s) that no longer overflow; remove them: ${fixed.join(', ')}`);
      failures.push({ baseline: true });
    }
  }
  console.log(`[api-resilience] ${runs} page loads, ${failures.length} failed (${routes.length} routes x ${modes.length} answers${SHARD ? `, shard ${SHARD} of ${parsedRoutes.length} routes` : ''})`);
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
