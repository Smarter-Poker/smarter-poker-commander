/**
 * TABLET SCROLL SMOOTHNESS ON THE HEAVIEST STAFF PAGES
 * (Lane H, 2026-12-11; docs/changelog/2026-12-11-lane-h-device-a11y-weight.md)
 *
 * A floor iPad is several times slower than a CI runner. This spec opens the
 * five heaviest staff pages (Dashboard, Tables, Floor Map, Waitlist Desk,
 * Members) at 768x1024 with a busy synthetic room (24 tables, 8 running games,
 * 60 waiting players, 80 members), slows the CPU 5x through the DevTools
 * protocol (Emulation.setCPUThrottlingRate), scrolls each page from top to
 * bottom twice, with one touch swipe and with one mouse-wheel gesture
 * (Input.synthesizeScrollGesture, 1500 px/s), and records every animation
 * frame:
 *   - long frames: a frame interval over 50 ms (three or more 60 Hz frames
 *     missed, the stutter a person sees);
 *   - dropped frames: the 16.7 ms frames that should have been drawn and
 *     were not, summed over the scroll.
 * The numbers are written to the test output (tablet-scroll.json) and
 * printed, and a page fails when more than LONG_FRAME_LIMIT of its frames are
 * long for that input. The limit is set from the measurements in the changelog with room
 * for CI noise; it exists to catch a regression of the kind the satin layers
 * caused (paint-heavy shadows and blend modes repainted on every scroll),
 * not to grade the runner.
 *
 * Chromium only: CPU throttling is a Chromium DevTools feature.
 */
import { writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { fakeRoom, settle, VENUE_ID } from './staffDeviceFixtures';

test.use({ serviceWorkers: 'block', video: 'off', viewport: { width: 768, height: 1024 }, hasTouch: true });

const CPU_SLOWDOWN = 5;
// Share of frames over 50 ms allowed during the scroll, per input (see the
// changelog). A finger swipe scrolls on the compositor and measured 0 to 1.4%
// on every page. A wheel or trackpad scroll is where a paint-on-scroll
// regression shows: with the old fixed body background, Members measured
// 40-57% and Tables 22-38%; after the change 3-28% on a loaded shared machine.
const LONG_FRAME_LIMIT = { touch: 0.25, mouse: 0.35 } as const;
const INPUTS = ['touch', 'mouse'] as const;
const PAGES = ['/commander/dashboard', '/commander/tables', '/commander/floor', '/commander/waitlist/desk', '/commander/members'];

const now = Date.now();
const tables = Array.from({ length: 24 }, (_, i) => {
  const n = i + 1;
  const running = n <= 8;
  return {
    id: `t-${n}`, venue_id: VENUE_ID, table_number: n, table_name: `Table ${n}`, max_seats: 9,
    status: running ? 'occupied' : 'available', mode: 'cash', table_purpose: 'cash_game', seated_count: running ? 7 : 0,
    seats: running ? Array.from({ length: 7 }, (_, s) => ({ seat_number: s + 1, status: 'occupied', player_name: `Player ${n}-${s + 1}`, seated_at: new Date(now - (s + 1) * 6e5).toISOString() })) : [],
    commander_games: running ? [{ id: `g-${n}`, table_id: `t-${n}`, status: 'running', game_type: n % 2 ? 'NLH' : 'PLO', stakes: n % 2 ? '1/3' : '2/5', max_players: 9, current_players: 7 }] : [],
  };
});
const games = tables.flatMap((t) => t.commander_games);
const waitlist = Array.from({ length: 60 }, (_, i) => ({
  id: `w-${i + 1}`, venue_id: VENUE_ID, player_name: `Waiting Player ${i + 1}`, status: 'waiting', position: i + 1,
  game_type: i % 2 ? 'NLH' : 'PLO', stakes: i % 2 ? '1/3' : '2/5', created_at: new Date(now - i * 9e4).toISOString(), source: 'desk',
}));
const members = Array.from({ length: 80 }, (_, i) => ({
  id: `m-${i + 1}`, venue_id: VENUE_ID, first_name: `Member`, last_name: `${i + 1}`, member_number: `M${1000 + i}`,
  status: 'active', membership_tier: i % 3 ? 'standard' : 'gold', email: `member${i + 1}@example.invalid`, created_at: new Date(now - i * 864e5).toISOString(),
}));

function busyRoom(path: string): unknown {
  if (path === '/tables') return { tables };
  if (path.startsWith('/games/venue/')) return { games };
  if (path === '/waitlist') return waitlist;
  if (path === '/members') return { members, total: members.length };
  if (path === '/games/must-move-status') return { games: [] };
  return undefined;
}

test.describe('tablet scroll at 5x CPU slowdown', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'chromium', 'CPU throttling is a Chromium DevTools feature');
  });
  test.describe.configure({ retries: 0 });

  test('heaviest staff pages scroll without long frames', async ({ page, context, baseURL }, info) => {
    test.setTimeout(8 * 60_000);
    await fakeRoom(context, baseURL, busyRoom);
    const cdp = await context.newCDPSession(page);
    const results: Record<string, unknown>[] = [];
    for (const route of PAGES) for (const input of INPUTS) {
      await test.step(`${route} (${input})`, async () => {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        await page.goto(route, { waitUntil: 'domcontentloaded' });
        await settle(page);
        await page.waitForTimeout(800);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN });
        const height = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
        await page.evaluate(() => {
          const w = window as unknown as { __frames: number[]; __stop: boolean };
          w.__frames = []; w.__stop = false;
          const tick = (t: number) => { w.__frames.push(t); if (!w.__stop) requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        });
        // One scroll gesture from the DevTools protocol (a finger swipe, or
        // a wheel on a keyboard-case tablet): no test-side script runs per step.
        await cdp.send('Input.synthesizeScrollGesture', {
          x: 384, y: 700, yDistance: -Math.max(height, 600), speed: 1500, gestureSourceType: input, preventFling: true,
        });
        await page.waitForTimeout(500);
        const frames: number[] = await page.evaluate(() => { const w = window as unknown as { __frames: number[]; __stop: boolean }; w.__stop = true; return w.__frames; });
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        const gaps = frames.slice(1).map((t, i) => t - frames[i]);
        const long = gaps.filter((g) => g > 50).length;
        const dropped = gaps.reduce((sum, g) => sum + Math.max(0, Math.round(g / 16.7) - 1), 0);
        const sorted = [...gaps].sort((a, b) => a - b);
        const row = {
          route, input, scrollable: height, frames: gaps.length, longFrames: long, longShare: gaps.length ? +(long / gaps.length).toFixed(3) : 0,
          droppedFrames: dropped, p95ms: sorted.length ? +sorted[Math.floor(sorted.length * 0.95)].toFixed(1) : 0,
          worstMs: sorted.length ? +sorted[sorted.length - 1].toFixed(1) : 0,
        };
        results.push(row);
        console.log(`[tablet-scroll] ${JSON.stringify(row)}`);
        expect.soft(gaps.length, `${route} (${input}): frames were drawn while scrolling`).toBeGreaterThan(10);
        expect.soft(row.longShare, `${route} (${input}): share of frames over 50 ms at ${CPU_SLOWDOWN}x CPU`).toBeLessThanOrEqual(LONG_FRAME_LIMIT[input]);
      });
    }
    writeFileSync(info.outputPath('tablet-scroll.json'), JSON.stringify({ cpuSlowdown: CPU_SLOWDOWN, viewport: '768x1024', results }, null, 2));
  });
});
