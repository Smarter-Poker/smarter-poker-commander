/**
 * Round 6 Slice R6-1 Regression Suite:
 * Money & Auth P0 Security, Dual-Custody, Concurrency & Swallowed-Error Hardening.
 *
 * Covers:
 *  1. pages/api/cashier/player-boxes.js
 *     - CAS-first lock prevents split-brain writes to commander_player_boxes on 409 Conflict
 *     - Durable idempotency_key replay (body & X-Idempotency-Key header) prevents double-debit/credit
 *     - Idempotency key conflict detection (409 IDEMPOTENCY_KEY_CONFLICT)
 *     - Dedicated-table sync error is surfaced honestly and cannot roll back committed balance
 *     - Closed business day refusal (409 DAY_CLOSED)
 *  2. pages/api/cashier/vault-markers.js
 *     - Self-co-sign with requester's own manager PIN returns 403 CO_SIGNER_IS_REQUESTER
 *     - Client-inflated member_limit_usd cannot bypass server-stored member/venue cap without
 *       verified second-person manager override, and never exceeds venue hard max
 *     - Closed business day refuses all mutating actions (409 DAY_CLOSED)
 *  3. pages/api/cashier/chip-preorder.js
 *     - Role guard rejects dealer/brush/security with 403 FORBIDDEN on GET/POST/PATCH
 *     - Concurrent PATCH status race returns 409 CONCURRENT_MODIFICATION via .eq('status', existing.status)
 *  4. pages/api/arena-ledger.js
 *     - Respects venue rolloverHour (4 AM rollover at 02:30 AM local stays on prior business day)
 *  5. src/lib/commander/auth.js (L682, L697) & src/lib/commander/billingState.js (L57, L59)
 *     - All 4 Supabase query errors are captured, logged, and handled fail-closed/honestly
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { raceOnRead } from './helpers/cmdcHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: playerBoxesHandler } = await import('../../pages/api/cashier/player-boxes.js');
const { default: vaultMarkersHandler } = await import('../../pages/api/cashier/vault-markers.js');
const { default: chipPreorderHandler } = await import('../../pages/api/cashier/chip-preorder.js');
const { default: arenaLedgerHandler } = await import('../../pages/api/arena-ledger.js');
const { signStaffSession, verifyStaffSession } = await import('../../src/lib/commander/auth.js');
const { applySubscription } = await import('../../src/lib/commander/billingState.js');
const { clearVenueTimeZoneCache } = await import('../../src/lib/commander/venueTimeZone.js');
const { businessDateKey } = await import('../../src/lib/commander/businessDate.js');

const VENUE_ID = 42;
const CASHIER = staffRow('cashier-r6', VENUE_ID, 'cashier', { display_name: 'Casey Cashier', pin: '1111' });
const FLOOR = staffRow('floor-r6', VENUE_ID, 'floor', { display_name: 'Finley Floor', pin: '1212' });
const MANAGER_A = staffRow('mgr-a-r6', VENUE_ID, 'manager', { display_name: 'Morgan Manager', pin: '2222' });
const MANAGER_B = staffRow('mgr-b-r6', VENUE_ID, 'manager', { display_name: 'Blake Boss', pin: '3333' });
const DEALER = staffRow('dealer-r6', VENUE_ID, 'dealer', { display_name: 'Drew Dealer', pin: '4444' });
const BRUSH = staffRow('brush-r6', VENUE_ID, 'brush', { display_name: 'Bailey Brush', pin: '5555' });
const SECURITY = staffRow('sec-r6', VENUE_ID, 'security', { display_name: 'Sam Security', pin: '6666' });

const BOX_UUID = '11111111-1111-4111-8111-111111111111';
const ORDER_UUID = '22222222-2222-4222-8222-222222222222';
const OWNER_USER_ID = '33333333-3333-4333-8333-333333333333';

function seedRoom(extraTables = {}, tcConfig = {}, settingsExtra = {}) {
  clearVenueTimeZoneCache();
  const db = resetWithExtras({
    commander_staff: [CASHIER, FLOOR, MANAGER_A, MANAGER_B, DEALER, BRUSH, SECURITY],
    poker_venues: [{ id: VENUE_ID, name: 'R6 Test Club', timezone: 'America/Chicago', state: 'TX' }],
    commander_venue_settings: [
      {
        venue_id: VENUE_ID,
        room_open: true,
        updated_at: '2026-12-12T18:00:00.000Z',
        desk_customization: { tc_config: { ...tcConfig } },
        ...settingsExtra,
      },
    ],
    commander_day_closes: [],
    commander_player_boxes: [],
    commander_floor_calls: [],
    commander_activity_log: [],
    commander_audit_logs: [],
    commander_cash_transactions: [],
    commander_table_sessions: [],
    commander_member_comp_log: [],
    commander_members: [],
    commander_subscriptions: [],
    ...extraTables,
  });
  db.uniqueKeys = { commander_venue_settings: ['venue_id'] };
  installPinLimiter(db);
  installDeskPatch(db);
  return db;
}

function makeQueryErrorBuilder(errorObj) {
  const result = { data: null, error: errorObj };
  const builder = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    upsert: () => builder,
    delete: () => builder,
    eq: () => builder,
    neq: () => builder,
    in: () => builder,
    is: () => builder,
    or: () => builder,
    gte: () => builder,
    lte: () => builder,
    lt: () => builder,
    like: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => result,
    single: async () => result,
    then: (ok, bad) => Promise.resolve(result).then(ok, bad),
  };
  return builder;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. pages/api/cashier/player-boxes.js — CAS-First Lock & Durable Idempotency
// ═════════════════════════════════════════════════════════════════════════════
describe('R6-1.1 pages/api/cashier/player-boxes.js', () => {
  beforeEach(() => {
    seedRoom(
      {
        commander_player_boxes: [
          {
            id: BOX_UUID,
            venue_id: VENUE_ID,
            member_id: null,
            box_number: '12',
            holder_name: 'Doyle Brunson',
            deposit_balance_cents: 500000, // $5,000.00
            status: 'active',
            opened_at: '2026-12-12T10:00:00.000Z',
            updated_at: '2026-12-12T18:00:00.000Z',
          },
        ],
      },
      {
        player_boxes: [
          {
            id: BOX_UUID,
            box_number: '12',
            player_name: 'Doyle Brunson',
            member_id: null,
            balance: 5000,
            status: 'active',
            opened_at: '2026-12-12T10:00:00.000Z',
            updated_at: '2026-12-12T18:00:00.000Z',
            history: [],
          },
        ],
      }
    );
  });

  it('commits patchDeskKeyIfUnchanged FIRST: on 409 Conflict, ZERO writes hit commander_player_boxes', async () => {
    // Simulate a concurrent save bumping desk updated_at between read and write
    raceOnRead(harness.db, 'commander_venue_settings', (rows) => {
      rows[0].updated_at = '2026-12-12T18:00:05.000Z';
      rows[0].desk_customization.tc_config.player_boxes[0].balance = 4500;
    });

    const res = await call(playerBoxesHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        action: 'withdraw',
        box_id: BOX_UUID,
        box_number: '12',
        amount: 1000,
      },
    });

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DESK_CHANGED');

    // Dedicated SQL table MUST have received ZERO writes and preserved original cents balance
    const dedicatedWrites = harness.db.writes.filter((w) => w.table === 'commander_player_boxes');
    expect(dedicatedWrites).toHaveLength(0);
    expect(harness.db.tables.commander_player_boxes[0].deposit_balance_cents).toBe(500000);
  });

  it('replays caller-provided idempotency_key cleanly without double-debit/credit (body & header)', async () => {
    const h = await staffHeader(CASHIER);

    const first = await call(playerBoxesHandler, {
      method: 'POST',
      headers: h,
      body: {
        venue_id: VENUE_ID,
        action: 'withdraw',
        box_id: BOX_UUID,
        box_number: '12',
        amount: 1500,
        idempotency_key: 'box-wd-20261212-001',
      },
    });
    expect(first.statusCode).toBe(200);
    expect(first.body.data.box.balance).toBe(3500);
    expect(harness.db.tables.commander_player_boxes[0].deposit_balance_cents).toBe(350000);

    const writesAfterFirst = harness.db.writes.length;

    // Exact replay using X-Idempotency-Key header returns receipt cleanly with ZERO extra writes
    const replay = await call(playerBoxesHandler, {
      method: 'POST',
      headers: { ...h, 'x-idempotency-key': 'box-wd-20261212-001' },
      body: {
        venue_id: VENUE_ID,
        action: 'withdraw',
        box_id: BOX_UUID,
        box_number: '12',
        amount: 1500,
      },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.data.replayed).toBe(true);
    expect(replay.body.data.box.balance).toBe(3500);
    expect(replay.body.data.receipt?.idempotency_key).toBe('box-wd-20261212-001');
    expect(harness.db.writes.length).toBe(writesAfterFirst);

    // Reusing the SAME idempotency_key for a DIFFERENT amount returns 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict = await call(playerBoxesHandler, {
      method: 'POST',
      headers: h,
      body: {
        venue_id: VENUE_ID,
        action: 'withdraw',
        box_id: BOX_UUID,
        box_number: '12',
        amount: 500,
        idempotency_key: 'box-wd-20261212-001',
      },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(harness.db.writes.length).toBe(writesAfterFirst);
  });

  it('logs and returns degraded sync warning if dedicated table write fails AFTER CAS commit, and GET keeps newer balance', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      if (table === 'commander_player_boxes') {
        const b = baseFrom(table);
        b.update = () => makeQueryErrorBuilder({ code: '57014', message: 'dedicated sync timeout' });
        return b;
      }
      return baseFrom(table);
    };

    const res = await call(playerBoxesHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        action: 'deposit',
        box_id: BOX_UUID,
        box_number: '12',
        amount: 1000,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.box.balance).toBe(6000);
    expect(res.body.data.sync_warning).toBeTruthy();
    expect(errSpy).toHaveBeenCalled();

    // Subsequent GET sees stale dedicated row ($5,000, older updated_at) vs CAS-committed JSONB ($6,000, newer)
    // and MUST NOT roll back the balance to $5,000.
    const afterGet = await call(playerBoxesHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
      query: { venue_id: String(VENUE_ID) },
    });
    expect(afterGet.statusCode).toBe(200);
    expect(afterGet.body.data.boxes[0].balance).toBe(6000);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('refuses POST deposit/withdraw/close with 409 DAY_CLOSED when the venue business day is closed', async () => {
    const todayKey = businessDateKey(new Date(), 'America/Chicago', 0);
    seedRoom(
      {
        commander_day_closes: [{ id: 'close-1', venue_id: VENUE_ID, close_date: todayKey }],
      },
      {
        player_boxes: [
          { id: BOX_UUID, box_number: '12', player_name: 'Doyle', balance: 5000, status: 'active', history: [] },
        ],
      },
      { room_open: false }
    );

    const res = await call(playerBoxesHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE_ID, action: 'deposit', box_id: BOX_UUID, amount: 500 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DAY_CLOSED');
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.player_boxes[0].balance).toBe(5000);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. pages/api/cashier/vault-markers.js — True Dual Custody, Server Cap & Closed Day
// ═════════════════════════════════════════════════════════════════════════════
describe('R6-1.2 pages/api/cashier/vault-markers.js', () => {
  beforeEach(() => {
    seedRoom(
      {},
      {
        marker_config: {
          default_member_limit_usd: 2000,
          max_member_limit_usd: 10000,
        },
        member_marker_limits: {
          'mem-vip-1': 1000,
        },
        player_markers: [],
      }
    );
  });

  it('blocks self-co-sign on issue_marker with 403 CO_SIGNER_IS_REQUESTER when manager uses own PIN', async () => {
    const res = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: {
        venue_id: VENUE_ID,
        action: 'issue_marker',
        player_name: 'High Roller',
        member_limit_usd: 5000,
        requested_amount_usd: 3000,
        manager_pin: MANAGER_A.pin, // Own PIN!
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CO_SIGNER_IS_REQUESTER');
    expect(res.body.error).toBe('A Different Manager Must Co-Sign This Action');
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.player_markers).toHaveLength(0);
  });

  it('blocks self-co-sign on reconcile_drop with 403 CO_SIGNER_IS_REQUESTER when manager uses own PIN', async () => {
    const res = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: {
        venue_id: VENUE_ID,
        action: 'reconcile_drop',
        expected_table_drop_usd: 5000,
        counted_drop_usd: 4000,
        manager_pin: MANAGER_A.pin, // Own PIN!
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('CO_SIGNER_IS_REQUESTER');
    expect(res.body.error).toBe('A Different Manager Must Co-Sign This Action');
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.drop_reconciliations || []).toHaveLength(0);
  });

  it('allows a DIFFERENT manager to co-sign a marker/drop', async () => {
    const res = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_A),
      body: {
        venue_id: VENUE_ID,
        action: 'issue_marker',
        player_name: 'High Roller',
        member_limit_usd: 5000,
        requested_amount_usd: 3000,
        manager_pin: MANAGER_B.pin, // Different manager!
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.marker.manager_pin_verified).toBe(true);
    expect(res.body.data.marker.manager_pin_actor).toBe('Blake Boss');
    expect(res.body.data.marker.credit_limit_override).toBe(true);
    expect(res.body.data.marker.server_policy_limit_usd).toBe(2000);
  });

  it('stops client-inflated member_limit_usd from bypassing server-stored member cap without second-person manager override', async () => {
    // Member mem-vip-1 has server-stored limit $1,000.
    // Cashier tries to issue $1,500 (BELOW $2,500 dual-signoff threshold!) by inflating member_limit_usd to $50,000.
    const noPin = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        action: 'issue_marker',
        member_id: 'mem-vip-1',
        player_name: 'Alice VIP',
        member_limit_usd: 50000,
        requested_amount_usd: 1500,
      },
    });
    expect(noPin.statusCode).toBe(403);
    expect(noPin.body.code).toBe('MANAGER_PIN_REQUIRED');
    expect(harness.db.tables.commander_venue_settings[0].desk_customization.tc_config.player_markers).toHaveLength(0);

    // Even WITH a second manager PIN, client-inflated member_limit_usd CANNOT exceed venue hard max ($10,000)
    const overHardMax = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        action: 'issue_marker',
        member_id: 'mem-vip-1',
        player_name: 'Alice VIP',
        member_limit_usd: 50000,
        requested_amount_usd: 15000,
        manager_pin: MANAGER_B.pin,
      },
    });
    expect(overHardMax.statusCode).toBe(400);
    expect(overHardMax.body.code).toBe('CREDIT_LIMIT_EXCEEDED');

    // A normal marker within server cap ($800 <= $1,000) does NOT persist client-inflated limit ($50,000)
    const withinCap = await call(vaultMarkersHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: {
        venue_id: VENUE_ID,
        action: 'issue_marker',
        member_id: 'mem-vip-1',
        player_name: 'Alice VIP',
        member_limit_usd: 50000,
        requested_amount_usd: 800,
      },
    });
    expect(withinCap.statusCode).toBe(200);
    expect(withinCap.body.data.marker.member_limit_usd).toBe(1000);
    expect(withinCap.body.data.marker.credit_limit_override).toBe(false);
  });

  it('refuses mutating vault/marker writes with 409 DAY_CLOSED when the business day is closed (GET remains 200)', async () => {
    const todayKey = businessDateKey(new Date(), 'America/Chicago', 0);
    seedRoom(
      {
        commander_day_closes: [{ id: 'close-2', venue_id: VENUE_ID, close_date: todayKey }],
      },
      {
        player_markers: [
          { id: 'm-open', player_name: 'Bob', amount_usd: 500, repaid_usd: 0, remaining_usd: 500, status: 'active', repayments: [] },
        ],
      },
      { room_open: false }
    );

    const h = await staffHeader(CASHIER);

    const getRes = await call(vaultMarkersHandler, { method: 'GET', headers: h, query: { venue_id: String(VENUE_ID) } });
    expect(getRes.statusCode).toBe(200);

    for (const payload of [
      { action: 'update_vault', cash_bills_usd: 1000 },
      { action: 'reconcile_drop', expected_table_drop_usd: 1000, counted_drop_usd: 1000 },
      { action: 'issue_marker', player_name: 'Bob', member_limit_usd: 1000, requested_amount_usd: 200 },
      { action: 'repay_marker', marker_id: 'm-open', amount_usd: 100 },
    ]) {
      const postRes = await call(vaultMarkersHandler, {
        method: 'POST',
        headers: h,
        body: { venue_id: VENUE_ID, ...payload },
      });
      expect(postRes.statusCode, payload.action).toBe(409);
      expect(postRes.body.code, payload.action).toBe('DAY_CLOSED');
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. pages/api/cashier/chip-preorder.js — Role Guard & Optimistic Status CAS
// ═════════════════════════════════════════════════════════════════════════════
describe('R6-1.3 pages/api/cashier/chip-preorder.js', () => {
  beforeEach(() => {
    seedRoom({
      commander_floor_calls: [
        {
          id: ORDER_UUID,
          venue_id: VENUE_ID,
          table_number: 5,
          reason: 'chip_fill',
          description:
            '[CHIP_PREORDER] ' +
            JSON.stringify({
              call_type: 'chip_runner',
              stage: 'requested',
              player_name: 'Phil Ivey',
              seat_number: 3,
              waitlist_id: null,
              denominations: { '5': 0, '25': 0, '100': 5 },
              total_amount: 500,
              notes: '',
            }),
          priority: 'high',
          status: 'pending',
          called_by: 'Casey Cashier',
          responded_by: null,
          responded_at: null,
          resolution: null,
          created_at: '2026-12-12T18:00:00.000Z',
        },
      ],
    });
  });

  it.each([
    ['dealer', DEALER],
    ['brush', BRUSH],
    ['security', SECURITY],
  ])('rejects %s role with 403 FORBIDDEN on GET, POST, and PATCH', async (_label, roleStaff) => {
    const h = await staffHeader(roleStaff);

    const getRes = await call(chipPreorderHandler, { method: 'GET', headers: h, query: { venue_id: String(VENUE_ID) } });
    expect(getRes.statusCode).toBe(403);
    expect(getRes.body.error.code).toBe('FORBIDDEN');

    const postRes = await call(chipPreorderHandler, {
      method: 'POST',
      headers: h,
      body: { venue_id: VENUE_ID, player_name: 'Test Player', total_amount: 300, table_number: 2 },
    });
    expect(postRes.statusCode).toBe(403);
    expect(postRes.body.error.code).toBe('FORBIDDEN');

    const patchRes = await call(chipPreorderHandler, {
      method: 'PATCH',
      headers: h,
      body: { venue_id: VENUE_ID, id: ORDER_UUID, stage: 'racked' },
    });
    expect(patchRes.statusCode).toBe(403);
    expect(patchRes.body.error.code).toBe('FORBIDDEN');
  });

  it('enforces .eq("status", existing.status) CAS on PATCH: concurrent status change returns 409', async () => {
    // Another worker transitions the order from pending -> cancelled right after our read
    raceOnRead(harness.db, 'commander_floor_calls', (rows) => {
      rows[0].status = 'cancelled';
    });

    const res = await call(chipPreorderHandler, {
      method: 'PATCH',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE_ID, id: ORDER_UUID, stage: 'racked' },
    });

    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('CONCURRENT_MODIFICATION');
    // Concurrent cancelled status MUST NOT have been overwritten with acknowledged
    expect(harness.db.tables.commander_floor_calls[0].status).toBe('cancelled');
  });

  it('allows authorized cashier/floor roles to transition when status has not changed', async () => {
    const res = await call(chipPreorderHandler, {
      method: 'PATCH',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE_ID, id: ORDER_UUID, stage: 'racked' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.order.stage).toBe('racked');
    expect(harness.db.tables.commander_floor_calls[0].status).toBe('acknowledged');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. pages/api/arena-ledger.js — Business-Day rolloverHour Support
// ═════════════════════════════════════════════════════════════════════════════
describe('R6-1.4 pages/api/arena-ledger.js', () => {
  it('respects venue rolloverHour (4 AM CST rollover at 02:30 AM CST Dec 12 stays on 2026-12-11)', async () => {
    // 2026-12-12T08:30:00.000Z === 2026-12-12 02:30:00 AM America/Chicago (CST, UTC-6)
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T08:30:00.000Z'));

    seedRoom(
      {
        commander_cash_transactions: [
          {
            id: 'tx-late-night',
            venue_id: VENUE_ID,
            type: 'buy_in',
            amount: 500,
            player_name: 'Night Owl',
            created_at: '2026-12-12T08:30:00.000Z', // 02:30 AM CST -> belongs to 2026-12-11 business day!
          },
          {
            id: 'tx-after-rollover',
            venue_id: VENUE_ID,
            type: 'buy_in',
            amount: 900,
            player_name: 'Early Bird',
            created_at: '2026-12-12T10:05:00.000Z', // 04:05 AM CST -> belongs to 2026-12-12 business day!
          },
        ],
      },
      { business_day_rollover_hour: 4 }
    );

    const res = await call(arenaLedgerHandler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { venue_id: String(VENUE_ID), date: 'today' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.business_date).toBe('2026-12-11');
    expect(res.body.data.rollover_hour).toBe(4);
    // 2026-12-11 business day with 4 AM CST rollover:
    // Start = 2026-12-11 04:00 CST = 2026-12-11T10:00:00.000Z
    // End   = 2026-12-12 04:00 CST = 2026-12-12T10:00:00.000Z
    expect(res.body.data.filters.from).toBe('2026-12-11T10:00:00.000Z');
    expect(res.body.data.filters.to).toBe('2026-12-12T10:00:00.000Z');
    // The 02:30 AM CST Dec 12 buy-in is INCLUDED on 2026-12-11; 04:05 AM CST Dec 12 is EXCLUDED!
    expect(res.body.data.entries.map((e) => e.source_id)).toEqual(['tx-late-night']);
    expect(res.body.data.summary.total_buy_ins).toBe(500);

    // Explicit YYYY-MM-DD query also applies the 4 AM rollover boundary
    const explicit = await call(arenaLedgerHandler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_A),
      query: { venue_id: String(VENUE_ID), from: '2026-12-11', to: '2026-12-11' },
    });
    expect(explicit.statusCode).toBe(200);
    expect(explicit.body.data.filters.from).toBe('2026-12-11T10:00:00.000Z');
    expect(explicit.body.data.filters.to).toBe('2026-12-12T10:00:00.000Z');
    expect(explicit.body.data.entries.map((e) => e.source_id)).toEqual(['tx-late-night']);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. Swallowed Supabase Error Hardening: auth.js (L682, L697) & billingState.js (L57, L59)
// ═════════════════════════════════════════════════════════════════════════════
describe('R6-1.5 Swallowed Supabase errors in auth.js and billingState.js', () => {
  beforeEach(() => {
    seedRoom();
  });

  it('auth.js (L682): captures commander_staff lookup error in Path 2 and fails closed with 503', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let subscriptionQueried = false;
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      if (table === 'commander_staff') {
        return makeQueryErrorBuilder({ message: 'commander_staff connection lost' });
      }
      if (table === 'commander_subscriptions') {
        subscriptionQueried = true;
      }
      return baseFrom(table);
    };

    const ownerSession = signStaffSession({
      user_id: OWNER_USER_ID,
      venue_id: VENUE_ID,
      role: 'owner',
    });
    const out = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(ownerSession) },
    });

    expect(out.staff).toBeUndefined();
    expect(out.error?.status).toBe(503);
    expect(out.error?.code).toBe('SESSION_CHECK_UNAVAILABLE');
    expect(subscriptionQueried).toBe(false);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('[commander/auth] Staff lookup error:'),
      'commander_staff connection lost'
    );
  });

  it('auth.js (L697): captures commander_subscriptions lookup error in Path 2 and fails closed with 503', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      if (table === 'commander_subscriptions') {
        return makeQueryErrorBuilder({ message: 'commander_subscriptions read timeout' });
      }
      return baseFrom(table);
    };

    const ownerSession = signStaffSession({
      user_id: OWNER_USER_ID,
      venue_id: VENUE_ID,
      role: 'owner',
    });
    const out = await verifyStaffSession({
      headers: { 'x-staff-session': JSON.stringify(ownerSession) },
    });

    expect(out.staff).toBeUndefined();
    expect(out.error?.status).toBe(503);
    expect(out.error?.code).toBe('SESSION_CHECK_UNAVAILABLE');
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('[commander/auth] Owner subscription lookup error:'),
      'commander_subscriptions read timeout'
    );
  });

  it('billingState.js (L57): surfaces poker_venues DB error instead of silently falling through or lying about missing owner', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sb = {
      from(table) {
        if (table === 'commander_subscriptions') {
          const b = {
            select: () => b,
            eq: () => b,
            limit: () => b,
            then: (ok, bad) => Promise.resolve({ data: [], error: null }).then(ok, bad),
          };
          return b;
        }
        if (table === 'poker_venues') {
          return makeQueryErrorBuilder({ message: 'poker_venues unavailable' });
        }
        throw new Error(`unexpected table query: ${table}`);
      },
    };

    const out = await applySubscription(sb, VENUE_ID, {
      id: 'sub_r6_1',
      status: 'active',
      tier: 'club',
      cents: 29900,
    });

    expect(out).toEqual({ ok: false, error: 'poker_venues unavailable' });
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('[billingState] Venue owner lookup error:'),
      'poker_venues unavailable'
    );
  });

  it('billingState.js (L59): surfaces commander_staff DB error instead of reporting Room Has No Owner Account', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sb = {
      from(table) {
        if (table === 'commander_subscriptions') {
          const b = {
            select: () => b,
            eq: () => b,
            limit: () => b,
            then: (ok, bad) => Promise.resolve({ data: [], error: null }).then(ok, bad),
          };
          return b;
        }
        if (table === 'poker_venues') {
          const b = {
            select: () => b,
            eq: () => b,
            maybeSingle: async () => ({ data: { claimed_by: null }, error: null }),
          };
          return b;
        }
        if (table === 'commander_staff') {
          return makeQueryErrorBuilder({ message: 'commander_staff unavailable' });
        }
        throw new Error(`unexpected table query: ${table}`);
      },
    };

    const out = await applySubscription(sb, VENUE_ID, {
      id: 'sub_r6_2',
      status: 'active',
      tier: 'club',
      cents: 29900,
    });

    expect(out).toEqual({ ok: false, error: 'commander_staff unavailable' });
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('[billingState] Staff owner lookup error:'),
      'commander_staff unavailable'
    );
  });
});
