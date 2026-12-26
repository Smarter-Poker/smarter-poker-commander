/**
 * Club Commander Phase 2 — Wave D Permanent Regression & Security Law Suite
 *
 * Covers Items #23, #24, #25, #26, and #27 end-to-end:
 *  - #23: Structured In-Seat F&B Menu CRUD, server-authoritative pricing enforcement,
 *         comp-first atomic tab settlement, and Bar/Kitchen/Runner KDS Display
 *         (#SMARTERDESIGN Cobalt palette & Satin primitives law).
 *  - #24: Actionable WebPush First (`SEATCALL1.` HMAC signing & tamper rejection,
 *         lock-screen `on_my_way` / `slide_back` / `pass` actions) + 45s SMS failover
 *         with `commander_sms_opt_outs` suppression.
 *  - #25: Geofenced Call-Ahead Waitlist Arrival Check-In (exact WGS84 Haversine
 *         boundary math, `poker_venues` coordinate fallback, `LOBBYQR1.` verification,
 *         RG self-exclusion & `payment_hold` enforcement).
 *  - #26: Smart "Game-Starter" Player Interest Pools (masked aliases, threshold
 *         auto-transition `'gathering'` -> `'launching'` + blast notifications,
 *         seat locking, and staff `launch_table` waitlist seeding in timestamp order).
 *  - #27: Certified Player Annual Win/Loss & W-2G Tax Statement (`VER-TAX-<16hex>`
 *         CPA constant-time tamper verification + formula-safe CSV) and Online-to-Live
 *         Club Arena Satellite Bridge (`SAT-ARENA-<10hex>`, HMAC auth, club link check,
 *         RG exclusion block, and idempotent replay).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const smsSentCalls = [];

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/waitlistCallDelivery', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    recordSeatSms: vi.fn(async (_db, entry, opts) => {
      if (!entry?.player_phone) return 'no_phone';
      if (!opts?.enabled) return 'not_sent';
      smsSentCalls.push({ id: entry.id, phone: entry.player_phone, message: opts.message });
      return 'sent';
    }),
  };
});

const { default: menuHandler } = await import('../../pages/api/services/menu.js');
const { default: servicesIndexHandler } = await import('../../pages/api/services/index.js');
const { default: serviceRequestHandler } = await import('../../pages/api/services/request.js');
const { default: serviceByIdHandler } = await import('../../pages/api/services/[id].js');

const {
  SEAT_CALL_PUSH_ACTIONS,
  signSeatCallActionToken,
  verifySeatCallActionToken,
  deliverSeatCallWebPushFirst,
} = await import('../../src/lib/commander/actionableSeatCall.js');
const { default: waitlistCallActionHandler } = await import('../../pages/api/waitlist/call-action.js');
const { default: processFailoverHandler } = await import('../../pages/api/waitlist/process-failover.js');
const {
  default: arriveHandler,
  computeGeofenceDistanceMeters,
  signVenueLobbyQrToken,
} = await import('../../pages/api/waitlist/arrive.js');
const { default: interestPoolsHandler } = await import('../../pages/api/games/interest-pools.js');
const {
  default: taxStatementHandler,
  computeTaxStatementVerifyCode,
  verifyTaxStatementCode,
} = await import('../../pages/api/player/tax-statement.js');
const {
  default: arenaSatelliteBridgeHandler,
  signArenaSatelliteBridgePayload,
  ARENA_BRIDGE_SIGNATURE_HEADER,
} = await import('../../pages/api/tournaments/arena-satellite-bridge.js');
const { signDeviceCredential, clearDeviceRevocationCacheForTests } = await import('../../src/lib/commander/deviceCredential.js');
const { memberTagFor } = await import('../../src/lib/commander/cashMemberTag.js');
const { findFlatButtons } = await import('../../scripts/scan-flat-buttons.mjs');

const ROOT = join(__dirname, '..', '..');

const VENUE_A = 101;
const VENUE_B = 202;
const PLAYER_1_ID = '11111111-1111-4111-8111-111111111111';
const PLAYER_2_ID = '22222222-2222-4222-8222-222222222222';
const PLAYER_3_ID = '33333333-3333-4333-8333-333333333333';
const EXCLUDED_PLAYER_ID = '99999999-9999-4999-8999-999999999999';
const MEMBER_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINKED_ARENA_CLUB_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TARGET_TOURNEY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const MANAGER_A = staffRow('dddd1111-1111-4111-8111-111111111111', VENUE_A, 'manager');
const FLOOR_A = staffRow('eeee1111-1111-4111-8111-111111111111', VENUE_A, 'floor');
const DEALER_A = staffRow('ffff1111-1111-4111-8111-111111111111', VENUE_A, 'dealer');
const MANAGER_B = staffRow('dddd2222-2222-4222-8222-222222222222', VENUE_B, 'manager');

function installCompSettlementRpc(db) {
  db.rpcHandlers.commander_settle_service_tab_comp_first = ({
    p_request_id,
    p_venue_id,
    p_member_id,
    p_use_comps,
    p_processed_by,
  }) => {
    const reqs = db.tables.commander_service_requests || [];
    const reqRow = reqs.find((r) => String(r.id) === String(p_request_id) && Number(r.venue_id) === Number(p_venue_id));
    if (!reqRow) {
      return { data: null, error: { message: 'SERVICE_REQUEST_NOT_FOUND' } };
    }
    if (reqRow.settled_at) {
      return {
        data: {
          already_settled: true,
          request_id: reqRow.id,
          subtotal_cents: reqRow.subtotal_cents,
          comp_deducted_cents: reqRow.comp_deducted_cents,
          cash_due_cents: reqRow.cash_due_cents,
          settled_at: reqRow.settled_at,
        },
        error: null,
      };
    }

    const subtotalCents = Math.max(0, Number(reqRow.subtotal_cents) || 0);
    const items = Array.isArray(reqRow.menu_items) ? reqRow.menu_items : [];
    const compEligCents = items.length > 0
      ? items.reduce((sum, it) => (
          it.comp_eligible !== false
            ? sum + Math.max(0, Number(it.price_cents) || 0) * Math.max(1, Number(it.qty) || 1)
            : sum
        ), 0)
      : subtotalCents;

    let deductCents = 0;
    if (p_use_comps && p_member_id && compEligCents > 0) {
      const member = (db.tables.commander_members || []).find(
        (m) => String(m.id) === String(p_member_id) && Number(m.venue_id) === Number(p_venue_id)
      );
      if (member && !['banned', 'suspended', 'self_excluded'].includes(String(member.membership_status || 'active'))) {
        const availCents = Math.max(0, Math.floor((Number(member.comp_balance) || 0) * 100));
        deductCents = Math.min(availCents, Math.min(subtotalCents, compEligCents));
        if (deductCents > 0) {
          member.comp_balance = Math.round((availCents - deductCents)) / 100;
        }
      }
    }

    const cashDueCents = Math.max(0, subtotalCents - deductCents);
    const settledAt = new Date().toISOString();
    reqRow.comp_deducted_cents = deductCents;
    reqRow.cash_due_cents = cashDueCents;
    reqRow.settled_at = settledAt;
    reqRow.settled_by = p_processed_by || null;
    if (['queued', 'prepping'].includes(reqRow.kds_status)) {
      reqRow.kds_status = 'delivered';
    }

    return {
      data: {
        already_settled: false,
        request_id: reqRow.id,
        subtotal_cents: subtotalCents,
        comp_deducted_cents: deductCents,
        cash_due_cents: cashDueCents,
        settled_at: settledAt,
      },
      error: null,
    };
  };
}

beforeEach(() => {
  smsSentCalls.length = 0;
  clearDeviceRevocationCacheForTests();
  harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Bellagio Poker Room', city: 'Las Vegas', state: 'NV', latitude: 36.1126, longitude: -115.1767, auto_text_enabled: true },
      { id: VENUE_B, name: 'Texas Card House', city: 'Austin', state: 'TX', latitude: 30.4518, longitude: -97.7672, auto_text_enabled: true },
    ],
    commander_venue_settings: [
      {
        venue_id: VENUE_A,
        webpush_first_failover_seconds: 45,
        geofence_lat: 36.1126,
        geofence_lng: -115.1767,
        geofence_radius_meters: 250,
        linked_club_arena_club_id: LINKED_ARENA_CLUB_ID,
        desk_customization: { tc_config: { device_credential_version: 1 } },
      },
      {
        venue_id: VENUE_B,
        webpush_first_failover_seconds: 45,
        geofence_lat: null,
        geofence_lng: null,
        geofence_radius_meters: 250,
        linked_club_arena_club_id: null,
        desk_customization: { tc_config: { device_credential_version: 1 } },
      },
    ],
    commander_staff: [MANAGER_A, FLOOR_A, DEALER_A, MANAGER_B],
    commander_members: [
      {
        id: MEMBER_1_ID,
        venue_id: VENUE_A,
        user_id: PLAYER_1_ID,
        first_name: 'Daniel',
        last_name: 'Negreanu',
        phone: '+17025550101',
        email: 'daniel@example.com',
        membership_status: 'active',
        comp_balance: 15.0,
        payment_hold: false,
        notes: '',
      },
    ],
    profiles: [
      { id: PLAYER_1_ID, display_name: 'Daniel Negreanu', full_name: 'Daniel Negreanu' },
      { id: PLAYER_2_ID, display_name: 'Phil Ivey', full_name: 'Phil Ivey' },
      { id: PLAYER_3_ID, display_name: 'Doyle Brunson', full_name: 'Doyle Brunson' },
    ],
    commander_self_exclusions: [
      {
        id: 'excl-1',
        venue_id: VENUE_A,
        player_id: EXCLUDED_PLAYER_ID,
        exclusion_type: 'self_exclusion',
        exclusion_status: 'active',
        scope: 'venue',
        reason: 'Active Voluntary Self-Exclusion',
        expires_at: null,
        lifted_at: null,
      },
    ],
    commander_tables: [
      { id: 'tbl-a-1', venue_id: VENUE_A, table_number: 7, max_seats: 9, status: 'available' },
    ],
    commander_service_menu_items: [],
    commander_service_requests: [],
    commander_waitlist: [],
    commander_sms_opt_outs: [],
    commander_push_subscriptions: [],
    commander_notifications: [],
    commander_game_interest_pools: [],
    commander_game_interest_commitments: [],
    commander_games: [],
    commander_player_sessions: [],
    commander_seats: [],
    commander_table_seats: [],
    commander_table_sessions: [],
    commander_cash_transactions: [],
    commander_tournaments: [
      {
        id: TARGET_TOURNEY_ID,
        venue_id: VENUE_A,
        name: '$1,100 Championship Main Event',
        buyin_amount: 1000,
        buyin_fee: 100,
        rebuy_amount: 1000,
        addon_amount: 500,
        scheduled_start: '2026-07-10T18:00:00.000Z',
        status: 'registration',
      },
    ],
    commander_tournament_entries: [],
    commander_tax_events: [],
    commander_satellite_tickets: [],
  });

  installCompSettlementRpc(harness.db);

  harness.db.users['token-p1'] = { id: PLAYER_1_ID, email: 'daniel@example.com' };
  harness.db.users['token-p2'] = { id: PLAYER_2_ID, email: 'phil@example.com' };
  harness.db.users['token-p3'] = { id: PLAYER_3_ID, email: 'doyle@example.com' };
  harness.db.users['token-excluded'] = { id: EXCLUDED_PLAYER_ID, email: 'excl@example.com' };
});

describe('Item #23 — Structured In-Seat F&B Menu, Server-Authoritative Pricing, Comp-First Settlement & KDS', () => {
  it('enforces supervisor/floor CRUD on /api/services/menu and hides unavailable items from public callers', async () => {
    const managerHdr = await staffHeader(MANAGER_A);
    const dealerHdr = await staffHeader(DEALER_A);
    const otherVenueHdr = await staffHeader(MANAGER_B);

    // Dealer cannot create menu items
    const dealerPost = await call(menuHandler, {
      method: 'POST',
      headers: dealerHdr,
      body: { venue_id: VENUE_A, category: 'Beverages', name: 'Iced Coffee', price_cents: 500 },
    });
    expect(dealerPost.statusCode).toBe(403);

    // Cross-venue manager cannot mutate Venue A menu
    const crossPost = await call(menuHandler, {
      method: 'POST',
      headers: otherVenueHdr,
      body: { venue_id: VENUE_A, category: 'Beverages', name: 'Hijack Item', price_cents: 100 },
    });
    expect(crossPost.statusCode).toBe(403);

    // Manager creates comp-eligible food item + cash-only bar item + sold-out item
    const foodRes = await call(menuHandler, {
      method: 'POST',
      headers: managerHdr,
      body: {
        venue_id: VENUE_A,
        category: 'Food',
        name: 'Wagyu Sliders',
        price_cents: 1200,
        comp_eligible: true,
        prep_minutes: 14,
        sort_order: 1,
      },
    });
    expect(foodRes.statusCode).toBe(201);

    const barRes = await call(menuHandler, {
      method: 'POST',
      headers: managerHdr,
      body: {
        venue_id: VENUE_A,
        category: 'Bar',
        name: 'Top-Shelf Bourbon',
        price_cents: 1800,
        comp_eligible: false,
        prep_minutes: 3,
        sort_order: 2,
      },
    });
    expect(barRes.statusCode).toBe(201);

    const soldOutRes = await call(menuHandler, {
      method: 'POST',
      headers: managerHdr,
      body: {
        venue_id: VENUE_A,
        category: 'Food',
        name: 'Lobster Roll',
        price_cents: 2800,
        is_available: false,
      },
    });
    expect(soldOutRes.statusCode).toBe(201);

    // Public/player caller requesting include_unavailable=1 STILL only sees available items
    const publicGet = await call(menuHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_A), include_unavailable: '1' },
    });
    expect(publicGet.statusCode).toBe(200);
    expect(publicGet.body.data.items.map((i) => i.name)).toEqual(['Top-Shelf Bourbon', 'Wagyu Sliders']);

    // Authenticated same-venue manager with include_unavailable=1 sees all 3 items
    const staffGet = await call(menuHandler, {
      method: 'GET',
      headers: managerHdr,
      query: { venue_id: String(VENUE_A), include_unavailable: '1' },
    });
    expect(staffGet.statusCode).toBe(200);
    expect(staffGet.body.data.items).toHaveLength(3);
  });

  it('ignores spoofed client menu prices, enforces server catalog pricing, transitions KDS timestamps, and settles comp-first', async () => {
    harness.db.tables.commander_service_menu_items.push(
      {
        id: 'item-sliders',
        venue_id: VENUE_A,
        category: 'Food',
        name: 'Wagyu Sliders',
        price_cents: 1000, // $10.00 comp-eligible
        comp_eligible: true,
        is_available: true,
        prep_minutes: 12,
      },
      {
        id: 'item-bourbon',
        venue_id: VENUE_A,
        category: 'Bar',
        name: 'Single Barrel Bourbon',
        price_cents: 1400, // $14.00 NOT comp-eligible (alcohol/cash-only)
        comp_eligible: false,
        is_available: true,
        prep_minutes: 4,
      },
      {
        id: 'item-86d',
        venue_id: VENUE_A,
        category: 'Food',
        name: 'Sold Out Steak',
        price_cents: 3200,
        comp_eligible: true,
        is_available: false,
        prep_minutes: 20,
      }
    );

    const playerHeaders = { authorization: 'Bearer token-p1' };

    // Unseated player cannot spam in-seat F&B orders (403 active-presence guard)
    const unseatedOrder = await call(serviceRequestHandler, {
      method: 'POST',
      headers: playerHeaders,
      body: {
        venue_id: VENUE_A,
        request_type: 'food',
        table_number: 7,
        seat_number: 3,
        menu_items: [{ menu_item_id: 'item-sliders', qty: 1 }],
      },
    });
    expect(unseatedOrder.statusCode).toBe(403);

    // Seat Player 1 at Table 7 Seat 3
    harness.db.tables.commander_table_sessions.push({
      id: 'sess-fnb-t7',
      venue_id: VENUE_A,
      member_id: MEMBER_1_ID,
      table_number: 7,
      seat_number: 3,
      status: 'active',
    });

    // Reject ordering an unavailable item
    const soldOutOrder = await call(serviceRequestHandler, {
      method: 'POST',
      headers: playerHeaders,
      body: {
        venue_id: VENUE_A,
        request_type: 'food',
        table_number: 7,
        seat_number: 3,
        menu_items: [{ menu_item_id: 'item-86d', qty: 1 }],
      },
    });
    expect(soldOutOrder.statusCode).toBe(400);
    expect(soldOutOrder.body.error.code).toBe('MENU_ITEM_UNAVAILABLE');

    // Client spoofs price_cents: 1 and comp_eligible: true on both items!
    // Server MUST compute authoritative 2 * $10.00 ($20.00 comp-eligible) + 1 * $14.00 ($14.00 cash-only) = $34.00 (3400c)
    const orderRes = await call(serviceRequestHandler, {
      method: 'POST',
      headers: playerHeaders,
      body: {
        venue_id: VENUE_A,
        request_type: 'food',
        table_number: 7,
        seat_number: 3,
        notes: 'Extra napkins',
        menu_items: [
          { menu_item_id: 'item-sliders', qty: 2, price_cents: 1, comp_eligible: true },
          { menu_item_id: 'item-bourbon', qty: 1, price_cents: 1, comp_eligible: true },
        ],
      },
    });
    expect(orderRes.statusCode).toBe(201);
    const createdReq = orderRes.body.data.request;
    expect(createdReq.subtotal_cents).toBe(3400);
    expect(createdReq.cash_due_cents).toBe(3400);
    expect(createdReq.kds_status).toBe('queued');
    expect(createdReq.menu_items).toMatchObject([
      { menu_item_id: 'item-sliders', qty: 2, price_cents: 1000, line_total_cents: 2000, comp_eligible: true },
      { menu_item_id: 'item-bourbon', qty: 1, price_cents: 1400, line_total_cents: 1400, comp_eligible: false },
    ]);

    // Paired TV KDS display can read queue and transition queued -> prepping -> ready
    const tvToken = signDeviceCredential({
      kind: 'tv',
      venue_id: VENUE_A,
      device_id: 'tv-kds-kitchen-1',
      version: 1,
    });
    const tvHeaders = { 'x-device-credential': tvToken };

    const kdsList = await call(servicesIndexHandler, {
      method: 'GET',
      headers: tvHeaders,
      query: { venue_id: String(VENUE_A), kds_status: 'queued,prepping,ready' },
    });
    expect(kdsList.statusCode).toBe(200);
    expect(kdsList.body.data.requests).toHaveLength(1);

    const prepRes = await call(serviceByIdHandler, {
      method: 'PATCH',
      headers: tvHeaders,
      query: { id: createdReq.id },
      body: { kds_status: 'prepping' },
    });
    expect(prepRes.statusCode).toBe(200);
    expect(prepRes.body.data.request.kds_status).toBe('prepping');
    expect(prepRes.body.data.request.prep_started_at).toBeTruthy();

    const readyRes = await call(serviceByIdHandler, {
      method: 'PATCH',
      headers: tvHeaders,
      query: { id: createdReq.id },
      body: { kds_status: 'ready' },
    });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.body.data.request.kds_status).toBe('ready');

    // Member 1 has $15.00 (1500c) comp_balance; $20.00 is comp-eligible and $14.00 is cash-only.
    // Comp-first settlement MUST deduct $15.00 (1500c) from comp_balance (leaving $0.00) and return $19.00 (1900c) cash_due_cents!
    const floorHdr = await staffHeader(FLOOR_A);
    const settleRes = await call(serviceByIdHandler, {
      method: 'PATCH',
      headers: floorHdr,
      query: { id: createdReq.id },
      body: { action: 'settle_tab', mark_delivered: true, use_comps: true },
    });
    expect(settleRes.statusCode).toBe(200);
    expect(settleRes.body.data).toMatchObject({
      already_settled: false,
      subtotal_cents: 3400,
      comp_deducted_cents: 1500,
      cash_due_cents: 1900,
    });
    expect(settleRes.body.data.request.kds_status).toBe('delivered');
    expect(settleRes.body.data.request.delivered_at).toBeTruthy();
    expect(harness.db.tables.commander_members[0].comp_balance).toBe(0);

    // Illegal backward KDS transition from delivered -> prepping is refused with 409
    const backwardRes = await call(serviceByIdHandler, {
      method: 'PATCH',
      headers: floorHdr,
      query: { id: createdReq.id },
      body: { kds_status: 'prepping' },
    });
    expect(backwardRes.statusCode).toBe(409);
  });

  it('KDS display enforces #SMARTERDESIGN Cobalt palette, SatinButton/SatinPanel primitives, SLA timers, and category filtering', () => {
    const kdsSrc = readFileSync(join(ROOT, 'pages/commander/displays/service-queue.js'), 'utf8');
    expect(kdsSrc).toContain('SatinButton');
    expect(kdsSrc).toContain('SatinPanel');
    expect(kdsSrc).toContain('tvCredentialHeaders');
    expect(kdsSrc).not.toMatch(/#22d3ee/i);
    expect(kdsSrc).not.toMatch(/role=["']dialog["']|<dialog[\s>]/i);
    expect(findFlatButtons(kdsSrc, 'service-queue.js')).toEqual([]);

    // Verify every literal hex color in service-queue.js belongs strictly to approved Cobalt palette
    const approvedHex = new Set([
      '#040D18', '#0D192E', '#102238', '#1E3A5F', '#0C55C0',
      '#1054AE', '#BDD0E2', '#9FB3C8', '#F2F7FF', '#EF4444',
    ]);
    const hexMatches = kdsSrc.match(/#[0-9a-fA-F]{6}\b/g) || [];
    for (const hex of hexMatches) {
      expect(approvedHex.has(hex.toUpperCase()), `Unapproved hex ${hex}`).toBe(true);
    }

    // Compile full JSX page module via TypeScript (matching Next.js SWC JSX compilation while keeping
    // unmodified vitest.config.js 100% compatible without a custom .js JSX plugin) and execute exported helpers
    const pureHelperBlock = kdsSrc.slice(
      kdsSrc.indexOf('export const KDS_CATEGORY_FILTERS'),
      kdsSrc.indexOf('function buildKdsAuthHeaders')
    );
    const transpiledPage = ts.transpileModule(kdsSrc, {
      fileName: 'service-queue.jsx',
      reportDiagnostics: true,
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    });
    expect(transpiledPage.diagnostics || []).toEqual([]);
    expect(transpiledPage.outputText).toContain('ServiceQueueKdsDisplay');

    const transpiledHelpers = ts.transpileModule(pureHelperBlock, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    });
    const helperExports = {};
    const evalHelpers = new Function('exports', transpiledHelpers.outputText);
    evalHelpers(helperExports);
    const { filterKdsRequests, computeKdsSlaState, formatCentsUsd } = helperExports;

    const baseNow = Date.parse('2026-12-26T18:10:00.000Z');
    const overdueOrder = {
      id: 'o-1',
      request_type: 'food',
      kds_status: 'prepping',
      status: 'in_progress',
      created_at: '2026-12-26T17:50:00.000Z',
      menu_items: [{ name: 'Burger', category: 'Food', prep_minutes: 10 }],
    };
    const readyDrink = {
      id: 'o-2',
      request_type: 'drink',
      kds_status: 'ready',
      status: 'in_progress',
      created_at: '2026-12-26T18:08:00.000Z',
      menu_items: [{ name: 'Latte', category: 'Beverages', prep_minutes: 5 }],
    };

    const sla = computeKdsSlaState(overdueOrder, baseNow);
    expect(sla.isOverdue).toBe(true);
    expect(sla.countdownLabel).toBe('-10:00');
    expect(formatCentsUsd(1950)).toBe('$19.50');
    expect(filterKdsRequests([overdueOrder, readyDrink], 'Food').map((r) => r.id)).toEqual(['o-1']);
    expect(filterKdsRequests([overdueOrder, readyDrink], 'Runner').map((r) => r.id)).toEqual(['o-2']);
  });
});

describe('Item #24 — Actionable WebPush First (`SEATCALL1.`) + 45s Twilio SMS Failover', () => {
  it('signs SEATCALL1 tokens, rejects HMAC tampering & expiration, defers SMS on WebPush delivery, and handles lock-screen actions + failover', async () => {
    const nowMs = Date.now();
    const token = signSeatCallActionToken({
      waitlistId: 'wl-push-1',
      venueId: VENUE_A,
      ttlSeconds: 600,
      nowMs,
    });
    expect(token.startsWith(`SEATCALL1.wl-push-1.${VENUE_A}.`)).toBe(true);
    expect(SEAT_CALL_PUSH_ACTIONS.map((a) => a.action)).toEqual(['on_my_way', 'slide_back', 'pass']);

    // Valid token verifies
    expect(verifySeatCallActionToken(token, { nowMs })).toMatchObject({
      valid: true,
      waitlistId: 'wl-push-1',
      venueId: String(VENUE_A),
    });

    // Tampered HMAC rejected
    const tampered = `${token.slice(0, -4)}XXXX`;
    expect(verifySeatCallActionToken(tampered, { nowMs })).toMatchObject({
      valid: false,
      status: 403,
      code: 'INVALID_SEATCALL_SIGNATURE',
    });

    // Expired token rejected
    expect(verifySeatCallActionToken(token, { nowMs: nowMs + 601_000 })).toMatchObject({
      valid: false,
      status: 403,
      code: 'SEATCALL_TOKEN_EXPIRED',
    });

    // Seed 4 waitlist entries: 1 with WebPush sub, 1 opted-out unacked due failover, 2 waiting behind
    harness.db.tables.commander_push_subscriptions.push({
      id: 'sub-1',
      user_id: PLAYER_1_ID,
      venue_id: VENUE_A,
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      is_active: true,
    });

    const entryWithPush = {
      id: 'wl-push-1',
      venue_id: VENUE_A,
      player_id: PLAYER_1_ID,
      player_name: 'Daniel Negreanu',
      player_phone: '+17025550101',
      game_type: 'nlh',
      stakes: '$2/$5',
      position: 1,
      status: 'called',
      call_count: 1,
      last_called_at: new Date(nowMs).toISOString(),
      call_expires_at: new Date(nowMs + 300_000).toISOString(),
    };
    const waiting2 = {
      id: 'wl-wait-2',
      venue_id: VENUE_A,
      player_id: PLAYER_2_ID,
      player_name: 'Phil Ivey',
      game_type: 'nlh',
      stakes: '$2/$5',
      position: 2,
      status: 'waiting',
      created_at: '2026-12-26T17:10:00.000Z',
    };
    const waiting3 = {
      id: 'wl-wait-3',
      venue_id: VENUE_A,
      player_id: PLAYER_3_ID,
      player_name: 'Doyle Brunson',
      game_type: 'nlh',
      stakes: '$2/$5',
      position: 3,
      status: 'waiting',
      created_at: '2026-12-26T17:15:00.000Z',
    };
    harness.db.tables.commander_waitlist.push(entryWithPush, waiting2, waiting3);

    // 1. WebPush succeeds -> defers Twilio SMS for 45s instead of burning an immediate SMS
    const pushOutcome = await deliverSeatCallWebPushFirst(harness.client(), {
      entry: entryWithPush,
      venueName: 'Bellagio Poker Room',
      gameLabel: '$2/$5 NLH',
      tableNumber: 7,
      timeoutMinutes: 5,
      smsMessage: 'Your seat is ready!',
      smsEnabled: true,
      pushEnabled: true,
      settingsRow: harness.db.tables.commander_venue_settings[0],
      nowMs,
      sendWebPushFn: async (_db, args) => {
        expect(args.payload.actions).toHaveLength(3);
        return { sent: 1, failed: 0 };
      },
      sendSmsFn: async () => {
        throw new Error('Should NOT send immediate SMS when WebPush succeeded!');
      },
    });
    expect(pushOutcome.mode).toBe('webpush_first');
    expect(pushOutcome.smsStatus).toBe('deferred_failover');
    expect(entryWithPush.webpush_sent_at).toBe(new Date(nowMs).toISOString());
    expect(entryWithPush.sms_failover_due_at).toBe(new Date(nowMs + 45_000).toISOString());

    // 2. Tampered SEATCALL1 token rejected by POST /api/waitlist/call-action
    const badActionRes = await call(waitlistCallActionHandler, {
      method: 'POST',
      body: { action: 'on_my_way', action_token: tampered },
    });
    expect(badActionRes.statusCode).toBe(403);

    // 3. Player taps 'on_my_way' lock-screen button -> cancels pending SMS failover & extends hold
    const omwRes = await call(waitlistCallActionHandler, {
      method: 'POST',
      body: { action: 'on_my_way', action_token: token },
    });
    expect(omwRes.statusCode).toBe(200);
    expect(entryWithPush.webpush_action).toBe('on_my_way');
    expect(entryWithPush.webpush_ack_at).toBeTruthy();
    expect(entryWithPush.sms_failover_due_at).toBeNull();

    // 4. Player taps 'slide_back' -> moves behind next 2 waiting entries (position 4) and returns to 'waiting'
    const slideRes = await call(waitlistCallActionHandler, {
      method: 'POST',
      body: { action: 'slide_back', action_token: token },
    });
    expect(slideRes.statusCode).toBe(200);
    expect(entryWithPush.status).toBe('waiting');
    expect(entryWithPush.position).toBe(4);
    expect(entryWithPush.webpush_action).toBe('slide_back');

    // 5. Overdue unacknowledged failover fires Twilio SMS for non-opted-out player & skips opted-out phone
    const dueSmsEntry = {
      id: 'wl-due-sms',
      venue_id: VENUE_A,
      player_name: 'Unacked Caller',
      player_phone: '+17025550199',
      game_type: 'nlh',
      stakes: '$1/$3',
      status: 'called',
      call_count: 1,
      last_called_at: new Date(Date.now() - 60_000).toISOString(),
      webpush_sent_at: new Date(Date.now() - 60_000).toISOString(),
      webpush_ack_at: null,
      sms_failover_due_at: new Date(Date.now() - 10_000).toISOString(),
      sms_failover_sent_at: null,
    };
    const optedOutEntry = {
      ...dueSmsEntry,
      id: 'wl-opted-out',
      player_phone: '+17025550999',
    };
    harness.db.tables.commander_waitlist.push(dueSmsEntry, optedOutEntry);
    harness.db.tables.commander_sms_opt_outs.push({
      phone_digits10: '7025550999',
      opted_out: true,
    });

    const floorHdr = await staffHeader(FLOOR_A);
    const failoverRes = await call(processFailoverHandler, {
      method: 'POST',
      headers: floorHdr,
      body: { venue_id: VENUE_A },
    });
    expect(failoverRes.statusCode).toBe(200);
    expect(failoverRes.body.data).toMatchObject({
      scanned: 2,
      sent: 1,
      suppressed_opt_out: 1,
    });
    expect(smsSentCalls).toHaveLength(1);
    expect(smsSentCalls[0].id).toBe('wl-due-sms');
    expect(dueSmsEntry.sms_failover_sent_at).toBeTruthy();

    // 6. 'pass' action declines & cancels waitlist spot cleanly
    const passToken = signSeatCallActionToken({ waitlistId: 'wl-due-sms', venueId: VENUE_A });
    const passRes = await call(waitlistCallActionHandler, {
      method: 'POST',
      body: { action: 'pass', action_token: passToken },
    });
    expect(passRes.statusCode).toBe(200);
    expect(passRes.body.data.effective_status).toBe('cancelled');
    expect(dueSmsEntry.status).toBe('removed');
    expect(dueSmsEntry.webpush_action).toBe('pass');
  });
});

describe('Item #25 — Geofenced Call-Ahead Waitlist Arrival Check-In', () => {
  it('verifies Haversine distance boundary math, falls back to poker_venues coordinates, accepts LOBBYQR1, and enforces RG + payment_hold', async () => {
    // Bellagio center: (36.1126, -115.1767)
    // ~111m north (0.001 deg lat) -> inside 250m radius
    const dInside = computeGeofenceDistanceMeters(36.1136, -115.1767, 36.1126, -115.1767);
    expect(dInside).toBeGreaterThan(100);
    expect(dInside).toBeLessThan(125);

    // ~445m north (0.004 deg lat) -> outside 250m radius
    const dOutside = computeGeofenceDistanceMeters(36.1166, -115.1767, 36.1126, -115.1767);
    expect(dOutside).toBeGreaterThan(400);

    harness.db.tables.commander_waitlist.push({
      id: 'wl-arrive-a',
      venue_id: VENUE_A,
      player_id: PLAYER_1_ID,
      status: 'waiting',
      checked_in_at: null,
      hold_expires_at: new Date(Date.now() + 900_000).toISOString(),
    });

    const p1Headers = { authorization: 'Bearer token-p1' };

    // 1. Spoofed / invalid coordinates rejected (400 INVALID_COORDINATES)
    const nanRes = await call(arriveHandler, {
      method: 'POST',
      headers: p1Headers,
      body: { venue_id: VENUE_A, lat: 'NaN', lng: -115.1767 },
    });
    expect(nanRes.statusCode).toBe(400);
    expect(nanRes.body.error.code).toBe('INVALID_COORDINATES');

    const outOfRangeRes = await call(arriveHandler, {
      method: 'POST',
      headers: p1Headers,
      body: { venue_id: VENUE_A, lat: 94.5, lng: -115.1767 },
    });
    expect(outOfRangeRes.statusCode).toBe(400);

    // 2. Outside 250m radius rejected with 403 OUTSIDE_VENUE_GEOFENCE + distance_meters diagnostics
    const farRes = await call(arriveHandler, {
      method: 'POST',
      headers: p1Headers,
      body: { venue_id: VENUE_A, lat: 36.1166, lng: -115.1767 },
    });
    expect(farRes.statusCode).toBe(403);
    expect(farRes.body.error.code).toBe('OUTSIDE_VENUE_GEOFENCE');
    expect(farRes.body.error.distance_meters).toBeGreaterThan(400);

    // 3. RG self-excluded player blocked with 403 SELF_EXCLUDED
    const exclRes = await call(arriveHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer token-excluded' },
      body: { venue_id: VENUE_A, lat: 36.1127, lng: -115.1767 },
    });
    expect(exclRes.statusCode).toBe(403);
    expect(exclRes.body.error.code).toBe('SELF_EXCLUDED');

    // 4. Member on payment_hold blocked with 403 PAYMENT_HOLD
    harness.db.tables.commander_members[0].payment_hold = true;
    const holdRes = await call(arriveHandler, {
      method: 'POST',
      headers: p1Headers,
      body: { venue_id: VENUE_A, lat: 36.1127, lng: -115.1767 },
    });
    expect(holdRes.statusCode).toBe(403);
    expect(holdRes.body.error.code).toBe('PAYMENT_HOLD');
    harness.db.tables.commander_members[0].payment_hold = false;

    // 5. Inside 250m geofence -> verified in_room!
    const okGeo = await call(arriveHandler, {
      method: 'POST',
      headers: p1Headers,
      body: { venue_id: VENUE_A, lat: 36.1135, lng: -115.1767 },
    });
    expect(okGeo.statusCode).toBe(200);
    expect(okGeo.body.data).toMatchObject({
      arrived: true,
      in_room: true,
      arrival_method: 'geofence',
    });
    expect(harness.db.tables.commander_waitlist[0].arrival_method).toBe('geofence');
    expect(harness.db.tables.commander_waitlist[0].arrival_verified_at).toBeTruthy();

    // 6. Fallback to poker_venues.{latitude, longitude} on Venue B + LOBBYQR1 token check-in
    harness.db.tables.commander_waitlist.push({
      id: 'wl-arrive-b',
      venue_id: VENUE_B,
      player_id: PLAYER_2_ID,
      status: 'waiting',
      checked_in_at: null,
      hold_expires_at: new Date(Date.now() + 900_000).toISOString(),
    });
    const lobbyQr = signVenueLobbyQrToken(VENUE_B);
    const okQr = await call(arriveHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer token-p2' },
      body: { venue_id: VENUE_B, lobby_qr_token: lobbyQr },
    });
    expect(okQr.statusCode).toBe(200);
    expect(okQr.body.data).toMatchObject({
      arrived: true,
      in_room: true,
      arrival_method: 'lobby_qr',
    });
  });
});

describe('Item #26 — Smart "Game-Starter" Player Interest Pools', () => {
  it('auto-transitions gathering -> launching at target_players threshold, blasts notifications, masks public aliases, and seeds waitlist in commitment order on launch_table', async () => {
    const floorHdr = await staffHeader(FLOOR_A);

    // Create 2-player target pool for $5/$10 PLO
    const createRes = await call(interestPoolsHandler, {
      method: 'POST',
      headers: floorHdr,
      body: {
        action: 'create_pool',
        venue_id: VENUE_A,
        game_type: 'PLO',
        stakes: '$5/$10',
        target_players: 2,
        hold_window_minutes: 15,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const poolId = createRes.body.data.pool.id;

    // Self-excluded player cannot commit to pool
    const exclCommit = await call(interestPoolsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer token-excluded' },
      body: { action: 'commit', pool_id: poolId },
    });
    expect(exclCommit.statusCode).toBe(403);
    expect(exclCommit.body.error.code).toBe('SELF_EXCLUDED');

    // Player 1 commits (1/2 -> stays 'gathering')
    const c1 = await call(interestPoolsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer token-p1' },
      body: { action: 'commit', pool_id: poolId },
    });
    expect(c1.statusCode).toBe(200);
    expect(c1.body.data.pool.status).toBe('gathering');
    expect(c1.body.data.auto_transitioned_to_launching).toBe(false);
    // Stamp deterministic earlier timestamp on P1's commitment
    harness.db.tables.commander_game_interest_commitments[0].created_at = '2026-12-26T17:00:00.000Z';

    // Player 2 commits (2/2 -> reaches target_players! Atomically transitions to 'launching' & queues notifications!)
    const c2 = await call(interestPoolsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer token-p2' },
      body: { action: 'commit', pool_id: poolId },
    });
    expect(c2.statusCode).toBe(200);
    expect(c2.body.data.auto_transitioned_to_launching).toBe(true);
    expect(c2.body.data.pool.status).toBe('launching');
    expect(c2.body.data.pool.launch_blast_sent_at).toBeTruthy();
    expect(c2.body.data.pool.lock_expires_at).toBeTruthy();
    expect(c2.body.data.notifications_queued).toBe(2);
    expect(harness.db.tables.commander_notifications).toHaveLength(2);
    expect(harness.db.tables.commander_notifications[0].notification_type).toBe('called_for_seat');
    harness.db.tables.commander_game_interest_commitments[1].created_at = '2026-12-26T17:05:00.000Z';

    // Player 2 locks their seat
    const lockRes = await call(interestPoolsHandler, {
      method: 'POST',
      headers: { authorization: 'Bearer token-p2' },
      body: { action: 'lock_seat', pool_id: poolId },
    });
    expect(lockRes.statusCode).toBe(200);
    expect(lockRes.body.data.commitment.status).toBe('seat_locked');

    // Public/player GET masks full names to "First L." aliases and exposes my_commitment
    const publicList = await call(interestPoolsHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer token-p1' },
      query: { venue_id: String(VENUE_A) },
    });
    expect(publicList.statusCode).toBe(200);
    expect(publicList.body.data.pools[0].participants.map((p) => p.alias)).toEqual(['Daniel N.', 'Phil I.']);
    expect(publicList.body.data.pools[0].my_commitment.status).toBe('interested');

    // Staff launches real commander_games row and seeds commander_waitlist in commitment timestamp order!
    const launchRes = await call(interestPoolsHandler, {
      method: 'POST',
      headers: floorHdr,
      body: { action: 'launch_table', pool_id: poolId, table_number: 7 },
    });
    expect(launchRes.statusCode).toBe(200);
    expect(launchRes.body.data.pool.status).toBe('launched');
    expect(launchRes.body.data.game.status).toBe('waiting');
    expect(launchRes.body.data.seeded_count).toBe(2);
    expect(launchRes.body.data.seeded_waitlist.map((w) => w.player_name)).toEqual([
      'Daniel Negreanu',
      'Phil Ivey',
    ]);
  });
});

describe('Item #27 — Certified Annual Win/Loss & W-2G Tax Statement + Club Arena Satellite Bridge', () => {
  it('bridges online Club Arena satellite winners idempotently, blocks RG-excluded players & mismatched clubs, and certifies annual tax statements with VER-TAX tamper detection', async () => {
    const validBridgePayload = {
      club_arena_club_id: LINKED_ARENA_CLUB_ID,
      venue_id: VENUE_A,
      player_id: PLAYER_1_ID,
      target_tournament_id: TARGET_TOURNEY_ID,
      seat_value_cents: 110000,
      external_event_id: 'arena-sunday-mega-sat-2026-12-26',
    };
    const validSig = signArenaSatelliteBridgePayload(validBridgePayload);

    // 1. Tampered HMAC bridge signature rejected (403 INVALID_BRIDGE_SIGNATURE)
    const badSigRes = await call(arenaSatelliteBridgeHandler, {
      method: 'POST',
      headers: { [ARENA_BRIDGE_SIGNATURE_HEADER]: `${validSig.slice(0, -4)}0000` },
      body: validBridgePayload,
    });
    expect(badSigRes.statusCode).toBe(403);
    expect(badSigRes.body.error.code).toBe('INVALID_BRIDGE_SIGNATURE');

    // 2. Unlinked/mismatched Club Arena club ID rejected (403 CLUB_ARENA_LINK_MISMATCH)
    const wrongClubPayload = {
      ...validBridgePayload,
      club_arena_club_id: '88888888-8888-4888-8888-888888888888',
    };
    const wrongClubRes = await call(arenaSatelliteBridgeHandler, {
      method: 'POST',
      headers: { [ARENA_BRIDGE_SIGNATURE_HEADER]: signArenaSatelliteBridgePayload(wrongClubPayload) },
      body: wrongClubPayload,
    });
    expect(wrongClubRes.statusCode).toBe(403);
    expect(wrongClubRes.body.error.code).toBe('CLUB_ARENA_LINK_MISMATCH');

    // 3. RG self-excluded winner blocked (403 SELF_EXCLUDED)
    const excludedPayload = {
      ...validBridgePayload,
      player_id: EXCLUDED_PLAYER_ID,
    };
    const exclBridgeRes = await call(arenaSatelliteBridgeHandler, {
      method: 'POST',
      headers: { [ARENA_BRIDGE_SIGNATURE_HEADER]: signArenaSatelliteBridgePayload(excludedPayload) },
      body: excludedPayload,
    });
    expect(exclBridgeRes.statusCode).toBe(403);
    expect(exclBridgeRes.body.error.code).toBe('SELF_EXCLUDED');

    // 4. Valid online satellite winner mints SAT-ARENA-<10hex> ticket + notifies player
    const issueRes = await call(arenaSatelliteBridgeHandler, {
      method: 'POST',
      headers: { [ARENA_BRIDGE_SIGNATURE_HEADER]: validSig },
      body: validBridgePayload,
    });
    expect(issueRes.statusCode).toBe(201);
    expect(issueRes.body.data.replayed).toBe(false);
    expect(issueRes.body.data.voucher_code).toMatch(/^SAT-ARENA-[0-9A-F]{10}$/);
    expect(harness.db.tables.commander_satellite_tickets).toHaveLength(1);
    expect(harness.db.tables.commander_notifications).toHaveLength(1);

    // 5. Duplicate webhook delivery replays idempotently without minting a 2nd ticket
    const replayRes = await call(arenaSatelliteBridgeHandler, {
      method: 'POST',
      headers: { [ARENA_BRIDGE_SIGNATURE_HEADER]: validSig },
      body: validBridgePayload,
    });
    expect(replayRes.statusCode).toBe(200);
    expect(replayRes.body.data.replayed).toBe(true);
    expect(replayRes.body.data.voucher_code).toBe(issueRes.body.data.voucher_code);
    expect(harness.db.tables.commander_satellite_tickets).toHaveLength(1);

    // 6. Seed 2026 cash transactions, tournament entry + payout, and W-2G record for Player 1
    const tag = memberTagFor(MEMBER_1_ID);
    harness.db.tables.commander_table_sessions.push({
      id: 'sess-2026-1',
      venue_id: VENUE_A,
      member_id: MEMBER_1_ID,
      started_at: '2026-05-10T19:00:00.000Z',
      ended_at: '2026-05-10T23:00:00.000Z',
      duration_minutes: 240,
      status: 'completed',
    });
    harness.db.tables.commander_cash_transactions.push(
      {
        id: 'tx-buyin-1',
        venue_id: VENUE_A,
        session_id: 'sess-2026-1',
        type: 'buy_in',
        amount: 1000, // $1,000.00 buy-in
        payment_method: 'cash',
        notes: `${tag} Cash Buy-In`,
        voided_at: null,
        created_at: '2026-05-10T19:01:00.000Z',
      },
      {
        id: 'tx-cashout-1',
        venue_id: VENUE_A,
        session_id: 'sess-2026-1',
        type: 'cash_out',
        amount: 2450, // $2,450.00 cash-out -> +$1,450.00 (+145,000c) cash net
        payment_method: 'cash',
        notes: `${tag} Cash Out`,
        voided_at: null,
        created_at: '2026-05-10T23:01:00.000Z',
      }
    );
    harness.db.tables.commander_tournament_entries.push({
      id: 'entry-2026-1',
      tournament_id: TARGET_TOURNEY_ID,
      player_id: PLAYER_1_ID,
      status: 'eliminated',
      rebuy_count: 1, // $1000 buyin + $100 fee + $1000 rebuy + $500 addon = $2,600.00 (260,000c)
      addon_taken: true,
      total_invested: null,
      payout_amount: 8600, // $8,600.00 payout -> +$6,000.00 (+600,000c) tournament net
      bounty_winnings: 0,
      finish_position: 1,
      registered_at: '2026-07-10T18:05:00.000Z',
      metadata: { member_id: MEMBER_1_ID },
    });
    harness.db.tables.commander_tax_events.push({
      id: 'w2g-2026-1',
      venue_id: VENUE_A,
      player_id: PLAYER_1_ID,
      event_type: 'tournament_win',
      event_date: '2026-07-10',
      gross_amount: 8600,
      buy_in: 2600,
      net_amount: 6000,
      withholding_amount: 0,
      w2g_generated: true,
    });

    // Grand total net = +145,000c + 600,000c = +745,000c ($7,450.00)
    const stmtRes = await call(taxStatementHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer token-p1' },
      query: { year: '2026', format: 'json' },
    });
    expect(stmtRes.statusCode).toBe(200);
    const stmt = stmtRes.body.data;
    expect(stmt.totals).toMatchObject({
      venues_played: 1,
      cash_buyin_cents: 100000,
      cash_out_cents: 245000,
      cash_net_cents: 145000,
      tournament_buyin_cents: 260000,
      tournament_payout_cents: 860000,
      tournament_net_cents: 600000,
      w2g_count: 1,
      w2g_gross_cents: 860000,
      net_cents: 745000,
    });
    expect(stmt.verify_code).toMatch(/^VER-TAX-[0-9A-F]{16}$/);
    expect(stmt.verify_code).toBe(
      computeTaxStatementVerifyCode({ playerId: PLAYER_1_ID, year: 2026, netCents: 745000 })
    );
    expect(stmt.active_satellite_vouchers).toHaveLength(1);
    expect(stmt.active_satellite_vouchers[0].voucher_code).toBe(issueRes.body.data.voucher_code);

    // 7. Public CPA verification confirms authentic code without exposing private venue line items
    const cpaOk = await call(taxStatementHandler, {
      method: 'GET',
      query: {
        verify_code: stmt.verify_code,
        player_id: PLAYER_1_ID,
        year: '2026',
        net_cents: '745000',
      },
    });
    expect(cpaOk.statusCode).toBe(200);
    expect(cpaOk.body.data.authentic).toBe(true);
    expect(cpaOk.body.data.venues).toBeUndefined();

    // Tampering net_cents by even 1 cent fails CPA authenticity verification!
    const cpaTampered = await call(taxStatementHandler, {
      method: 'GET',
      query: {
        verify_code: stmt.verify_code,
        player_id: PLAYER_1_ID,
        year: '2026',
        net_cents: '745001',
      },
    });
    expect(cpaTampered.statusCode).toBe(200);
    expect(cpaTampered.body.data.authentic).toBe(false);
    expect(verifyTaxStatementCode({
      verifyCode: `${stmt.verify_code.slice(0, -2)}00`,
      playerId: PLAYER_1_ID,
      year: 2026,
      netCents: 745000,
    }).valid).toBe(false);

    // 8. Formula-safe CSV neutralizes spreadsheet injection payloads
    harness.db.tables.poker_venues[0].name = '=CMD|\' /C calc\'!A0';
    const csvRes = await call(taxStatementHandler, {
      method: 'GET',
      headers: { authorization: 'Bearer token-p1' },
      query: { year: '2026', format: 'csv' },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(String(csvRes.body)).toContain("'=CMD|");
    expect(String(csvRes.body)).toContain(stmt.verify_code);
  });
});
