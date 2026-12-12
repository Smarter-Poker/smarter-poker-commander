/**
 * Room TV 24-hour soak (2026-12-11). Each TV screen runs on the Playwright
 * clock with the API mocked. Every simulated 15 minutes the clock jumps 14
 * minutes and then runs one full minute of timers, so polling, rotations and
 * clocks all fire; 96 such steps are 24 hours. Throughout:
 * - live timers (setTimeout/setInterval handles not yet fired or cleared) must
 *   not grow without bound,
 * - DOM node count must stay within a small factor of the settled start,
 * - the JS heap (Chromium, read over CDP after a forced GC; the clock replaces
 *   performance, so performance.memory is not available) must not grow past
 *   a set ratio.
 * The API request rate must stay at polling level (a screen that re-reads
 * every second fails), and the screen must not reload during the run. Run it against a production
 * build (as CI does): a dev server's client reloads pages on its own.
 * TV_SOAK_HOURS shortens or lengthens the run (default 24).
 */
import { test, expect, type Page, type CDPSession } from '@playwright/test';
import { TV_SCREENS, installTvRoom, screenUrl } from './tvFixtures';

const HOURS = Number(process.env.TV_SOAK_HOURS || 24);
const STEP_MS = 15 * 60_000;
const RUN_MS = 60_000;
const TIMER_SLACK = 12;
const DOM_RATIO = 1.5;
const HEAP_RATIO = 1.6;
const MAX_REQUESTS_PER_MINUTE = 60;

test.use({
  serviceWorkers: 'block', video: 'off', trace: 'off', viewport: { width: 1920, height: 1080 },
  launchOptions: { args: ['--disable-dev-shm-usage'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) },
});
test.describe.configure({ timeout: 240_000 });

// Counts outstanding timer handles. Registered on the context after
// page.clock.install, so it runs after the clock has replaced the timer
// functions and wraps the clock's versions.
const COUNT_TIMERS = () => {
  const live = new Map<unknown, 'timeout' | 'interval'>();
  const w = window as unknown as Record<string, (...a: unknown[]) => unknown>;
  const setT = w.setTimeout, setI = w.setInterval, clearT = w.clearTimeout, clearI = w.clearInterval;
  w.setTimeout = (fn: unknown, ...rest: unknown[]) => {
    let id: unknown;
    const run = typeof fn === 'function' ? (...a: unknown[]) => { live.delete(id); return (fn as (...x: unknown[]) => unknown)(...a); } : fn;
    id = setT(run, ...rest);
    live.set(id, 'timeout');
    return id;
  };
  w.setInterval = (...a: unknown[]) => { const id = setI(...a); live.set(id, 'interval'); return id; };
  w.clearTimeout = (id: unknown) => { live.delete(id); return clearT(id); };
  w.clearInterval = (id: unknown) => { live.delete(id); return clearI(id); };
  (window as unknown as Record<string, unknown>).__tvTimers = () => ({ live: live.size, intervals: [...live.values()].filter(kind => kind === 'interval').length });
};

async function sample(page: Page, cdp: CDPSession) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  const dom = await page.evaluate(() => ({
    ...(window as unknown as { __tvTimers: () => { live: number; intervals: number } }).__tvTimers(),
    nodes: document.getElementsByTagName('*').length,
  }));
  return { ...dom, heap: usedSize };
}

async function advance(page: Page, ms: number) {
  await page.clock.fastForward(ms - RUN_MS);
  await page.clock.runFor(RUN_MS);
  await page.waitForTimeout(120); // let mocked responses land
}

for (const [name, path] of TV_SCREENS) {
  test(`${name} TV stays bounded over ${HOURS} simulated hours`, async ({ page, context, baseURL }) => {
    const room = await installTvRoom(context, baseURL);
    await page.clock.install();
    await context.addInitScript(COUNT_TIMERS);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const loads: string[] = [];
    page.on('load', () => loads.push(page.url()));
    await page.goto(screenUrl(path), { timeout: 120_000 });
    // Wait for the screen itself (in dev the first visit compiles the page).
    await page.waitForFunction(() => document.body.innerText.length > 150, null, { timeout: 120_000, polling: 500 });
    // Settle: a few polling cycles so lazy chunks, fonts and caches are warm.
    // Record DOM counts across the warm-up cycle so multi-board rotating TVs
    // (e.g. leaderboard rotating between standard and payout-ladder boards)
    // baseline against their full slide set rather than one arbitrary slide.
    const cdp = await context.newCDPSession(page);
    let baselineNodes = 0;
    for (let i = 0; i < 4; i++) {
      await advance(page, 2 * RUN_MS);
      const warmupNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
      if (warmupNodes > baselineNodes) baselineNodes = warmupNodes;
    }
    const start = await sample(page, cdp);
    if (start.nodes > baselineNodes) baselineNodes = start.nodes;
    expect(start.live, 'timer instrumentation is active').toBeGreaterThan(0);
    const samples = [start];
    const requestsBefore = room.requests;
    const steps = Math.round((HOURS * 3_600_000) / STEP_MS);
    const began = Date.now();
    for (let i = 1; i <= steps; i++) {
      await advance(page, STEP_MS);
      if (i % 8 === 0 || i === steps) samples.push(await sample(page, cdp));
    }
    const end = samples[samples.length - 1];
    const perStep = (room.requests - requestsBefore) / steps;
    const worst = {
      live: Math.max(...samples.map(s => s.live)),
      nodes: Math.max(...samples.map(s => s.nodes)),
      heap: Math.max(...samples.map(s => s.heap)),
    };
    console.log(`[tv-soak] ${name}: ${steps} steps in ${Math.round((Date.now() - began) / 1000)}s`, JSON.stringify({ start, baselineNodes, end, worst, requestsPerStep: Math.round(perStep) }));
    expect(errors, 'page errors').toEqual([]);
    expect(loads, 'the screen never reloaded').toHaveLength(1);
    // Each step runs one minute of timers; screens poll every 15 to 60 seconds.
    expect(perStep, 'API requests per simulated minute').toBeLessThanOrEqual(MAX_REQUESTS_PER_MINUTE);
    expect(worst.live, 'live timers').toBeLessThanOrEqual(start.live + TIMER_SLACK);
    expect(end.intervals, 'live intervals').toBeLessThanOrEqual(start.intervals + 2);
    expect(worst.nodes, 'DOM nodes').toBeLessThanOrEqual(Math.ceil(baselineNodes * DOM_RATIO));
    if (start.heap > 0) expect(end.heap, 'JS heap').toBeLessThanOrEqual(start.heap * HEAP_RATIO);
  });
}
