import { test, expect, type BrowserContext, type Page } from '@playwright/test';

// Table Tablets QR Scan-In, Cage-To-Tablet Auto-Seating, Dealer One-Tap Verify,
// Fleet 1-Second Tick Stability & Cross-Table Move E2E Suite (2026-12-13)
//
// Covers the complete end-to-end table tablet & tournament verification workflow:
//   1. Cage Registration -> Tournament Table Tablet Auto-Add -> Dealer One-Tap Verify
//      on BOTH /commander/tablet/4 and /commander/dealer/4
//   2. Dealer Scans Player QR on Tournament Table (/commander/tablet/4) -> Registered,
//      Seated & Active with starting chips
//   3. Dealer Scans Player QR on Cash Table (/commander/tablet/2) -> Seated & Active
//      cash session
//   4. Table Tablets Fleet (/commander/table-tablets) 1-second tick stability on
//      TableDirectiveModal, unverified player Verify action, and cross-table move
//      sending expected_seat: { table, seat }
//   5. TD Players & TD Tables Pending Verify indicators and one-tap Verify Seat

test.use({ serviceWorkers: 'block', video: 'off' });

const VENUE = 990042;
const TOURNAMENT_ID = '44444444-4444-4444-8444-444444444404';
const ENTRY_CAGE_ID = '55555555-5555-4555-8555-555555555503';
const ENTRY_SCAN_ID = '55555555-5555-4555-8555-555555555505';
const TABLE_4_ID = '11111111-1111-4111-8111-111111111104';
const TABLE_5_ID = '11111111-1111-4111-8111-111111111105';
const TABLE_2_ID = '11111111-1111-4111-8111-111111111102';
const CASH_GAME_2_ID = '22222222-2222-4222-8222-222222222202';

type MockTournamentPlayer = {
  id: string;
  entry_id: string;
  tournament_id: string;
  user_id: string | null;
  player_name: string;
  table_number: number;
  seat_number: number;
  current_chips: number;
  is_tournament_player: boolean;
  status: string;
  verified: boolean;
  verified_at: string | null;
  pending_verification: boolean;
  metadata: { verified_at: string | null };
};

type MockCashPlayer = {
  id: string;
  session_id: string;
  player_name: string;
  member_id: string;
  member_number: string;
  seat_number: number;
  status: string;
  session_status: string;
  time_remaining: number;
  time_balance_minutes: number;
  has_time_clock: boolean;
  membership_required: boolean;
  membership_check_status: 'checked' | 'unavailable';
  membership_valid: boolean;
  membership_status: string;
  membership_tier: string;
};

function makeCagePlayer(verified = false): MockTournamentPlayer {
  const verifiedAt = verified ? new Date().toISOString() : null;
  return {
    id: ENTRY_CAGE_ID,
    entry_id: ENTRY_CAGE_ID,
    tournament_id: TOURNAMENT_ID,
    user_id: null,
    player_name: 'Dana Cage',
    table_number: 4,
    seat_number: 3,
    current_chips: 25000,
    is_tournament_player: true,
    status: verified ? 'active' : 'seated',
    verified,
    verified_at: verifiedAt,
    pending_verification: !verified,
    metadata: { verified_at: verifiedAt },
  };
}

async function setupTabletRoom(context: BrowserContext, baseURL: string | undefined) {
  const origin = new URL(baseURL!).origin;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
    throw new Error('Synthetic tablet QR & verify fixtures require a local server.');
  }

  const now = new Date().toISOString();
  const tournament = {
    id: TOURNAMENT_ID,
    venue_id: VENUE,
    name: 'Evening Deepstack',
    status: 'running',
    buyin_amount: 150,
    buyin_fee: 30,
    starting_chips: 25000,
    current_level: 0,
    blind_structure: [
      { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration: 20 },
      { level: 2, small_blind: 200, big_blind: 400, ante: 400, duration: 20 },
    ],
    settings: { clock_preset_id: 'navy' },
  };

  const state = {
    tabletOps: {} as {table_background?: string; table_theme?: string},
    t4Players: [makeCagePlayer(false)] as MockTournamentPlayer[],
    t5Players: [] as MockTournamentPlayer[],
    t2Players: [] as MockCashPlayer[],
    verifyCalls: [] as Array<{ entryId: string; body: Record<string, unknown> }>,
    scanInCalls: [] as Array<Record<string, unknown>>,
    moveCalls: [] as Array<Record<string, unknown>>,
    scanRefusal: '',
  };

  await context.routeWebSocket('**/*', (ws) => ws.close());
  await context.addInitScript(({ targetOrigin, venueId }) => {
    if (location.origin !== targetOrigin) return;
    const exp = new Date(Date.now() + 864e5).toISOString();
    const venue = { id: venueId, name: 'Commander Verify Club', timezone: 'America/Chicago' };
    localStorage.setItem('commander_venue', JSON.stringify(venue));
    localStorage.setItem(
      'commander_staff',
      JSON.stringify({
        id: 'verify-floor-lead',
        user_id: 'verify-floor-lead',
        role: 'owner',
        venue_id: venueId,
        venue_name: venue.name,
        display_name: 'Floor Lead',
        auth_type: 'pin',
        pin_verified: true,
        sig: 'synthetic-tablet-verify',
        session_ts: Date.now(),
        expires_at: exp,
      })
    );
    localStorage.setItem('commander_subscription', JSON.stringify({ venue_id: venueId, status: 'active', tier: 'enterprise' }));
    localStorage.setItem('commander_td_auto_print_ticket', 'false');
    localStorage.setItem(
      'commander_device_credentials_v1',
      JSON.stringify({
        [`${venueId}:4`]: { token: 'tok-table-4-live', expires_at: exp },
        [`${venueId}:5`]: { token: 'tok-table-5-live', expires_at: exp },
        [`${venueId}:2`]: { token: 'tok-table-2-live', expires_at: exp },
      })
    );
    localStorage.setItem(
      'commander_device_token',
      JSON.stringify({ token: 'tok-table-4-live', venue_id: venueId, table_number: 4, kind: 'tablet' })
    );
  }, { targetOrigin: origin, venueId: VENUE });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.origin !== origin) return route.fulfill({ headers, json: {} });
    if (!url.pathname.startsWith('/api/')) return route.continue();

    const path = url.pathname.replace(/^\/api(?:\/commander)?/, '');
    const method = req.method();
    const ok = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        headers,
        json: {
          success: true,
          data,
        },
      });

    // POST /api/commander/tournaments/{tid}/entries/{eid}/verify
    const verifyMatch = path.match(/^\/tournaments\/([^/]+)\/entries\/([^/]+)\/verify$/);
    if (method === 'POST' && verifyMatch) {
      const entryId = decodeURIComponent(verifyMatch[2]);
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      state.verifyCalls.push({ entryId, body });

      const stamp = new Date().toISOString();
      const target = [...state.t4Players, ...state.t5Players].find((p) => p.entry_id === entryId);
      if (target) {
        target.status = 'active';
        target.verified = true;
        target.verified_at = stamp;
        target.pending_verification = false;
        target.metadata = { verified_at: stamp };
      }
      return ok({
        entry: target || { id: entryId, entry_id: entryId, status: 'active' },
        verified: true,
        status: 'active',
        verified_at: stamp,
        pending_verification: false,
      });
    }

    // POST /api/commander/dealer/player-scan-in
    if (method === 'POST' && path === '/dealer/player-scan-in') {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      state.scanInCalls.push(body);
      if (state.scanRefusal) {
        return route.fulfill({ status: 409, headers, json: { success: false, error: { code: 'TICKET_OTHER_TOURNAMENT', message: state.scanRefusal } } });
      }
      const tNum = Number(body.table_number);
      const sNum = Number(body.seat_number) || (tNum === 4 ? 5 : 1);
      const stamp = new Date().toISOString();

      if (tNum === 4) {
        const scanned: MockTournamentPlayer = {
          id: ENTRY_SCAN_ID,
          entry_id: ENTRY_SCAN_ID,
          tournament_id: TOURNAMENT_ID,
          user_id: null,
          player_name: 'Morgan Scan',
          table_number: 4,
          seat_number: sNum,
          current_chips: 25000,
          is_tournament_player: true,
          status: 'active',
          verified: true,
          verified_at: stamp,
          pending_verification: false,
          metadata: { verified_at: stamp },
        };
        state.t4Players = [...state.t4Players.filter((p) => p.seat_number !== sNum), scanned];
        return ok({
          mode: 'tournament',
          entry: scanned,
          player_name: scanned.player_name,
          table_number: 4,
          seat_number: sNum,
          current_chips: 25000,
          starting_chips: 25000,
          status: 'active',
          verified: true,
          verified_at: stamp,
          pending_verification: false,
        });
      }

      const cashPlayer: MockCashPlayer = {
        id: 'sess-cash-scan-1',
        session_id: 'sess-cash-scan-1',
        player_name: 'Taylor Cash',
        member_id: 'mem-cash-1',
        member_number: 'M2001',
        seat_number: sNum,
        status: 'active',
        session_status: 'active',
        time_remaining: 7200,
        time_balance_minutes: 120,
        has_time_clock: true,
        membership_required: true,
        membership_check_status: 'checked',
        membership_valid: true,
        membership_status: 'active',
        membership_tier: 'gold',
      };
      state.t2Players = [...state.t2Players.filter((p) => p.seat_number !== sNum), cashPlayer];
      return ok({
        mode: 'cash',
        session: cashPlayer,
        session_id: cashPlayer.session_id,
        player_name: cashPlayer.player_name,
        table_number: tNum || 2,
        seat_number: sNum,
        time_remaining: 7200,
        time_balance_minutes: 120,
        status: 'active',
      });
    }

    // Optional member scan lookup before seating
    if (method === 'POST' && path === '/members/scan') {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      const code = String(body.qr_code || '');
      const isTourn = /TOURN/i.test(code);
      return ok({
        member: {
          id: isTourn ? 'mem-tourn-5' : 'mem-cash-1',
          first_name: isTourn ? 'Morgan' : 'Taylor',
          last_name: isTourn ? 'Scan' : 'Cash',
          player_name: isTourn ? 'Morgan Scan' : 'Taylor Cash',
          member_number: isTourn ? 'M4005' : 'M2001',
          qr_code: code || 'CMD-TEST-QR',
          membership_status: 'active',
          membership_tier: 'gold',
          time_balance_minutes: 120,
        },
        membership_active: true,
        time_balance_minutes: 120,
      });
    }

    // POST /api/commander/tournaments/{tid}/move-player
    if (method === 'POST' && path === `/tournaments/${TOURNAMENT_ID}/move-player`) {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      state.moveCalls.push(body);
      const entryId = String(body.entry_id || '');
      const toTable = Number(body.to_table);
      const toSeat = Number(body.to_seat);
      const idx = state.t4Players.findIndex((p) => p.entry_id === entryId);
      let fromTable = 4;
      let fromSeat = 3;
      if (idx >= 0) {
        const [moved] = state.t4Players.splice(idx, 1);
        fromTable = moved.table_number;
        fromSeat = moved.seat_number;
        moved.table_number = toTable;
        moved.seat_number = toSeat;
        if (toTable === 5) state.t5Players.push(moved);
        else state.t4Players.push(moved);
      }
      return ok({
        move: { from_table: fromTable, from_seat: fromSeat, to_table: toTable, to_seat: toSeat },
      });
    }

    // GET /api/commander/dealer/tablet-data
    if (method === 'GET' && path === '/dealer/tablet-data') {
      const rawTable = url.searchParams.get('table');
      if (!rawTable || !Number.isInteger(Number(rawTable)) || Number(rawTable) < 1) {
        return route.fulfill({
          status: 400,
          headers,
          json: { success: false, error: { code: 'VALIDATION_ERROR', message: 'Table Parameter Is Required' } },
        });
      }
      const tNum = Number(rawTable);
      if (tNum === 2) {
        return ok({
          venue_name: 'Commander Verify Club',
          access: 'device',
          paired: true,
          table: {
            id: TABLE_2_ID,
            venue_id: VENUE,
            table_number: 2,
            table_name: 'Table 2',
            max_seats: 9,
            status: 'in_use',
            mode: 'cash',
            table_purpose: 'cash',
            game_type: 'NLH',
            stakes: '1/3',
          },
          game: { id: CASH_GAME_2_ID, game_type: 'NLH', stakes: '1/3', status: 'running', max_players: 9 },
          players: state.t2Players,
          seats: state.t2Players,
          sessions: state.t2Players,
          dealer: { id: 'd-2', name: 'Jordan Dealer', started_at: now },
          promotions: [],
          announcements: [],
          high_hand: null,
          waitlist_count: 0,
          ping_requested_at: null,
          active_directives: [],
        });
      }

      const players = tNum === 5 ? state.t5Players : state.t4Players;
      return ok({
        tablet_ops: state.tabletOps,
        venue_name: 'Commander Verify Club',
        access: 'device',
        paired: true,
        table: {
          id: tNum === 5 ? TABLE_5_ID : TABLE_4_ID,
          venue_id: VENUE,
          table_number: tNum,
          table_name: `Table ${tNum}`,
          max_seats: 9,
          status: 'in_use',
          mode: 'tournament',
          table_purpose: 'tournament',
          tournament_id: TOURNAMENT_ID,
          game_type: 'NLH',
        },
        tournament,
        players,
        seats: players,
        dealer: { id: 'd-1', name: 'Casey Dealer', started_at: now },
        promotions: [],
        announcements: [],
        high_hand: null,
        waitlist_count: 0,
        ping_requested_at: null,
        active_directives: [],
      });
    }

    // GET /api/commander/tables/by-number
    if (method === 'GET' && path === '/tables/by-number') {
      const tNum = Number(url.searchParams.get('tableNumber') || '4');
      if (tNum === 2) {
        return ok({
          id: TABLE_2_ID,
          venue_id: VENUE,
          table_number: 2,
          table_name: 'Table 2',
          max_seats: 9,
          status: 'in_use',
          mode: 'cash',
          table_purpose: 'cash',
          game_type: 'NLH',
          stakes: '1/3',
          hands_dealt: 8,
        });
      }
      return ok({
        id: TABLE_4_ID,
        venue_id: VENUE,
        table_number: tNum,
        table_name: `Table ${tNum}`,
        max_seats: 9,
        status: 'in_use',
        mode: 'tournament',
        table_purpose: 'tournament',
        tournament_id: TOURNAMENT_ID,
        tournament,
        game_type: 'NLH',
        hands_dealt: 14,
      });
    }

    // GET /api/commander/tables
    if (method === 'GET' && path === '/tables') {
      const cashGame = {
        id: CASH_GAME_2_ID,
        venue_id: VENUE,
        table_id: TABLE_2_ID,
        game_type: 'NLH',
        stakes: '1/3',
        status: 'running',
        current_players: state.t2Players.length,
        max_players: 9,
      };
      return ok({
        tables: [
          {
            id: TABLE_4_ID,
            venue_id: VENUE,
            table_number: 4,
            table_name: 'Table 4',
            max_seats: 9,
            status: 'in_use',
            mode: 'tournament',
            table_purpose: 'tournament',
            tournament_id: TOURNAMENT_ID,
            tournament,
            game_type: 'NLH',
          },
          {
            id: TABLE_5_ID,
            venue_id: VENUE,
            table_number: 5,
            table_name: 'Table 5',
            max_seats: 9,
            status: 'in_use',
            mode: 'tournament',
            table_purpose: 'tournament',
            tournament_id: TOURNAMENT_ID,
            tournament,
            game_type: 'NLH',
          },
          {
            id: TABLE_2_ID,
            venue_id: VENUE,
            table_number: 2,
            table_name: 'Table 2',
            max_seats: 9,
            status: 'in_use',
            mode: 'cash',
            table_purpose: 'cash',
            game_type: 'NLH',
            stakes: '1/3',
            commander_games: [cashGame],
          },
        ],
        games: [cashGame],
      });
    }

    // GET /api/commander/tournaments/{tid}/floor-view
    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/floor-view`) {
      const entries = [...state.t4Players, ...state.t5Players];
      return ok({
        server_now_ms: Date.now(),
        tournament,
        clock: {
          current_level: 0,
          display_level: 1,
          current_blinds: { small_blind: 100, big_blind: 200, ante: 200, is_break: false },
          next_blinds: { small_blind: 200, big_blind: 400, ante: 400 },
          clock_state: { status: 'running', remaining_seconds: 900 },
        },
        stats: {
          total_entries: entries.length,
          players_remaining: entries.length,
          average_stack: 25000,
          late_reg_open: true,
        },
        alerts: {},
        tables: [
          {
            table_number: 4,
            max_seats: 9,
            player_count: state.t4Players.length,
            available_seats: 9 - state.t4Players.length,
            color: 'green',
            players: state.t4Players,
          },
          {
            table_number: 5,
            max_seats: 9,
            player_count: state.t5Players.length,
            available_seats: 9 - state.t5Players.length,
            color: 'green',
            players: state.t5Players,
          },
        ],
        entries,
        entries_page: {
          offset: 0,
          returned: entries.length,
          total: entries.length,
          has_more: false,
          next_offset: null,
        },
        alternates: [],
        eliminated: [],
      });
    }

    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/clock`) {
      return ok({
        tournament,
        currentBlind: { level: 1, smallBlind: 100, bigBlind: 200, ante: 200, isBreak: false },
        clock: { timeRemaining: 900, isRunning: true, isPaused: false },
      });
    }
    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/hand-for-hand`) {
      return ok({ active: false, completed_tables: [] });
    }
    if (method === 'GET' && path === `/tournaments/${TOURNAMENT_ID}/auto-break`) {
      return ok({ should_break: false });
    }
    if (method === 'GET' && path === '/dealer/current') {
      return ok({ dealer: { id: 'd-1', name: 'Casey Dealer', started_at: now } });
    }
    if (method === 'GET' && path === '/dealer/sessions') {
      return route.fulfill({ headers, json: { success: true, data: state.t2Players } });
    }
    if (method === 'GET' && path === '/dealer/sessions-batch') {
      return ok({ '2': state.t2Players });
    }
    if (method === 'GET' && path === '/dealers/rotations') {
      return ok({ rotations: [] });
    }
    if (method === 'GET' && path === '/displays/status') {
      return route.fulfill({ headers, json: { success: true, data: [] } });
    }
    if (method === 'GET' && path === '/floor/directives') {
      return ok({ active: [], recent: [] });
    }
    if (method === 'GET' && path === '/player/table-concierge') {
      return ok({ requests: [], pending_count: 0 });
    }
    if (method === 'GET' && path === '/settings') {
      return ok({ venue_id: VENUE, security_gate_enabled: false, venue_profile: { id: VENUE, name: 'Commander Verify Club' } });
    }

    return ok({});
  });

  return state;
}

async function clickTabletSeat(page: Page, seatNumber: number) {
  const explicit = page
    .locator(
      `[data-seat="${seatNumber}"], [data-testid="tablet-seat-${seatNumber}"], [aria-label*="Seat ${seatNumber}"]`
    )
    .first();
  if (await explicit.isVisible({ timeout: 2000 }).catch(() => false)) {
    await explicit.click();
    return;
  }
  const badge = page
    .locator('.ca-seat')
    .filter({ has: page.locator('.ca-seat__avatar', { hasText: new RegExp(`^${seatNumber}$`) }) })
    .first();
  await expect(badge, `Seat ${seatNumber} badge should be visible`).toBeVisible({ timeout: 20_000 });
  await badge.click();
}

async function submitQrScanInModal(page: Page, qrCode: string) {
  const input = page
    .locator('input[placeholder*="QR" i], input[placeholder*="Member" i], input[placeholder*="Card" i], input[placeholder*="Code" i]')
    .last();
  await expect(input, 'QR scan modal input should be visible').toBeVisible({ timeout: 15_000 });
  await input.fill(qrCode);

  // A whole card code submits itself on the tablet; Enter covers a screen that waits.
  await input.press('Enter', { timeout: 1500 }).catch(() => {});

  // If the modal runs a 2-step lookup -> confirm seat preview, tap the confirm CTA too
  const confirmSeatBtn = page.getByRole('button', { name: /Seat At S\d+|Confirm Seat|Seat & Register/i }).first();
  if (await confirmSeatBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
    await confirmSeatBtn.click();
  }
}

test.describe('Table Tablets QR Scan-In & Tournament Dealer Verification', () => {
  test('1. Cage registration auto-adds to tournament table tablet and dealer verifies in one tap on /tablet/4 and /dealer/4', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = await setupTabletRoom(context, baseURL);
    await page.setViewportSize({ width: 1024, height: 768 });

    // A. /commander/tablet/4
    await page.goto('/commander/tablet/4');
    await expect(page.getByText(/Dana Cage/i).first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText(/Pending Verify/i).first()).toBeVisible({ timeout: 10_000 });

    let tabletVerifyBtn = page.getByRole('button', { name: /^Verify (?!Roster|Player$)/i }).first();
    if (!(await tabletVerifyBtn.isVisible({ timeout: 2000 }).catch(() => false))) {
      await page.getByText(/Dana Cage/i).first().click();
      tabletVerifyBtn = page.getByRole('button', { name: /^Verify (?!Roster|Player$)/i }).first();
    }
    await expect(tabletVerifyBtn, 'Verify button should be visible on /commander/tablet/4').toBeVisible({ timeout: 10_000 });
    await tabletVerifyBtn.click();

    await expect.poll(() => state.verifyCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.verifyCalls[0].entryId).toBe(ENTRY_CAGE_ID);
    expect(state.verifyCalls[0].body).toMatchObject({ table_number: 4, seat_number: 3 });
    await expect(page.getByText(/Pending Verify/i)).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByText(/Dana Cage/i).first()).toBeVisible();

    // B. Reset player to unverified and verify identical one-tap flow on /commander/dealer/4
    state.t4Players = [makeCagePlayer(false)];
    state.verifyCalls = [];

    await page.goto('/commander/dealer/4');
    await expect(page.getByText(/Dana Cage/i).first()).toBeVisible({ timeout: 25_000 });
    await expect(page.getByText(/Pending Verify/i).first()).toBeVisible({ timeout: 10_000 });

    let dealerVerifyBtn = page.getByRole('button', { name: /^Verify (?!Roster|Player$)/i }).first();
    if (!(await dealerVerifyBtn.isVisible({ timeout: 2000 }).catch(() => false))) {
      await page.getByRole('button', { name: /Seat 3 - Dana Cage/i }).first().click();
      dealerVerifyBtn = page.getByRole('button', { name: /^Verify (?!Roster|Player$)/i }).first();
    }
    await expect(dealerVerifyBtn, 'Verify button should be visible on /commander/dealer/4').toBeVisible({ timeout: 10_000 });
    await dealerVerifyBtn.click();

    await expect.poll(() => state.verifyCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.verifyCalls[0].entryId).toBe(ENTRY_CAGE_ID);
    expect(state.verifyCalls[0].body).toMatchObject({ table_number: 4, seat_number: 3 });
    await expect(page.getByText(/Pending Verify/i)).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByText(/Dana Cage/i).first()).toBeVisible();
  });

  test('2. Dealer scans player QR on tournament table /tablet/4 -> verified & active, with no seat to pick', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = await setupTabletRoom(context, baseURL);
    // Start with Dana already verified so we assert Morgan Scan has no Pending Verify badge
    state.t4Players = [makeCagePlayer(true)];
    await page.setViewportSize({ width: 1024, height: 768 });

    await page.goto('/commander/tablet/4');
    await expect(page.getByText(/Evening Deepstack/i).first()).toBeVisible({ timeout: 25_000 });

    await page.getByRole('button', { name: 'Verify Player', exact: true }).click();
    await submitQrScanInModal(page, 'CMD-TOURN-QR-005');

    await expect.poll(() => state.scanInCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.scanInCalls[0]).toMatchObject({
      qr_code: 'CMD-TOURN-QR-005',
      table_number: 4,
    });
    expect(state.scanInCalls[0].seat_number ?? null).toBeNull();

    await expect(page.getByText(/Morgan Scan/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/25,000|25K/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Pending Verify/i)).toHaveCount(0);
  });

  test('3. Dealer scans player QR on cash table /tablet/2 -> seated with active cash session', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = await setupTabletRoom(context, baseURL);
    await page.setViewportSize({ width: 1024, height: 768 });

    await page.goto('/commander/tablet/2');
    await expect(page.getByText(/Table 2/i).first()).toBeVisible({ timeout: 25_000 });

    await clickTabletSeat(page, 1);
    await submitQrScanInModal(page, 'CMD-CASH-QR-001');

    await expect.poll(() => state.scanInCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.scanInCalls[0]).toMatchObject({
      qr_code: 'CMD-CASH-QR-001',
      table_number: 2,
      seat_number: 1,
    });

    await expect(page.getByText(/Taylor Cash/i).first()).toBeVisible({ timeout: 10_000 });
    // Active cash session countdown (2:00:00 / 1:59:xx) renders on the seat badge
    await expect(page.getByText(/\b[12]:\d{2}:\d{2}\b/).first()).toBeVisible({ timeout: 10_000 });
  });

  test('4. Table Tablets fleet survives 1-second ticks in TableDirectiveModal, exposes Verify action, and sends expected_seat on cross-table move', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = await setupTabletRoom(context, baseURL);
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.goto('/commander/table-tablets');
    await expect(page.getByRole('button', { name: /Send Directive/i }).first()).toBeVisible({ timeout: 25_000 });

    // 1. Open TableDirectiveModal, type a message, wait 2.2s (2+ full 1-second ticks), verify input is NOT wiped
    await page.getByRole('button', { name: /Send Directive/i }).first().click();
    const directiveInput = page.locator('#directive-message-input');
    await expect(directiveInput).toBeVisible({ timeout: 10_000 });
    const typedText = 'Hold Table 4 Seat 3 For Cage Arrival';
    await directiveInput.fill(typedText);
    await page.waitForTimeout(2200);
    await expect(directiveInput).toHaveValue(typedText);
    await page.getByRole('button', { name: /Close Directive Modal|Cancel/i }).first().click();
    await expect(directiveInput).toBeHidden({ timeout: 5_000 });

    // 2. Open Table 4 fullscreen -> wait for lazy-loaded FullscreenTableChrome -> click unverified player Dana Cage -> verify Verify action exists
    // Opening a table fullscreen unmounts the underlying CommanderLayout fleet grid so ONLY the Table Tablet screen renders.
    await page.getByText(/Table 4/i).first().click();
    await expect(page.getByRole('button', { name: /Close Fullscreen/i })).toBeVisible({ timeout: 10_000 });
    const danaSeats = page.locator('.ca-seat').filter({ hasText: /Dana Cage/i });
    await expect(danaSeats).toHaveCount(1, { timeout: 10_000 });
    await danaSeats.last().getByText(/Dana Cage/i).click();

    await expect(page.getByRole('button', { name: /\bVerify\b/i }).first()).toBeVisible({ timeout: 10_000 });

    // 3. Cross-table move from Table 4 Seat 3 -> Table 5 Seat 2 must send expected_seat: { table: 4, seat: 3 }
    await page.getByRole('button', { name: /Move To Another Table/i }).click();
    const table5Picker = page
      .locator('div')
      .filter({ has: page.getByText(/^Table 5$/) })
      .filter({ has: page.getByRole('button', { name: /^S2$/ }) })
      .last();
    await expect(table5Picker).toBeVisible({ timeout: 10_000 });
    await table5Picker.getByRole('button', { name: /^S2$/ }).click();

    await expect.poll(() => state.moveCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.moveCalls[0]).toMatchObject({
      entry_id: ENTRY_CAGE_ID,
      to_table: 5,
      to_seat: 2,
      expected_seat: { table: 4, seat: 3 },
    });
  });

  test('5. TD Tables & TD Players display Pending Verify indicators and support one-tap Verify Seat', async ({
    page,
    context,
    baseURL,
  }) => {
    const state = await setupTabletRoom(context, baseURL);
    await page.setViewportSize({ width: 1024, height: 768 });

    // A. TD Tables card & Table Detail Modal show Pending Verify count and pill
    await page.goto(`/commander/td/${TOURNAMENT_ID}/tables`);
    await expect(page.getByText(/1 Pending Verify/i).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole('button', { name: /Table.*4/i }).first().click();
    await expect(page.getByText(/Dana Cage/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Pending Verify/i).first()).toBeVisible({ timeout: 10_000 });

    // B. TD Players keeps unverified seated player in Active tab with Pending Verify pill and Verify Seat action
    await page.goto(`/commander/td/${TOURNAMENT_ID}/players`);
    await page.getByRole('button', { name: /^Active$/i }).click();
    const playerRow = page.getByRole('button', { name: /Dana Cage/i }).first();
    await expect(playerRow).toBeVisible({ timeout: 25_000 });
    await expect(playerRow.getByText(/Pending Verify/i)).toBeVisible();

    await playerRow.click();
    const verifySeatBtn = page.getByRole('button', { name: /^Verify Seat$/i });
    await expect(verifySeatBtn).toBeVisible({ timeout: 10_000 });
    await verifySeatBtn.click();

    await expect.poll(() => state.verifyCalls.length, { timeout: 10_000 }).toBe(1);
    expect(state.verifyCalls[0].entryId).toBe(ENTRY_CAGE_ID);
    expect(state.verifyCalls[0].body).toMatchObject({ table_number: 4, seat_number: 3 });
    await expect(page.getByRole('button', { name: /Dana Cage/i }).first().getByText(/^Verified$/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /Dana Cage/i }).first().getByText(/Pending Verify/i)).toHaveCount(0);
  });
});

test('a scanned seat slip checks its current assignment without disclosing a player identity', async ({ page, context }) => {
  const reference = `s1.fixture.${'a'.repeat(43)}`;
  const requests: { reference: unknown; allowed: boolean }[] = [];
  let access = false;
  let moved = false;
  const origin = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:3001').origin;
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort('blockedbyclient');
    if (url.pathname.endsWith('/tournaments/verify-seat-slip')) {
      requests.push({ reference: route.request().postDataJSON(), allowed: access });
      if (!access) return route.fulfill({ status: 401, json: { success: false } });
      return route.fulfill({
        json: {
          success: true,
          data: {
            status: moved ? 'superseded' : 'current',
            printed: { table: 12, seat: 3 },
            current: moved ? { table: 5, seat: 8 } : { table: 12, seat: 3 },
          },
        },
      });
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { success: true, data: {} } });
    return route.continue();
  });

  await page.goto(`/commander/verify-receipt#seat-slip=${reference}`);
  await expect(page.getByRole('link', { name: 'Sign In In A New Tab' })).toBeVisible();
  access = true;
  await page.getByRole('button', { name: 'Check Again' }).click();
  await expect(page.getByText('Current Seat Assignment', { exact: true })).toBeVisible();
  await expect(page.getByText('Current Table 12, Seat 3')).toBeVisible();

  moved = true;
  await page.getByRole('button', { name: 'Check Again' }).click();
  await expect(page.getByText('This Slip Has Been Superseded')).toBeVisible();
  await expect(page.getByText('Current Table 5, Seat 8')).toBeVisible();
  expect(requests.every((request) => JSON.stringify(request.reference) === JSON.stringify({ reference }))).toBe(true);
  expect(requests.filter((request) => !request.allowed).length).toBeGreaterThanOrEqual(1);
  expect(requests.filter((request) => request.allowed)).toHaveLength(2);
});

test('The dealer rail stays horizontal and player names stay below portraits in both orientations', async ({page, context, baseURL}) => {
  const state = await setupTabletRoom(context, baseURL);
  state.t4Players = Array.from({length: 9}, (_, i) => ({
    ...makeCagePlayer(true), seat_number: i + 1, player_name: 'Seatmate ' + (i + 1),
    id: 'entry-' + i, entry_id: 'entry-' + i,
  }));
  for (const route of ['table-tablets', 'tablet/4', 'dealer/4']) {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/commander/' + route);
    if (route === 'table-tablets') await page.getByText(/Table 4/i).first().click();
    const surface = page.locator(route === 'table-tablets' ? '.tt-viewport .tt-landscape' :
      route === 'tablet/4' ? '.tt-landscape' : '.tt-dealer-board');
    const seats = surface.locator('[data-seat]');
    await expect(seats).toHaveCount(9, { timeout: 20000 });
    await expect(surface.locator('.tt-art').first()).toBeVisible();
    await page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : undefined));
    for (const [width,height] of [[1024,768],[768,1024],[1280,800],[800,480]]) {
      await page.setViewportSize({width,height});
      await expect(surface).toBeVisible();
      const board = await surface.boundingBox();
      expect(board!.width).toBeGreaterThan(board!.height * 1.4);
      await expect.poll(() => seats.evaluateAll(els => els.every(el => {
        const img = el.querySelector<HTMLImageElement>('.tt-art');
        const label = el.querySelector('.ca-seat__name,.tt-dealer-name');
        if (!img?.naturalWidth || !label || !label.textContent?.includes('Seatmate')) return false;
        const a = img.getBoundingClientRect(), b = label.getBoundingClientRect();
        return a.width >= 20 && a.top >= 0 && b.bottom <= window.innerHeight && a.bottom <= b.top + 1 &&
          Math.abs(a.left + a.width / 2 - b.left - b.width / 2) < 3 &&
          el.contains(document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2));
      })), route + ' ' + width).toBe(true);
    }
  }
});

test('Each pending seat keeps its own avatar and Verify control on a short tablet', async ({ page, context, baseURL }) => {
  const state = await setupTabletRoom(context, baseURL);
  state.t4Players = Array.from({ length: 9 }, (_, i) => ({
    ...makeCagePlayer(false), seat_number: i + 1, player_name: 'Seatmate ' + (i + 1),
    id: 'pending-' + i, entry_id: 'pending-' + i,
  }));
  await page.setViewportSize({ width: 800, height: 480 });
  const themes = ['cobalt-edge', 'midnight-reserve', 'arena-command', 'emerald-club', 'arctic-steel'];
  const cases = ['tablet/4', 'dealer/4'].flatMap(route => themes.map(theme => ({ route, theme })));
  for (const { route, theme } of cases) {
    state.tabletOps = { table_theme: theme };
    await page.goto('/commander/' + route);
    await expect(page.locator('.tt-premium[data-tablet-theme="' + theme + '"]').first()).toBeVisible();
    const seats = page.locator('.tt-landscape [data-seat],.tt-dealer-seat');
    await expect(seats).toHaveCount(9, { timeout: 15000 });
    await expect.poll(() => seats.evaluateAll(els => els.every(seat => {
      const avatar = seat.querySelector('.tt-art');
      const verify = seat.querySelector('button[aria-label^="Verify "]');
      if (!avatar || !verify) return false;
      const center = (el: Element) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2);
      };
      return seat.contains(center(avatar)) && verify.contains(center(verify));
    })), route + ' ' + theme).toBe(true);
    const boxes = await seats.evaluateAll(els => els.map(seat => {
      const verify = seat.querySelector('button[aria-label^="Verify "]')!;
      const r = seat.getBoundingClientRect();
      const v = verify.getBoundingClientRect();
      return { seat: seat.getAttribute('data-seat'), left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        verify: { left: v.left, top: v.top, right: v.right, bottom: v.bottom, width: v.width, height: v.height } };
    }));
    for (const box of boxes) {
      expect(box.verify.width, 'Verify touch width ' + box.seat).toBeGreaterThanOrEqual(44);
      expect(box.verify.height, 'Verify touch height ' + box.seat).toBeGreaterThanOrEqual(44);
      expect(box.verify.top, 'Verify clears top ' + box.seat).toBeGreaterThanOrEqual(0);
      expect(box.verify.bottom, 'Verify clears bottom ' + box.seat).toBeLessThanOrEqual(480);
      for (const other of boxes) {
        if (box.seat === other.seat) continue;
        expect(Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
          Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1,
          route + ' seats overlap (' + theme + '): ' + box.seat + ' and ' + other.seat).toBe(false);
      }
    }
  }
});

test('Cash alerts separate plan expiry from card time and Call Clock targets the selected seat', async ({page, context, baseURL}) => {
  const state = await setupTabletRoom(context, baseURL);
  state.t2Players = [900, 300, 0, 3600].map((seconds, i) => ({
    session_id: 'session-' + i, id: 'cash-' + i, member_id: 'm-' + i, member_number: 'M' + i,
    player_name: 'Cash Player ' + (i + 1), seat_number: i + 1, status: 'active', session_status: 'active',
    time_remaining: seconds, time_balance_minutes: 10, membership_status: i === 3 ? 'expired' : 'active',
    has_time_clock: true, membership_required: true, membership_check_status: 'checked' as const, membership_valid: i !== 3,
    membership_tier: 'standard', membership_expired: i === 3,
  }));
  await page.setViewportSize({width: 1024, height: 768});
  for (const route of ['table-tablets', 'tablet/2', 'dealer/2']) {
    await page.goto('/commander/' + route);
    if (route === 'table-tablets') {
      await expect(page.getByRole('navigation', {name: 'Tablet Management'}).locator('svg')).toHaveCount(0);
      await page.getByText(/Table 2/i).first().click();
    }
    const alerts = page.getByRole('region', {name: 'Player Alerts'});
    await expect(alerts).toContainText('Membership Expired', {timeout: 10000});
    await expect(alerts.getByText('Membership Expired')).toHaveCount(1);
    await expect(alerts.locator('[data-urgent=true]')).toHaveCount(3);
    await expect(alerts).toContainText('Time Expired');
    await page.getByRole('button', {name: 'Call Clock', exact: true}).click();
    const dialog = page.getByRole('dialog', {name: 'Call Clock'});
    await dialog.getByLabel('Player').selectOption({index: 1});
    await dialog.getByLabel('Duration').selectOption('90');
    await dialog.getByRole('button', {name: 'Start Clock'}).click();
    await expect(dialog.getByRole('heading')).toHaveText('Seat 1 · Cash Player 1');
    await expect(dialog.getByRole('timer')).toContainText(/90|89/);
    await dialog.getByRole('button', {name: 'End Clock'}).click();
    await expect(dialog).toHaveCount(0);
  }
});

test('Full-screen and paired tables can switch clocks and save a break stack against the original count', async ({page, context, baseURL}) => {
  const state = await setupTabletRoom(context, baseURL);
  state.t4Players = [makeCagePlayer(true), {...makeCagePlayer(true), entry_id: ENTRY_SCAN_ID, seat_number: 7, player_name: 'Next Player'}];
  const writes: object[] = [];
  await page.route('**/entries/' + ENTRY_CAGE_ID + '/chips', async route => {
    writes.push(route.request().postDataJSON());
    await route.fulfill({json: {success: true, data: {entry_id: ENTRY_CAGE_ID, current_chips: 5000}}});
  });
  for (const route of ['table-tablets', 'tablet/4', 'dealer/4']) {
    await page.setViewportSize({width: 800, height: 480});
    await page.goto('/commander/' + route);
    if (route === 'table-tablets') await page.getByText(/Table 4/i).first().click();
    await page.getByRole('button', {name: 'Tournament Clock', exact: true}).click();
    const clock = page.locator('iframe[title="Tournament Clock"]');
    await expect(clock).toHaveAttribute('src', '/commander/tournaments/' + TOURNAMENT_ID + '/clock-display?view=dealer&muted=1');
    await expect(clock.contentFrame().locator('body')).toContainText(/Evening Deepstack/i, { timeout: 15000 });
    // A nested clock must never take native fullscreen away from the
    // tablet. That would hide the only way back to the live seats.
    await expect(clock).toHaveAttribute('allow', /fullscreen 'none'/);
    expect(await clock.evaluate(frame => frame === document.fullscreenElement)).toBe(false);
    const back = page.getByRole('button', {name: 'Back To Table'});
    const button = await back.boundingBox();
    expect(button!.y + button!.height).toBeLessThanOrEqual((await clock.boundingBox())!.y + 1);
    await back.click();
    if (route === 'dealer/4') continue;
    // Chromium disallows window resizing while the native kiosk is fullscreen.
    // Leave only the browser mode and keep the app's active table intact.
    await page.evaluate(async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
    });
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await page.setViewportSize({width: 1024, height: 768});
    await page.getByRole('button', {name: 'Update Stacks'}).click();
    const sheet = page.getByRole('dialog', {name: /Break Chip Count/});
    for (const key of ['Clear', '5', '000', 'Save & Next']) await sheet.getByRole('button', {name: key, exact: true}).click();
    await expect(sheet.getByText('Seat 7 · Next Player')).toBeVisible();
  }
  expect(writes).toEqual(Array(2).fill({chips: 5000, expected_chips: 25000}));
});

test('club tablet design defaults to Cobalt Edge and saves scoped theme and background selections', async ({page, context, baseURL}, testInfo) => {
  const state = await setupTabletRoom(context, baseURL);
  await page.setViewportSize({width: 1024, height: 768});
  let saved: any = {};
  const writes: object[] = [];
  await page.route('**/api/commander/settings*', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      writes.push(body);
      saved = {desk_customization:{tablet_ops:{
        ...saved.desk_customization?.tablet_ops,
        ...body.desk_customization.tablet_ops,
      }}};
    }
    await route.fulfill({json: {success:true, data:{venue_id:VENUE, ...saved}}});
  });
  await page.goto('/commander/table-tablets');
  const open = page.getByRole('button', { name:'Table Designs', exact:true });
  await open.click();
  const designs = page.getByRole('group', {name:'Table Tablet Design'});
  await expect(designs.getByRole('button')).toHaveCount(5);
  for (const name of ['Cobalt Edge', 'Midnight Reserve', 'Arena Command', 'Emerald Club', 'Arctic Steel']) {
    const option = designs.getByRole('button', {name, exact:true});
    await expect(option).toBeVisible();
    await expect(option.locator('.tt-preview-board [data-seat]')).toHaveCount(9);
    await expect(option.locator('.tt-preview-key')).toHaveCount(6);
    await expect(option.locator('.ca-seat--dealer .ca-seat__meta')).toBeVisible();
    await expect(option.locator('[data-seat] .ca-seat__meta:visible')).toHaveCount(9);
  }
  await expect(designs.getByRole('button', {name:'Cobalt Edge', exact:true})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tt-swatches button')).toHaveCount(10);
  await expect(page.locator('.tt-swatches [aria-pressed=true]')).toContainText('Black Diamond');
  await testInfo.attach('Table Designs picker at tablet size', {
    body: await page.screenshot({fullPage:true}), contentType:'image/png',
  });
  await page.getByRole('button', {name:'Emerald Baize'}).click();
  await page.getByRole('button', {name:'Save Background'}).click();
  await expect(page.locator('.tt-swatches')).toHaveCount(0);
  expect(saved).toEqual({desk_customization:{tablet_ops:{table_background:'emerald'}}});
  await page.reload();
  await page.getByText(/Table 4/i).first().click();
  await expect(page.locator('.tt-viewport')).toHaveCSS('background-image', /emerald\.webp/);
  for (const [route,selector] of [['tablet/4','.tt-felt-area'],['dealer/4','.tt-dealer-map']]) {
    state.tabletOps = {};
    await page.goto('/commander/' + route);
    await expect(page.locator('.tt-premium')).toHaveAttribute('data-tablet-theme', 'cobalt-edge');
    await expect(page.locator('[data-tablet-theme-art="cobalt-edge"]')).toBeVisible();
    // The legacy default background preference leaves the approved design's quiet room visible.
    await expect(page.locator(selector)).not.toHaveCSS('background-image', /black-diamond\.webp/);
    state.tabletOps = saved.desk_customization.tablet_ops;
    await page.reload();
    await expect(page.locator(selector)).toHaveCSS('background-image', /emerald\.webp/);
  }

  await page.goto('/commander/table-tablets');
  await open.click();
  await expect(page.locator('.tt-swatches [aria-pressed=true]')).toContainText('Emerald Baize');
  await designs.getByRole('button', {name:'Arctic Steel', exact:true}).click();
  const saveTheme = page.getByRole('button', {name:'Save Theme', exact:true});
  await expect(saveTheme).toBeEnabled();
  expect(writes).toHaveLength(1); // browsing designs must not change venue preferences
  // Scanner feedback keeps its own row and must not capture this control's click.
  const scannerStatus = page.getByTestId('commander-scanner-armed-pill');
  await expect(scannerStatus).toContainText('S740 Ready');
  await expect(scannerStatus).toHaveCSS('pointer-events', 'none');
  await testInfo.attach('Enabled Save Theme with scanner status', {
    body: await page.screenshot(), contentType:'image/png',
  });
  await saveTheme.click();
  await expect(page.locator('.tt-backgrounds').getByRole('status')).toHaveText('Table Design Saved');
  expect(writes).toEqual([
    {desk_customization:{tablet_ops:{table_background:'emerald'}}},
    {desk_customization:{tablet_ops:{table_theme:'arctic-steel'}}},
  ]);
  expect(saved).toEqual({desk_customization:{tablet_ops:{
    table_background:'emerald', table_theme:'arctic-steel',
  }}});
  state.tabletOps = saved.desk_customization.tablet_ops;
  await page.reload();
  await open.click();
  await expect(designs.getByRole('button', {name:'Arctic Steel', exact:true})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.tt-swatches [aria-pressed=true]')).toContainText('Emerald Baize');
  await page.locator('.tt-backgrounds').getByRole('button', {name:'Cancel', exact:true}).click();
  for (const [route,selector] of [['table-tablets','.tt-viewport'],['tablet/4','.tt-felt-area'],['dealer/4','.tt-dealer-map']]) {
    await page.goto('/commander/' + route);
    if (route === 'table-tablets') await page.getByText(/Table 4/i).first().click();
    const surface = page.locator(route === 'table-tablets' ? '.tt-fullscreen.tt-premium' : '.tt-premium');
    await expect(surface).toHaveAttribute('data-tablet-theme', 'arctic-steel');
    await expect(surface.locator('[data-tablet-theme-art="arctic-steel"]')).toBeVisible();
    await expect(surface.locator(selector)).toHaveCSS('background-image', /emerald\.webp/);
  }
});

test('background recovery checks the active club and confirms a lost save reply without a second write', async ({page, context, baseURL}) => {
  await setupTabletRoom(context, baseURL);
  let wrongClub = true;
  let writes = 0;
  let key = 'sapphire';
  await page.route('**/api/commander/settings*', async route => {
    if (route.request().method() === 'PUT') {
      writes++;
      key = route.request().postDataJSON().desk_customization.tablet_ops.table_background;
      return route.abort('connectionreset');
    }
    await route.fulfill({json: {success: true, data: {
      venue_id: wrongClub ? VENUE + 1 : VENUE, desk_customization: {tablet_ops: {table_background: key}},
    }}});
  });
  await page.goto('/commander/table-tablets');
  await page.getByRole('button', {name:'Table Designs', exact:true}).click();
  const panel = page.locator('.tt-backgrounds');
  await expect(panel.getByText('Could Not Load Club Background')).toBeVisible();
  await expect(panel.getByRole('button', {name:'Save Background'})).toBeDisabled();
  await expect(panel.getByRole('button', {name:'Save Theme'})).toBeDisabled();
  wrongClub = false;
  await panel.getByRole('button', {name:'Retry'}).click();
  await expect(panel.locator('.tt-swatches [aria-pressed=true]')).toContainText('Sapphire Stitch');
  await panel.getByRole('button', {name:'Emerald Baize'}).click();
  await panel.getByRole('button', {name:'Save Background'}).click();
  await expect(panel).toHaveCount(0);
  expect(writes).toBe(1);
  expect(key).toBe('emerald');
});

test('reusing a locked table number keeps the manager hidden until a same-club manager unlocks', async ({page, context, baseURL}) => {
  await setupTabletRoom(context, baseURL);
  await page.setViewportSize({width:1024, height:600});
  await page.addInitScript(venue => localStorage.setItem('tablet_locked_table', JSON.stringify({
    venue_id: venue, table_number: 4, id: 'retired-table-id',
  })), VENUE);
  let allowed = false;
  await page.route('**/api/commander/staff/verify-pin', route => route.fulfill({json:{
    success:true, data:{valid:true, staff:{role:allowed ? 'manager' : 'dealer', venue_id:VENUE}},
  }}));
  await page.goto('/commander/table-tablets');
  await expect(page.getByText('Table Is Unavailable In This Room')).toBeVisible();
  const picker = page.getByRole('button', {name:'Table Designs', exact:true});
  await expect(picker).toHaveCount(0);
  await expect(page.locator('.tt-viewport')).toHaveCount(0);
  await page.getByRole('button', {name:'Unlock', exact:true}).click();
  for (const key of ['1','2','3','4']) await page.getByRole('button', {name:key, exact:true}).click();
  const submit = page.getByRole('button', {name:'Unlock Tablet', exact:true});
  await submit.click();
  await expect(page.getByText('Owner, Manager, Or Admin PIN Required')).toBeVisible();
  // A pointer click auto-scrolls in Playwright. Real tablets must also let
  // a finger scroll the keypad while the page underneath remains locked.
  expect(await submit.evaluate(button => button.dispatchEvent(
    new Event('touchmove', { bubbles: true, cancelable: true })
  ))).toBe(true);
  await expect(picker).toHaveCount(0);
  allowed = true;
  await submit.click();
  await expect(picker).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tablet_locked_table'))).toBeNull();
});

// The + on an open cash seat opens the scan for that seat. An open tournament seat has
// no +: the cage sells it, and the dealer verifies who sat down by receipt or card
// (owner rulings 2026-12-22). A refusal stays in the window with its reason.
const RECEIPT = `TKT-V1.${VENUE}.${'4'.repeat(32)}.${'5'.repeat(32)}.${'A'.repeat(32)}`;
const REFUSAL = 'Lee Has Not Paid For This Tournament. Send Them To The Cage.';
for (const screen of [
  { name: 'the table list', path: (t: number) => '/commander/table-tablets', plus: (t: number, s: number) => `Table ${t} Seat ${s} Open - Scan A Player In`, open: true },
  { name: 'the dealer tablet', path: (t: number) => `/commander/dealer/${t}`, plus: (_t: number, s: number) => `Seat ${s} Open - Scan A Player In` },
  { name: 'the locked table tablet', path: (t: number) => `/commander/tablet/${t}`, plus: (_t: number, s: number) => `Seat ${s} Open - Scan Player QR` },
]) {
  test(`A cash + opens the scan on ${screen.name}`, async ({ page, context, baseURL }) => {
    await setupTabletRoom(context, baseURL);
    await page.goto(screen.path(2), { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: screen.plus(2, 6) }).first().click({ timeout: 20_000 });
    await expect(page.getByRole('textbox').filter({ visible: true }).last()).toBeVisible();
  });

  test(`A tournament seat cannot be filled from ${screen.name}; the dealer verifies by receipt`, async ({ page, context, baseURL }) => {
    const state = await setupTabletRoom(context, baseURL);
    state.scanRefusal = REFUSAL;
    await page.goto(screen.path(4), { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Dana C', { exact: false }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: screen.plus(4, 6) })).toHaveCount(0);
    await expect(page.getByText('Tap To Seat')).toHaveCount(0);
    if (screen.open) await page.getByText(/Table 4/i).first().click();
    await page.getByRole('button', { name: 'Verify Player', exact: true }).first().click();

    const code = page.getByRole('textbox').filter({ visible: true }).last();
    await code.fill(RECEIPT);
    await code.press('Enter');
    await expect(page.getByText(REFUSAL).first()).toBeVisible();
    await expect.poll(() => state.scanInCalls.length).toBe(1);
    expect(state.scanInCalls[0]).toMatchObject({ qr_code: RECEIPT, table_number: 4 });
    expect(state.scanInCalls[0].seat_number ?? null).toBeNull();

    state.scanRefusal = '';
    await code.fill(RECEIPT);
    await code.press('Enter');
    await expect(page.getByText('Morgan S', { exact: false }).first()).toBeVisible({ timeout: 10_000 });
    await page.screenshot({ path: `test-results/verify-${screen.path(4).split('/')[2]}.png` });
  });
}
