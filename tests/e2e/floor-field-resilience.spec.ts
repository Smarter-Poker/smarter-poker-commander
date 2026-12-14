import { test, expect, type BrowserContext, type Page } from '@playwright/test';

// Wave 2 Tables & Floor Field Resilience + 44px Touch-Target Guardrails
//
// Exercises the 4 core floor writes (Floor Calls Claim, Dealer Rotation Push,
// Must-Move Transfer, Open Cash Game) on Android Tablet & iPad touch viewports
// under slow (1.2s) and dropping ("camper internet") connections, proving:
//   1. Double-tapping a write reaches the server once;
//   2. Dropping a write never shows fake success, surfaces recovery, and lands
//      cleanly once on retry;
//   3. All primary Tables & Floor + Wave 2 controls satisfy >= 44px touch
//      targets with zero uncaught errors on Phone & Tablet widths.

test.use({ serviceWorkers: 'block', video: 'off' });

const TABLETS = [
  {
    name: 'Android Tablet',
    viewport: { width: 800, height: 1280 },
    userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  },
  {
    name: 'iPad',
    viewport: { width: 820, height: 1180 },
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  },
];

const VENUE = 990002;
const SLOW_MS = 1200;

async function setupFloorRoom(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) {
    throw new Error('Synthetic floor field fixtures require a local server.');
  }

  const now = new Date().toISOString();
  const started40MinAgo = new Date(Date.now() - 40 * 60_000).toISOString();
  const t1Id = '11111111-1111-4111-8111-111111111101';
  const t2Id = '11111111-1111-4111-8111-111111111102';
  const t3Id = '11111111-1111-4111-8111-111111111103';
  const gMainId = '22222222-2222-4222-8222-222222222201';
  const gFeederId = '22222222-2222-4222-8222-222222222202';
  const d1Id = '33333333-3333-4333-8333-333333333301';
  const d2Id = '33333333-3333-4333-8333-333333333302';
  const callId = '44444444-4444-4444-8444-444444444401';

  const state = {
    calls: [
      {
        id: callId,
        venue_id: VENUE,
        table_number: 1,
        reason: 'floor_assistance',
        priority: 'urgent',
        description: 'Player Ruling On Table 1',
        status: 'pending',
        called_by: 'Table 1 Tablet',
        responded_by: null as string | null,
        responded_at: null as string | null,
        resolved_at: null as string | null,
        created_at: now,
      },
    ],
    rotations: [
      {
        id: '55555555-5555-4555-8555-555555555501',
        venue_id: VENUE,
        dealer_id: d1Id,
        dealer_name: 'Dealer One',
        table_id: t1Id,
        table_number: 1,
        started_at: started40MinAgo,
        ended_at: null as string | null,
      },
    ],
    dealers: [
      { id: d1Id, venue_id: VENUE, name: 'Dealer One', is_active: true, current_status: 'dealing', certified_games: ['NLH', 'PLO'] },
      { id: d2Id, venue_id: VENUE, name: 'Dealer Two', is_active: true, current_status: 'available', certified_games: ['NLH', 'PLO'] },
    ],
    tables: [
      { id: t1Id, venue_id: VENUE, table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash', current_game_id: gMainId, game_type: 'NLH', stakes: '1/3', occupied_seats: 7, position_x: 120, position_y: 120, features: {} },
      { id: t2Id, venue_id: VENUE, table_number: 2, table_name: 'Table 2', max_seats: 9, status: 'in_use', mode: 'cash', current_game_id: gFeederId, game_type: 'NLH', stakes: '1/3', occupied_seats: 5, position_x: 340, position_y: 120, features: {} },
      { id: t3Id, venue_id: VENUE, table_number: 3, table_name: 'Table 3', max_seats: 9, status: 'available', mode: 'inactive', current_game_id: null as string | null, game_type: null as string | null, stakes: null as string | null, occupied_seats: 0, position_x: 560, position_y: 120, features: { maintenance_issue: { category: 'shuffler_jam', note: 'Slow Jam', reported_at: now, resolved_at: null } } },
    ],
    feederPlayers: [
      { id: 'seat-f-3', seat_id: 'seat-f-3', seat_number: 3, player_name: 'Jordan Lee', seated_at: started40MinAgo },
    ],
    mainOpenSeats: [8, 9],
    movedCount: 0,
    openedGames: 0,
    writes: [] as string[],
    net: { dropNextWrite: false, slowWrites: true },
  };

  await context.routeWebSocket('**/*', (ws) => ws.close());
  await context.addInitScript(({ origin: targetOrigin, venueId }) => {
    if (location.origin !== targetOrigin) return;
    const venue = { id: venueId, name: 'Camper Test Club', timezone: 'America/Chicago' };
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: 'field-floor-lead',
        role: 'manager',
        venue_id: venueId,
        venue_name: venue.name,
        display_name: 'Floor Manager',
        auth_type: 'pin',
        pin_verified: true,
        sig: 'synthetic',
        session_ts: Date.now(),
        expires_at: new Date(Date.now() + 864e5).toISOString(),
      })
    );
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
  }, { origin, venueId: VENUE });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.fulfill({ json: {} });
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const method = req.method();
    const ok = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        json: {
          success: true,
          data,
        },
      });

    if (method !== 'GET' && path !== '/usage') {
      if (state.net.slowWrites) {
        await new Promise((r) => setTimeout(r, SLOW_MS));
      }
      if (state.net.dropNextWrite) {
        state.net.dropNextWrite = false;
        return route.abort('connectionreset');
      }
      state.writes.push(`${method} ${path} ${req.postData() || ''}`);

      if (method === 'PUT' && path === '/floor-calls') {
        const body = req.postDataJSON() || {};
        const c = state.calls.find((x) => x.id === body.id);
        if (c) {
          c.status = body.status || 'acknowledged';
          c.responded_by = 'field-floor-lead';
          c.responded_at = new Date().toISOString();
          if (c.status === 'resolved') c.resolved_at = new Date().toISOString();
        }
        return ok(c || {});
      }

      if (method === 'POST' && (path === '/dealers/push-string' || path === '/dealers/rotations')) {
        state.rotations = [
          {
            id: '55555555-5555-4555-8555-555555555502',
            venue_id: VENUE,
            dealer_id: d2Id,
            dealer_name: 'Dealer Two',
            table_id: t1Id,
            table_number: 1,
            started_at: new Date().toISOString(),
            ended_at: null,
          },
          {
            id: '55555555-5555-4555-8555-555555555503',
            venue_id: VENUE,
            dealer_id: d1Id,
            dealer_name: 'Dealer One',
            table_id: t2Id,
            table_number: 2,
            started_at: new Date().toISOString(),
            ended_at: null,
          },
        ];
        return ok({ rotated_count: 2, message: 'Dealer String Advanced' });
      }

      if (method === 'POST' && path === '/games/must-move-status') {
        state.movedCount += 1;
        state.feederPlayers = [];
        state.mainOpenSeats = [9];
        return ok({ moved: true, player_name: 'Jordan Lee', from_table: 2, to_table: 1, to_seat: 8 });
      }

      if (method === 'POST' && path === '/games') {
        state.openedGames += 1;
        const gNewId = '22222222-2222-4222-8222-222222222209';
        const t3 = state.tables.find((t) => t.id === t3Id);
        if (t3) {
          t3.status = 'in_use';
          t3.mode = 'cash';
          t3.current_game_id = gNewId;
          t3.game_type = 'NLH';
          t3.stakes = '2/5';
        }
        return ok({ game: { id: gNewId, table_id: t3Id, game_type: 'NLH', stakes: '2/5', status: 'running' } }, 201);
      }

      return ok({});
    }

    // GET routes
    if (path === '/floor-calls') return route.fulfill({ json: { success: true, data: state.calls } });
    if (path === '/floor/call-fill-status') return ok({ fills: {}, runner_workload: [], overdue_fills: [], available_runners: [], runner_sla_alert_minutes: 5 });
    if (path === '/floor/directives') return ok({ active: [], recent: [] });
    if (path === '/floor/audit') return ok({ venue_id: VENUE, total: 0, entries: [], action_types: [], staff_options: [] });
    if (path === '/floor-call-alerts') return ok({ enabled: false, sms_fallback_enabled: false, quiet_hours: null });
    if (path === '/dealers') return ok({ dealers: state.dealers });
    if (path === '/dealers/rotations') return ok({ rotations: state.rotations });
    if (path === '/dealers/rotation') {
      return ok({
        venue_id: VENUE,
        rotation_date: now.slice(0, 10),
        time_zone: 'America/Chicago',
        current_string: state.rotations.map((r) => ({
          ...r,
          table_name: `Table ${r.table_number}`,
          minutes_at_table: 35,
          is_due: true,
        })),
        schedule: [],
        down_summary: [],
        break_queue: [
          { dealer_id: d1Id, dealer_name: 'Dealer One', consecutive_downs: 4, minutes_since_last_break: 125, current_table: 1, overdue_for_break: true },
        ],
        suggested_relief_dealer: { id: d2Id, name: 'Dealer Two' },
        cash_tables: state.tables.slice(0, 2),
        tournament_tables: [],
        pool_tables: state.tables.slice(0, 2),
      });
    }
    if (path === '/dealers/push-string') {
      return ok({
        interval_minutes: 30,
        last_push_at: started40MinAgo,
        string_slots: [
          { table_id: t1Id, table_number: 1, table_name: 'Table 1', game_type: 'NLH', stakes: '1/3', dealer_id: d1Id, dealer_name: 'Dealer One', started_at: started40MinAgo, minutes_on_table: 40, rotation_id: state.rotations[0]?.id },
          { table_id: t2Id, table_number: 2, table_name: 'Table 2', game_type: 'NLH', stakes: '1/3', dealer_id: null, dealer_name: null, started_at: null, minutes_on_table: 0, rotation_id: null },
        ],
        on_deck: [state.dealers[1]],
        on_break: [],
      });
    }
    if (path === '/dealers/undo-push') return ok({ available: false, preview: [] });
    if (path === '/games/must-move-status') {
      const mainObj = {
        id: gMainId,
        table_id: t1Id,
        table_number: 1,
        table_name: 'Table 1',
        game_type: 'nlh',
        stakes: '1/3',
        is_must_move: false,
        parent_game_id: null,
        current_players: 7,
        max_players: 9,
        open_seats: state.mainOpenSeats,
        open_seat_count: state.mainOpenSeats.length,
        seats: [],
        players: [],
      };
      const feederObj = {
        id: gFeederId,
        table_id: t2Id,
        table_number: 2,
        table_name: 'Table 2',
        game_type: 'nlh',
        stakes: '1/3',
        is_must_move: true,
        parent_game_id: gMainId,
        chain_position: 1,
        current_players: state.feederPlayers.length,
        max_players: 9,
        seats: state.feederPlayers,
        players: state.feederPlayers,
        next_player: state.feederPlayers[0] || null,
      };
      const groups = state.feederPlayers.length
        ? [
            {
              key: 'nlh::1/3',
              game_type: 'nlh',
              stakes: '1/3',
              waitlist_count: 0,
              main: mainObj,
              main_game: mainObj,
              chain: [mainObj, feederObj],
              all: [mainObj, feederObj],
              feeders: [feederObj],
              unlinked: [],
            },
          ]
        : [];
      return ok({ must_move_groups: groups, groups, unlinked_games: [], total_active: 2, total_groups: groups.length });
    }
    if (path === '/games/must-move-priority') return ok({ settings_by_game: {} });
    if (path === '/floor/table-changes') return ok({ requests: [], active_requests: [], recent_history: [], total_active: 0 });
    if (path === '/floor/presets') {
      return ok({
        open_game_presets: [
          { id: 'preset-1', name: 'Friday 2/5 NLH', game_type: 'NLH', stakes: '2/5', min_buyin: 300, max_buyin: 1000, max_players: 9, is_must_move: false },
        ],
        floor_layout_templates: [],
        recent_games: [],
      });
    }
    if (path === '/tables' || path === `/games/venue/${VENUE}`) {
      const games = [
        { id: gMainId, venue_id: VENUE, table_id: t1Id, game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 7, max_players: 9, is_must_move: false },
        { id: gFeederId, venue_id: VENUE, table_id: t2Id, game_type: 'NLH', stakes: '1/3', status: 'running', current_players: 5, max_players: 9, is_must_move: true, parent_game_id: gMainId },
      ];
      return ok({ tables: state.tables, games });
    }
    if (path === '/tables/maintenance') {
      return ok({
        categories: [{ key: 'shuffler_jam', label: 'Shuffler Jam' }],
        open_issues: [{ table_id: t3Id, table_number: 3, category: 'shuffler_jam', note: 'Slow Jam', reported_at: now }],
        tables: state.tables,
        recent_events: [],
      });
    }
    if (path === '/game-types') {
      return ok({
        game_types: [
          { id: 'gt-1', short_code: 'NLH', name: 'No Limit Hold\'em', stakes: '2/5', min_buyin: 300, max_buyin: 1000, max_players: 9, is_active: true },
        ],
      });
    }
    if (path === '/waitlist') return ok({ waitlist: [], entries: [] });
    if (path === '/floor/attention') {
      return route.fulfill({
        status: 200,
        json: {
          success: true,
          feeds: { calls: { rows: state.calls }, dealers: { rows: [] }, moves: { rows: [] }, tablets: { rows: [] }, clocks: { rows: [] } },
          maintenance_alerts: [],
          overdue_hold_alerts: {
            rows: [
              { id: 'hold-ov-1', tableNumber: 1, seatNumber: 4, playerName: 'Marcus Vance', holdType: 'seat_hold', elapsedMinutes: 22, label: 'Table 1 Seat 4 Hold Overdue (22 Min)' },
            ],
          },
          overdue_fill_alerts: {
            rows: [
              { id: 'fill-ov-1', callId: 'call-fill-1', tableNumber: 2, stage: 'cage_counting', runnerName: 'Alex Runner', elapsedMinutes: 9, label: 'Table 2 Chip Fill Overdue (9 Min)' },
            ],
          },
          generated_at: now,
        },
      });
    }
    if (path === '/floor/readiness-check') {
      return ok({
        ok: true,
        checked_at: now,
        db_latency_ms: 12,
        webpush_configured: true,
        staff_has_push: true,
        tablets: { total_paired: 2, online: 2, offline: 0, low_battery: 0, details: [] },
        overall: 'ready',
      });
    }
    if (path === '/displays/status') return route.fulfill({ json: { success: true, data: [] } });
    if (path === '/settings') return ok({ venue_profile: { id: VENUE, name: 'Camper Test Club' }, floor_role_permissions: {} });
    return ok({});
  });

  return state;
}

for (const tablet of TABLETS) {
  test.describe(`${tablet.name} floor writes on slow/dropping connection`, () => {
    test.use({ viewport: tablet.viewport, userAgent: tablet.userAgent, hasTouch: true });

    test('Floor Call On My Way double-tap lands once, and dropped write surfaces reconnect recovery', async ({ page, context, baseURL }) => {
      const state = await setupFloorRoom(context, baseURL);
      await page.goto('/commander/floor-calls');
      await expect(page.getByText('Player Ruling On Table 1')).toBeVisible({ timeout: 25_000 });

      // 1. Drop first attempt -> verify recovery banner and zero server writes
      state.net.dropNextWrite = true;
      await page.getByRole('button', { name: /^On My Way$/i }).first().tap();
      await expect(page.getByText(/Connection Interrupted|Network|Failed/i).first()).toBeVisible({ timeout: SLOW_MS + 8_000 });
      expect(state.writes.filter((w) => w.startsWith('PUT /floor-calls'))).toHaveLength(0);

      // 2. Retry with rapid double-tap -> reaches server exactly once
      const enRouteBtn = page.getByRole('button', { name: /^On My Way$/i }).first();
      await enRouteBtn.tap();
      await enRouteBtn.tap({ force: true, timeout: 400 }).catch(() => {});
      await expect(page.getByText(/Claimed By|Marked En Route/i).first()).toBeVisible({ timeout: SLOW_MS + 8_000 });
      expect(state.writes.filter((w) => w.startsWith('PUT /floor-calls'))).toHaveLength(1);
    });

    test('Dealer Rotation Advance Entire String double-tap reaches server once', async ({ page, context, baseURL }) => {
      const state = await setupFloorRoom(context, baseURL);
      await page.goto('/commander/dealer-rotation');
      const advance = page.getByRole('button', { name: /^Push String$/i }).first();
      await expect(advance).toBeVisible({ timeout: 25_000 });
      await advance.tap();
      const confirmDialog = page.getByRole('dialog');
      await expect(confirmDialog).toBeVisible({ timeout: 10_000 });
      const confirm = confirmDialog.getByRole('button', { name: /Advance Entire String/i });
      await expect(confirm).toBeVisible({ timeout: 10_000 });
      await confirm.tap();
      await confirm.tap({ force: true, timeout: 400 }).catch(() => {});
      await expect(page.getByText(/Advanced|String Advanced|Rotated/i).first()).toBeVisible({ timeout: SLOW_MS + 8_000 });
      const pushWrites = state.writes.filter((w) => w.startsWith('POST /dealers/push-string') || w.startsWith('POST /dealers/rotations'));
      expect(pushWrites).toHaveLength(1);
    });

    test('Must-Move transfer dropped connection stays unmoved and succeeds once on retry', async ({ page, context, baseURL }) => {
      const state = await setupFloorRoom(context, baseURL);
      await page.goto('/commander/must-move');
      await expect(page.getByText('Jordan Lee').first()).toBeVisible({ timeout: 25_000 });

      const moveTrigger = page.getByRole('button', { name: /Move Jordan/i }).first();
      await expect(moveTrigger).toBeVisible({ timeout: 10_000 });

      // Drop first confirm
      state.net.dropNextWrite = true;
      await moveTrigger.tap();
      const confirmBtn = page.getByRole('button', { name: /^Move Player$/i }).last();
      await expect(confirmBtn).toBeVisible({ timeout: 10_000 });
      await confirmBtn.tap();
      await expect(page.getByText(/Connection Interrupted|Network|Failed/i).first()).toBeVisible({ timeout: SLOW_MS + 8_000 });
      expect(state.movedCount).toBe(0);

      // Retry with double-tap -> moves exactly once
      await moveTrigger.tap();
      await expect(confirmBtn).toBeVisible({ timeout: 10_000 });
      await confirmBtn.tap();
      await confirmBtn.tap({ force: true, timeout: 400 }).catch(() => {});
      await expect.poll(() => state.movedCount, { timeout: SLOW_MS + 8_000 }).toBe(1);
      expect(state.writes.filter((w) => w.startsWith('POST /games/must-move-status'))).toHaveLength(1);
    });

    test('Open Cash Game preset quick-open handles drop and double-tap safely', async ({ page, context, baseURL }) => {
      const state = await setupFloorRoom(context, baseURL);
      await page.goto('/commander/open-game');
      const presetBtn = page.getByRole('button', { name: /Friday 2\/5 NLH/i }).first();
      await expect(presetBtn).toBeVisible({ timeout: 25_000 });
      await presetBtn.tap();

      // Select Table 3 (available), tap Review & Confirm -> Step 3 with "Open Table" button
      const tableBtn = page.getByRole('button', { name: /Table 3/i }).first();
      await expect(tableBtn).toBeVisible({ timeout: 15_000 });
      await tableBtn.tap();

      const reviewBtn = page.getByRole('button', { name: /Review & Confirm/i }).first();
      await expect(reviewBtn).toBeVisible({ timeout: 10_000 });
      await reviewBtn.tap();

      const openBtn = page.getByRole('button', { name: /^Open Table$/i }).first();
      await expect(openBtn).toBeVisible({ timeout: 10_000 });

      // Drop first submit -> zero created games
      state.net.dropNextWrite = true;
      await openBtn.tap();
      await expect(page.getByText(/Connection Interrupted|Network|Failed|Error|Could Not/i).first()).toBeVisible({ timeout: SLOW_MS + 8_000 });
      expect(state.openedGames).toBe(0);

      // Retry with double-tap -> creates exactly 1 game
      await openBtn.tap();
      await openBtn.tap({ force: true, timeout: 400 }).catch(() => {});
      await expect.poll(() => state.openedGames, { timeout: SLOW_MS + 8_000 }).toBe(1);
      expect(state.writes.filter((w) => w.startsWith('POST /games '))).toHaveLength(1);
    });
  });
}

async function assertMinTouchTarget(page: Page, locator: ReturnType<Page['locator']>, label: string) {
  await expect(locator, `${label} should be visible`).toBeVisible({ timeout: 20_000 });
  const box = await locator.boundingBox();
  expect(box, `${label} must have layout box`).not.toBeNull();
  expect(box!.height, `${label} touch height must be >= 44px`).toBeGreaterThanOrEqual(43.5);
}

test.describe('Tables & Floor 44px touch-target guardrail across Phone & Tablet', () => {
  for (const vp of [
    { name: 'Phone', viewport: { width: 390, height: 844 } },
    { name: 'Tablet', viewport: { width: 820, height: 1180 } },
  ]) {
    test(`${vp.name}: primary Wave 2 floor controls meet >= 44px height with zero uncaught errors`, async ({ page, context, baseURL }) => {
      const state = await setupFloorRoom(context, baseURL);
      state.net.slowWrites = false;
      await page.setViewportSize(vp.viewport);

      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));

      const routeChecks: Array<{ path: string; control: RegExp; label: string }> = [
        { path: '/commander/table-tablets', control: /Test Floor Readiness/i, label: 'Test Floor Readiness' },
        { path: '/commander/dealer-rotation', control: /Push String/i, label: 'Push String' },
        { path: '/commander/must-move', control: /Table-Change Requests/i, label: 'Table-Change Requests' },
        { path: '/commander/floor', control: /Edit Layout/i, label: 'Edit Layout' },
        { path: '/commander/tables', control: /Table Advisor/i, label: 'Table Advisor' },
        { path: '/commander/displays/floor-wallboard?preview=1', control: /Back To Floor Map|Fullscreen|Compact|Standard/i, label: 'Pit Boss Wallboard Action' },
      ];

      for (const rc of routeChecks) {
        await page.goto(rc.path);
        const btn = page.locator('button, a').filter({ hasText: rc.control }).first();
        await assertMinTouchTarget(page, btn, `${vp.name} ${rc.path} -> ${rc.label}`);
      }

      expect(pageErrors, `Uncaught errors on ${vp.name}`).toEqual([]);
    });
  }
});

test.describe('Tables & Floor Wave 3 controls: Quick Jump, Wallboard TV & Tablet Directives/Ping', () => {
  test('Quick Floor Jump Bar opens via Pit Tools and Ctrl+K on Tables and resolves table jump links', async ({ page, context, baseURL }) => {
    const state = await setupFloorRoom(context, baseURL);
    state.net.slowWrites = false;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/commander/tables');
    const pitToolsBtn = page.getByRole('button', { name: /Pit Tools/i }).first();
    await expect(pitToolsBtn).toBeVisible({ timeout: 25_000 });
    await pitToolsBtn.click();
    await page.getByRole('menuitem', { name: /Quick Jump/i }).click();
    const searchInput = page.getByRole('textbox', { name: /Quick Floor Jump Input/i }).first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });
    await searchInput.fill('1');
    await expect(page.getByText(/Open Table 1 On Floor Map/i).first()).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(searchInput).toBeHidden({ timeout: 5_000 });
    await page.keyboard.press('Control+k');
    await expect(searchInput).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
  });

  test('Pit Boss Wallboard renders density switcher, sound toggle, and overdue floor alerts', async ({ page, context, baseURL }) => {
    const state = await setupFloorRoom(context, baseURL);
    state.net.slowWrites = false;
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/commander/displays/floor-wallboard?preview=1');
    const root = page.locator('[data-wallboard-density]').first();
    await expect(root).toHaveAttribute('data-wallboard-density', 'standard', { timeout: 25_000 });
    await expect(page.getByText(/Overdue Floor Alerts/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Table 1 Seat 4 Hold Overdue/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Table 2 Chip Fill Overdue/i).first()).toBeVisible({ timeout: 10_000 });

    const compactBtn = page.getByRole('button', { name: /Compact/i }).first();
    await expect(compactBtn).toBeVisible({ timeout: 10_000 });
    await compactBtn.click();
    await expect(root).toHaveAttribute('data-wallboard-density', 'compact', { timeout: 10_000 });

    const soundBtn = page.getByRole('button', { name: /Sound Alerts/i }).first();
    await expect(soundBtn).toBeVisible({ timeout: 10_000 });
    const initialSoundLabel = await soundBtn.getAttribute('aria-label');
    await soundBtn.click();
    await expect(soundBtn).not.toHaveAttribute('aria-label', initialSoundLabel || '', { timeout: 10_000 });

    expect(pageErrors, 'zero uncaught pageerrors on Pit Boss Wallboard').toEqual([]);
  });

  test('Table Tablet renders Remote Ping identify banner, Floor Directive acknowledge, and Revoked recovery', async ({ page, context, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    let pingTimestamp: string | null = new Date().toISOString();
    let directives = [
      { id: 'dir-w3-1', message: 'Hold Seat 4 - Player At Cage', priority: 'urgent', sender_name: 'Floor Lead', created_at: new Date().toISOString(), target_tables: [1], acks: {} },
    ];
    let revoked = false;
    let ackCalled = false;

    await context.routeWebSocket('**/*', (ws) => ws.close());
    await context.addInitScript(({ targetOrigin, venueId }) => {
      if (location.origin !== targetOrigin) return;
      localStorage.setItem('commander_venue', JSON.stringify({ id: venueId, name: 'Camper Test Club' }));
      localStorage.setItem('commander_device_token', JSON.stringify({
        token: 'tok-wave3-live',
        venue_id: venueId,
        table_number: 1,
        kind: 'tablet',
      }));
    }, { targetOrigin: origin, venueId: VENUE });

    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || !url.pathname.startsWith('/api/')) return route.continue();
      const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
      if (path === '/dealer/tablet-data') {
        const rawTable = url.searchParams.get('table');
        if (!rawTable || !Number.isInteger(Number(rawTable)) || Number(rawTable) < 1) {
          return route.fulfill({
            status: 400,
            json: { success: false, error: { code: 'VALIDATION_ERROR', message: 'Table Parameter Is Required' } },
          });
        }
        if (revoked) {
          return route.fulfill({
            status: 401,
            json: { success: false, code: 'device_revoked', revoked: true, error: { code: 'DEVICE_CREDENTIAL_REVOKED', message: 'This Tablet Was Revoked' } },
          });
        }
        return route.fulfill({
          status: 200,
          json: {
            success: true,
            data: {
              table: { id: 't1', table_number: 1, table_name: 'Table 1', max_seats: 9, status: 'in_use', mode: 'cash' },
              game: { id: 'g1', game_type: 'NLH', stakes: '1/3', status: 'running', max_players: 9 },
              players: [],
              seats: [],
              sessions: [],
              ping_requested_at: pingTimestamp,
              active_directives: directives,
            },
          },
        });
      }
      if (path === '/floor/directives' && req.method() === 'PATCH') {
        ackCalled = true;
        directives = [];
        return route.fulfill({ status: 200, json: { success: true, data: { acknowledged: true } } });
      }
      return route.fulfill({ status: 200, json: { success: true, data: {} } });
    });

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/commander/tablet/1');

    await expect(page.getByText(/Identify This Tablet/i).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole('button', { name: /Dismiss Ping/i }).first().click();
    pingTimestamp = null;

    await expect(page.getByText(/Hold Seat 4 - Player At Cage/i).first()).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /Got It/i }).first().click();
    await expect.poll(() => ackCalled, { timeout: 10_000 }).toBe(true);

    // Trigger revoked credential on next poll/reload
    revoked = true;
    await page.reload();
    await expect(page.getByText(/Revoked Or Reassigned/i).first()).toBeVisible({ timeout: 25_000 });
  });
});
