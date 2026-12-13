/**
 * Table & Dealer Tablet 12-Hour Simulated Soak Test (2026-12-13)
 *
 * Mirrors the architecture of `tests/e2e/tv-soak.spec.ts` using Playwright's
 * fake clock (`page.clock.install()`), CDP heap & GC sampling, live timer/interval
 * instrumentation, and bounded DOM growth assertions across 48 simulated 15-minute
 * steps (12 simulated hours).
 *
 * Exercises both:
 *  1. `/commander/tablet/1?venue=990001` — Cash table with 6 seated players
 *     ticking live 1-second timers, High Hand pill, promo ticker, offline/online
 *     reconnect pulses, and periodic seat modal open/close cycles.
 *  2. `/commander/dealer/1?venue=990001` — Tournament table with Pending Verify
 *     and Active seats, live blind clock ticks, offline/online reconnect pulses,
 *     and periodic seat action modal open/close cycles.
 *
 * TABLET_SOAK_HOURS overrides duration (default 12 = 48 steps at 15-min intervals).
 */
import { test, expect, type BrowserContext, type CDPSession, type Page } from '@playwright/test';

const VENUE_ID = 990001;
const TABLE_1_ID = '11111111-1111-4111-8111-111111111101';
const CASH_GAME_1_ID = '22222222-2222-4222-8222-222222222201';
const TOURNAMENT_ID = '44444444-4444-4444-8444-444444444401';

const HOURS = Number(process.env.TABLET_SOAK_HOURS || 12);
const STEP_MS = 15 * 60_000;
const RUN_MS = 15_000;
const INTERVAL_SLACK = 4;
const DOM_RATIO = 1.6;
const DOM_PAD = 80;
const HEAP_RATIO = 2.0;

test.use({
  serviceWorkers: 'block',
  video: 'off',
  viewport: { width: 1280, height: 800 },
  launchOptions: {
    args: ['--disable-dev-shm-usage'],
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  },
});
test.describe.configure({ timeout: 180_000 });

// Registered on the context AFTER page.clock.install() so it wraps the fake clock's
// setTimeout/setInterval handles without interfering with Playwright's clock control.
const COUNT_TIMERS = () => {
  const live = new Map<unknown, 'timeout' | 'interval'>();
  const w = window as unknown as Record<string, (...a: unknown[]) => unknown>;
  const setT = w.setTimeout;
  const setI = w.setInterval;
  const clearT = w.clearTimeout;
  const clearI = w.clearInterval;
  w.setTimeout = (fn: unknown, ...rest: unknown[]) => {
    let id: unknown;
    const run = typeof fn === 'function'
      ? (...a: unknown[]) => {
          live.delete(id);
          return (fn as (...x: unknown[]) => unknown)(...a);
        }
      : fn;
    id = setT(run, ...rest);
    live.set(id, 'timeout');
    return id;
  };
  w.setInterval = (...a: unknown[]) => {
    const id = setI(...a);
    live.set(id, 'interval');
    return id;
  };
  w.clearTimeout = (id: unknown) => {
    live.delete(id);
    return clearT(id);
  };
  w.clearInterval = (id: unknown) => {
    live.delete(id);
    return clearI(id);
  };
  (window as unknown as Record<string, unknown>).__tabletTimers = () => ({
    live: live.size,
    intervals: [...live.values()].filter((kind) => kind === 'interval').length,
  });
};

type SoakMode = 'cash' | 'tournament';

type SoakRoomState = {
  offline: boolean;
  requests: number;
  step: number;
};

async function installTabletSoakRoom(
  context: BrowserContext,
  baseURL: string | undefined,
  mode: SoakMode,
): Promise<SoakRoomState> {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Synthetic tablet soak fixtures require a local server.');
  }

  const state: SoakRoomState = { offline: false, requests: 0, step: 0 };
  const startedIso = new Date().toISOString();

  const cashNames = [
    'Riley North',
    'Ava Stone',
    'Marcus Lee',
    'Dana Cruz',
    'Sam Ortiz',
    'Jo Park',
  ];

  const tournament = {
    id: TOURNAMENT_ID,
    venue_id: VENUE_ID,
    name: '12-Hour Soak Deepstack',
    status: 'running',
    buyin_amount: 150,
    buyin_fee: 30,
    starting_chips: 25000,
    current_level: 1,
    blind_structure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
    ],
    settings: { clock_preset_id: 'navy' },
  };

  const makeCashPlayers = (step: number) =>
    cashNames.map((name, idx) => {
      const remaining = Math.max(900, 7200 - idx * 420 - ((step * 180) % 3600));
      return {
        id: `soak-sess-${idx + 1}`,
        session_id: `soak-sess-${idx + 1}`,
        member_id: `soak-mem-${idx + 1}`,
        player_name: name,
        table_number: 1,
        seat_number: idx + 1,
        status: 'active',
        session_status: 'active',
        membership_tier: idx < 2 ? 'gold' : 'standard',
        time_allocated_minutes: 120,
        time_added_minutes: 0,
        time_remaining: remaining,
        time_balance_minutes: Math.floor(remaining / 60),
        started_at: startedIso,
        is_low: remaining <= 900,
        is_critical: remaining <= 300,
        is_expired: false,
        is_tournament_player: false,
      };
    });

  const makeTournamentPlayers = () =>
    cashNames.map((name, idx) => {
      const pending = idx < 2;
      const entryId = `55555555-5555-4555-8555-55555555550${idx + 1}`;
      return {
        id: entryId,
        entry_id: entryId,
        session_id: `tournament-${entryId}`,
        tournament_id: TOURNAMENT_ID,
        user_id: null,
        player_name: name,
        table_number: 1,
        seat_number: idx + 1,
        current_chips: 25000 + idx * 3500,
        is_tournament_player: true,
        status: pending ? 'seated' : 'active',
        verified: !pending,
        verified_at: pending ? null : startedIso,
        pending_verification: pending,
        metadata: { verified_at: pending ? null : startedIso },
      };
    });

  await context.routeWebSocket((url) => !url.pathname.startsWith('/_next/'), (ws) => ws.close());

  await context.addInitScript(({ targetOrigin, venueId }) => {
    if (location.origin !== targetOrigin) return;
    const exp = new Date(Date.now() + 864e5 * 30).toISOString();
    const venue = { id: venueId, name: 'Riverside Card Room', timezone: 'America/Chicago' };
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: 'soak-floor-lead',
        user_id: 'soak-floor-lead',
        role: 'owner',
        venue_id: venueId,
        venue_name: venue.name,
        display_name: 'Soak Floor Lead',
        auth_type: 'pin',
        pin_verified: true,
        sig: 'synthetic-tablet-soak',
        session_ts: Date.now(),
        expires_at: exp,
      }),
    );
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
    localStorage.setItem(
      'commander_device_credentials_v1',
      JSON.stringify({
        [`${venueId}:1`]: { token: 'tok-soak-table-1', expires_at: exp },
      }),
    );
    localStorage.setItem(
      'commander_device_token',
      JSON.stringify({ token: 'tok-soak-table-1', venue_id: venueId, table_number: 1, kind: 'tablet' }),
    );
  }, { targetOrigin: origin, venueId: VENUE_ID });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin !== origin) return route.fulfill({ status: 204, headers, body: '' });
    if (!url.pathname.startsWith('/api/')) return route.continue();

    state.requests += 1;
    if (state.offline) return route.abort('internetdisconnected');

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const ok = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        headers,
        json: {
          success: true,
          data,
        },
      });

    const players = mode === 'cash' ? makeCashPlayers(state.step) : makeTournamentPlayers();
    const tableObj = mode === 'cash'
      ? {
          id: TABLE_1_ID,
          venue_id: VENUE_ID,
          table_number: 1,
          table_name: 'Table 1',
          max_seats: 9,
          status: 'in_use',
          mode: 'cash',
          table_purpose: 'cash',
          game_type: 'NLH',
          stakes: '1/3',
          hands_dealt: 12 + state.step,
          house_rules: { straddle: true },
        }
      : {
          id: TABLE_1_ID,
          venue_id: VENUE_ID,
          table_number: 1,
          table_name: 'Table 1',
          max_seats: 9,
          status: 'in_use',
          mode: 'tournament',
          table_purpose: 'tournament',
          tournament_id: TOURNAMENT_ID,
          tournament,
          game_type: 'NLH',
          hands_dealt: 20 + state.step,
          house_rules: {},
        };

    if (path === '/dealer/tablet-data') {
      const rawTable = url.searchParams.get('table');
      if (!rawTable || !Number.isInteger(Number(rawTable)) || Number(rawTable) < 1) {
        return route.fulfill({
          status: 400,
          headers,
          json: { success: false, error: { code: 'VALIDATION_ERROR', message: 'Table Parameter Is Required' } },
        });
      }
      return ok({
        venue_name: 'Riverside Card Room',
        venue_type: 'texas',
        access: 'device',
        paired: true,
        table: tableObj,
        ...(mode === 'cash'
          ? { game: { id: CASH_GAME_1_ID, game_type: 'NLH', stakes: '1/3', status: 'running', max_players: 9 } }
          : { tournament }),
        players,
        seats: players,
        sessions: mode === 'cash' ? players : [],
        dealer: { id: 'd-soak-1', name: 'Kim Alvarez', started_at: startedIso },
        promotions: [
          { id: 'p-hh', name: 'High Hand Every 30 Minutes', description: '$500 High Hand Every Half Hour', promotion_type: 'high_hand', status: 'active', prize_value: 500 },
        ],
        announcements: [
          { id: 'a-soak', title: 'Tonight $20K GTD', message: 'Registration Open At The Cage', priority: 'normal', is_active: true, created_at: startedIso },
        ],
        high_hand: {
          id: 'hh-1',
          player_name: 'Riley North',
          hand_rank: 'Quad Aces',
          hand_description: 'Quad Aces',
          notes: 'Quad Aces',
          cards: ['As', 'Ah', 'Ad', 'Ac', 'Ks'],
          prize_amount: 500,
          table_number: 1,
          verified: true,
        },
        high_hand_ticker: {
          player_name: 'Riley North',
          hand_rank: 'Quad Aces',
          prize_amount: 500,
          ends_at: null,
          created_at: startedIso,
        },
        waitlist_count: 3,
        outgoing_move_orders: [],
        runner_requests: [],
        incoming_holds: [],
        next_tournament: null,
        ping_requested_at: null,
        active_directives: [],
        tablet_ops: {
          default_tablet_language: 'en',
          idle_tablet_dim_minutes: 15,
          allow_freeroll_tablet_walkup_reg: false,
          auto_print_seat_ticket: false,
          unverified_alert_minutes: 10,
        },
      });
    }

    if (path === '/tables/by-number') return ok(tableObj);
    if (path === '/tables') return ok({ tables: [tableObj], games: [] });
    if (path === `/tournaments/${TOURNAMENT_ID}/floor-view`) {
      return ok({
        server_now_ms: Date.now(),
        tournament,
        clock: {
          current_level: 1,
          display_level: 2,
          current_blinds: { small_blind: 200, big_blind: 400, ante: 400, is_break: false },
          next_blinds: { small_blind: 300, big_blind: 600, ante: 600 },
          clock_state: { status: 'running', remaining_seconds: 900 },
        },
        stats: { total_entries: players.length, players_remaining: players.length, average_stack: 33750, late_reg_open: true },
        alerts: {},
        tables: [{ table_number: 1, max_seats: 9, player_count: players.length, available_seats: 9 - players.length, color: 'green', players }],
        entries: players,
        alternates: [],
        eliminated: [],
      });
    }
    if (path === `/tournaments/${TOURNAMENT_ID}/clock`) {
      return ok({
        tournament,
        currentBlind: { level: 2, smallBlind: 200, bigBlind: 400, ante: 400, isBreak: false },
        clock: { timeRemaining: 900, isRunning: true, isPaused: false },
      });
    }
    if (path === `/tournaments/${TOURNAMENT_ID}/hand-for-hand`) return ok({ active: false, completed_tables: [] });
    if (path === `/tournaments/${TOURNAMENT_ID}/auto-break`) return ok({ should_break: false });
    if (path === '/dealer/current') return ok({ dealer: { id: 'd-soak-1', name: 'Kim Alvarez', started_at: startedIso } });
    if (path === '/dealer/sessions') return route.fulfill({ headers, json: { success: true, data: mode === 'cash' ? players : [] } });
    if (path === '/dealers/rotations') return ok({ rotations: [] });
    if (path === '/floor/directives') return ok({ active: [], recent: [] });
    if (path === '/player/table-concierge') return ok({ requests: [], pending_count: 0 });
    if (path === '/settings') return ok({ venue_id: VENUE_ID, venue_type: 'texas', venue_profile: { id: VENUE_ID, name: 'Riverside Card Room' } });
    return ok({});
  });

  return state;
}

async function sample(page: Page, cdp: CDPSession) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  const dom = await page.evaluate(() => ({
    ...(window as unknown as { __tabletTimers: () => { live: number; intervals: number } }).__tabletTimers(),
    nodes: document.getElementsByTagName('*').length,
  }));
  return { ...dom, heap: usedSize };
}

async function advance(page: Page, ms: number) {
  await page.clock.fastForward(Math.max(0, ms - RUN_MS));
  await page.clock.runFor(RUN_MS);
  await page.waitForTimeout(35);
}

async function exerciseSeatModal(page: Page, mode: SoakMode): Promise<boolean> {
  const trigger = mode === 'cash'
    ? page.locator('[aria-label^="Seat 1 -"]').first()
    : page.getByRole('button', { name: /^Seat 1 -/i }).first();
  if (!(await trigger.isVisible({ timeout: 1000 }).catch(() => false))) return false;
  await trigger.click();
  await page.waitForTimeout(30);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(25);
  // Fallback close button if a dialog uses an explicit Cancel/Close button without Escape binding
  const closeBtn = page.getByRole('button', { name: /^(Close|Cancel|Done)$/i }).last();
  if (await closeBtn.isVisible({ timeout: 250 }).catch(() => false)) {
    await closeBtn.click();
    await page.waitForTimeout(25);
  }
  return true;
}

const SOAK_TARGETS: Array<{ name: string; url: string; mode: SoakMode; expectText: RegExp }> = [
  {
    name: 'cash table tablet (/commander/tablet/1)',
    url: `/commander/tablet/1?venue=${VENUE_ID}`,
    mode: 'cash',
    expectText: /Riley North/i,
  },
  {
    name: 'tournament dealer tablet (/commander/dealer/1)',
    url: `/commander/dealer/1?venue=${VENUE_ID}`,
    mode: 'tournament',
    expectText: /Riley/i,
  },
];

for (const target of SOAK_TARGETS) {
  test(`${target.name} stays bounded over ${HOURS} simulated hours`, async ({ page, context, baseURL }) => {
    const room = await installTabletSoakRoom(context, baseURL, target.mode);
    await page.clock.install();
    await context.addInitScript(COUNT_TIMERS);

    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const loads: string[] = [];
    page.on('load', () => loads.push(page.url()));

    await page.goto(target.url, { timeout: 120_000 });
    await expect(page.getByText(target.expectText).first()).toBeVisible({ timeout: 60_000 });

    const cdp = await context.newCDPSession(page);
    let baselineNodes = 0;
    for (let w = 0; w < 2; w += 1) {
      await advance(page, 2 * RUN_MS);
      const warmupNodes = await page.evaluate(() => document.getElementsByTagName('*').length);
      if (warmupNodes > baselineNodes) baselineNodes = warmupNodes;
    }

    const start = await sample(page, cdp);
    if (start.nodes > baselineNodes) baselineNodes = start.nodes;
    expect(start.live, 'timer instrumentation is active').toBeGreaterThan(0);

    const requestsBefore = room.requests;
    const steps = Math.round((HOURS * 3_600_000) / STEP_MS);
    const samples = [start];
    let modalCyclesCompleted = 0;
    const began = Date.now();

    for (let i = 1; i <= steps; i += 1) {
      room.step = i;

      // Simulated offline/online network drop & recovery pulse every 12 steps (3 simulated hours)
      if (i % 12 === 4) {
        room.offline = true;
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await page.clock.runFor(2_000);
        room.offline = false;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.clock.runFor(2_000);
      }

      await advance(page, STEP_MS);

      // Open & close a seat modal every 8 steps (2 simulated hours) to catch listener/DOM leaks
      if (i % 8 === 0) {
        if (await exerciseSeatModal(page, target.mode)) {
          modalCyclesCompleted += 1;
        }
        await page.clock.runFor(1_000);
        samples.push(await sample(page, cdp));
      } else if (i === steps) {
        samples.push(await sample(page, cdp));
      }
    }

    const end = samples[samples.length - 1];
    const elapsedSec = Math.round((Date.now() - began) / 1000);
    console.log(
      `[tablet-soak] ${target.name}: ${steps} steps (${HOURS}h) in ${elapsedSec}s`,
      JSON.stringify({ start, baselineNodes, end, modalCyclesCompleted, requests: room.requests - requestsBefore }),
    );

    expect(pageErrors, 'zero uncaught pageerrors').toEqual([]);
    expect(loads, 'tablet never reloaded during 12h soak').toHaveLength(1);
    expect(room.requests - requestsBefore, 'periodic API refreshes ran').toBeGreaterThan(0);
    expect(modalCyclesCompleted, 'periodic seat modal open/close cycles completed').toBeGreaterThanOrEqual(1);
    expect(end.intervals, 'live interval count stays bounded').toBeLessThanOrEqual(start.intervals + INTERVAL_SLACK);
    expect(end.nodes, 'DOM node count stays bounded').toBeLessThanOrEqual(Math.ceil(baselineNodes * DOM_RATIO) + DOM_PAD);
    if (start.heap > 0) {
      expect(end.heap, 'JS heap growth stays bounded').toBeLessThanOrEqual(start.heap * HEAP_RATIO);
    }
  });
}
