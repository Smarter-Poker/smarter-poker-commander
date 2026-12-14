/**
 * Phase 4 Lane P2 Regression & Law Suite:
 *   1. High-value manual card-time threshold escalation (settings + members/[id]).
 *   2. Linked-player transparent balance notifications (commander_notifications).
 *   3. Bulk seated-player outage / promo card-time credit API (idempotent per member).
 *   4. Authenticated Card-Time Receipt UUID verification in /api/public/verify-receipt.
 *   5. UI source contracts (members/[id], cashier 4-digit PIN, tables bulk credit, verify-receipt).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const broadcastTableSyncMock = vi.hoisted(() => vi.fn(async () => undefined));
const logActionMock = vi.hoisted(() => vi.fn(async () => null));

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: logActionMock,
  logAudit: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: 'settings_update' },
}));
vi.mock('../../src/lib/commander/tableTabletAuth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    broadcastTableSync: broadcastTableSyncMock,
  };
});

const { default: memberHandler } = await import('../../pages/api/members/[id].js');
const { default: settingsHandler } = await import('../../pages/api/settings.js');
const { default: bulkCreditHandler, deriveMemberOperationId } = await import('../../pages/api/members/bulk-time-credit.js');
const { default: verifyReceiptHandler } = await import('../../pages/api/public/verify-receipt.js');
const { signReceiptVerificationToken } = await import('../../src/lib/commander/receiptVerification.js');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const VENUE_ID = 1996;
const OTHER_VENUE_ID = 2002;
const MEMBER_1 = '91fcef16-fb23-4b12-a771-4f1e9b769e01';
const MEMBER_2 = '91fcef16-fb23-4b12-a771-4f1e9b769e02';
const MEMBER_3 = '91fcef16-fb23-4b12-a771-4f1e9b769e03';
const USER_1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const USER_2 = 'bbbbbbbb-2222-4222-8222-222222222222';

const OWNER = staffRow('3e4aad30-66a3-485e-a8b0-674e825084df', VENUE_ID, 'owner', { display_name: 'Dan Owner' });
const MANAGER = staffRow('6f14a5b2-4e78-43b5-9713-7a5bc918d221', VENUE_ID, 'manager', { display_name: 'Morgan Manager' });
const ADMIN = staffRow('9b3120fa-a8ff-4c77-9976-3ea93d8b24f2', VENUE_ID, 'admin', { display_name: 'Alex Admin' });
const CASHIER = staffRow('a8fca6c0-aaa2-478c-a739-5e56af5d013f', VENUE_ID, 'cashier', { display_name: 'Pat Cashier' });
const FLOOR = staffRow('d2a3c740-41cf-4c0f-9e94-419c5d582e18', VENUE_ID, 'floor', { display_name: 'Sam Floor' });
const DUALRATE = staffRow('c1a3c740-41cf-4c0f-9e94-419c5d582e19', VENUE_ID, 'dualrate', { display_name: 'Riley Dual' });
const OTHER_MANAGER = staffRow('7a22b4c1-4e78-43b5-9713-7a5bc918d999', OTHER_VENUE_ID, 'manager', { display_name: 'Other Manager' });

const OP_1 = '11111111-1111-4111-8111-111111111111';
const OP_2 = '22222222-2222-4222-8222-222222222222';
const OP_3 = '33333333-3333-4333-8333-333333333333';
const OP_4 = '44444444-4444-4444-8444-444444444444';
const BATCH_1 = '55555555-5555-4555-8555-555555555555';
const BATCH_2 = '66666666-6666-4666-8666-666666666666';
const RECEIPT_1 = '42525916-e87a-4bd1-a437-844c1fcf4b28';
const RECEIPT_2 = '52525916-e87a-4bd1-a437-844c1fcf4b29';
const RECEIPT_OTHER = '62525916-e87a-4bd1-a437-844c1fcf4b30';

function installCardMinutesRpc(storedByOp) {
  let seq = 0;
  harness.db.rpcHandlers.commander_adjust_card_minutes = (args) => {
    const row = harness.db.tables.commander_members.find(
      (m) => m.id === args.p_member && m.venue_id === args.p_venue,
    );
    if (!row) return { data: null, error: { code: '22023', message: 'Member not found' } };
    if (storedByOp.has(args.p_operation)) {
      return {
        data: {
          member: { ...row },
          receipt: { ...storedByOp.get(args.p_operation) },
          replayed: true,
        },
        error: null,
      };
    }
    const before = Number(row.time_balance_minutes || 0);
    const next = args.p_kind === 'reversal' ? before - 60 : before + Number(args.p_delta || 0);
    if (next < 0) {
      return { data: null, error: { code: '22023', message: 'Insufficient card time' } };
    }
    row.time_balance_minutes = next;
    seq += 1;
    const receipt = {
      id: `rcpt-seq-${seq}`,
      member_number: row.member_number,
      before_minutes: before,
      after_minutes: next,
      reason: args.p_reason,
      kind: args.p_kind,
      actor_id: args.p_actor,
      actor_name: args.p_actor_name,
      reverses_id: args.p_reverses || null,
      created_at: '2026-12-13T19:00:00.000Z',
    };
    storedByOp.set(args.p_operation, receipt);
    return {
      data: {
        member: { ...row },
        receipt,
        replayed: false,
      },
      error: null,
    };
  };
}

describe('1. High-value manual card-time threshold guardrail & settings persistence', () => {
  let storedByOp;

  beforeEach(() => {
    broadcastTableSyncMock.mockClear();
    logActionMock.mockClear();
    storedByOp = new Map();
    harness.reset({
      commander_staff: [OWNER, MANAGER, ADMIN, CASHIER, FLOOR, DUALRATE, OTHER_MANAGER],
      poker_venues: [{ id: VENUE_ID, name: 'Club JAQK', commander_tier: 'club' }],
      commander_venue_settings: [{ venue_id: VENUE_ID, manual_time_manager_threshold_minutes: 240, desk_customization: { tc_config: {} } }],
      commander_members: [{
        id: MEMBER_1,
        venue_id: VENUE_ID,
        user_id: USER_1,
        member_number: 'CLUB-0042',
        first_name: 'Jane',
        last_name: 'Player',
        time_balance_minutes: 120,
        membership_status: 'active',
        notes: null,
      }],
      commander_notifications: [],
      commander_table_sessions: [],
      profiles: [{ id: USER_1, username: 'jane_p', display_name: 'Jane P', full_name: 'Jane Player' }],
    });
    installCardMinutesRpc(storedByOp);
  });

  const putMember = async (staff, body, extraHeaders = {}) => call(memberHandler, {
    method: 'PUT',
    query: { id: MEMBER_1 },
    headers: { ...(await staffHeader(staff)), ...extraHeaders },
    body,
  });

  it('rejects cashier/floor/dualrate adding >= 240m with 403 MANAGER_REQUIRED while allowing 180m and allowing managers at 240m+', async () => {
    for (const nonMgr of [CASHIER, FLOOR, DUALRATE]) {
      const denied = await putMember(nonMgr, {
        time_balance_delta: 240,
        card_action: 'manual_add',
        card_operation_id: OP_1,
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.body.code).toBe('MANAGER_REQUIRED');
      expect(denied.body.error).toBe('Adjustments Of 240 Minutes Or More Require Manager PIN');
    }

    // Cashier adding 180m (< 240m default threshold) succeeds
    const cashierUnder = await putMember(CASHIER, {
      time_balance_delta: 180,
      card_action: 'manual',
      card_operation_id: OP_1,
    });
    expect(cashierUnder.statusCode).toBe(200);
    expect(cashierUnder.body.data.high_value).toBe(false);
    expect(cashierUnder.body.data.manager_threshold_minutes).toBe(240);

    // Manager adding 240m succeeds with high_value: true
    const mgrHigh = await putMember(MANAGER, {
      time_balance_delta: 240,
      card_action: 'manual_add',
      card_operation_id: OP_2,
    });
    expect(mgrHigh.statusCode).toBe(200);
    expect(mgrHigh.body.data.high_value).toBe(true);
    expect(mgrHigh.body.data.manager_threshold_minutes).toBe(240);

    // Cashier terminal with valid Manager PIN override adding 300m succeeds
    const mgrOverride = (await staffHeader(OWNER))['x-staff-session'];
    const cashierWithOverride = await putMember(
      CASHIER,
      { time_balance_delta: 300, card_action: 'manual', card_operation_id: OP_3 },
      { 'x-staff-override': mgrOverride },
    );
    expect(cashierWithOverride.statusCode).toBe(200);
    expect(cashierWithOverride.body.data.high_value).toBe(true);
  });

  it('respects custom venue threshold in GET/PUT /api/members/[id] and degrades gracefully if settings query rejects', async () => {
    harness.db.tables.commander_venue_settings[0].manual_time_manager_threshold_minutes = 90;
    harness.db.tables.commander_venue_settings[0].desk_customization = {
      tc_config: { manual_time_manager_threshold_minutes: 90 },
    };

    const getRes = await call(memberHandler, {
      method: 'GET',
      query: { id: MEMBER_1 },
      headers: await staffHeader(CASHIER),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.manager_threshold_minutes).toBe(90);

    // 90m now blocked for cashier
    const denied90 = await putMember(CASHIER, {
      time_balance_delta: 90,
      card_action: 'manual',
      card_operation_id: OP_1,
    });
    expect(denied90.statusCode).toBe(403);
    expect(denied90.body.code).toBe('MANAGER_REQUIRED');
    expect(denied90.body.error).toBe('Adjustments Of 90 Minutes Or More Require Manager PIN');

    // 60m allowed for cashier
    const ok60 = await putMember(CASHIER, {
      time_balance_delta: 60,
      card_action: 'manual',
      card_operation_id: OP_2,
    });
    expect(ok60.statusCode).toBe(200);
    expect(ok60.body.data.high_value).toBe(false);
    expect(ok60.body.data.manager_threshold_minutes).toBe(90);

    // Rejecting PromiseLike commander_venue_settings falls back to 240 cleanly (zero crash)
    const baseFrom = harness.db.client.from;
    harness.db.client.from = (table) => {
      if (table !== 'commander_venue_settings') return baseFrom(table);
      const b = baseFrom(table);
      b.maybeSingle = () => ({
        then(_ok, bad) {
          return Promise.reject(new Error('db timeout')).then(_ok, bad);
        },
      });
      return b;
    };

    const fallbackGet = await call(memberHandler, {
      method: 'GET',
      query: { id: MEMBER_1 },
      headers: await staffHeader(CASHIER),
    });
    expect(fallbackGet.statusCode).toBe(200);
    expect(fallbackGet.body.data.manager_threshold_minutes).toBe(240);
  });

  it('allows MANAGER_ROLES to read/update manual_time_manager_threshold_minutes in /api/settings and rejects invalid bounds', async () => {
    // Reject out-of-range values
    const lowRes = await call(settingsHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER),
      body: { manual_time_manager_threshold_minutes: 10 },
    });
    expect(lowRes.statusCode).toBe(400);

    const highRes = await call(settingsHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER),
      body: { manual_time_manager_threshold_minutes: 20000 },
    });
    expect(highRes.statusCode).toBe(400);

    // Cashier cannot update venue settings
    const cashierPut = await call(settingsHandler, {
      method: 'PUT',
      headers: await staffHeader(CASHIER),
      body: { manual_time_manager_threshold_minutes: 180 },
    });
    expect(cashierPut.statusCode).toBe(403);

    // Mock the desk-key CAS RPC used by settings.js
    harness.db.rpcHandlers.commander_patch_desk_customization_if_unchanged = (args) => {
      const row = harness.db.tables.commander_venue_settings.find((r) => r.venue_id === args.p_venue_id);
      if (row) {
        row.desk_customization = {
          ...(row.desk_customization || {}),
          tc_config: args.p_value,
        };
      }
      return { data: { updated: true, updated_at: new Date().toISOString() }, error: null };
    };

    const okPut = await call(settingsHandler, {
      method: 'PUT',
      headers: await staffHeader(ADMIN),
      body: { manual_time_manager_threshold_minutes: 60 },
    });
    expect(okPut.statusCode).toBe(200);
    expect(okPut.body.data.manual_time_manager_threshold_minutes).toBe(60);
    // Persisted directly to top-level column (not shadowed by NOT NULL DEFAULT 240)
    expect(harness.db.tables.commander_venue_settings[0].manual_time_manager_threshold_minutes).toBe(60);

    const getRes = await call(settingsHandler, {
      method: 'GET',
      headers: await staffHeader(CASHIER),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.manual_time_manager_threshold_minutes).toBe(60);

    // Lowered threshold (60m) is immediately enforced on PUT /api/members/[id]
    const blockedAtLowered = await putMember(CASHIER, {
      card_action: 'manual_add',
      time_balance_delta: 60,
      card_operation_id: OP_1,
    });
    expect(blockedAtLowered.statusCode).toBe(403);
    expect(blockedAtLowered.body.code).toBe('MANAGER_REQUIRED');
  });
});

describe('2. Linked-player transparent balance notifications in commander_notifications', () => {
  let storedByOp;

  beforeEach(() => {
    storedByOp = new Map();
    harness.reset({
      commander_staff: [OWNER, MANAGER, CASHIER],
      commander_venue_settings: [{ venue_id: VENUE_ID, desk_customization: { tc_config: {} } }],
      commander_members: [
        {
          id: MEMBER_1,
          venue_id: VENUE_ID,
          user_id: USER_1,
          member_number: 'CLUB-0042',
          first_name: 'Jane',
          last_name: 'Player',
          time_balance_minutes: 120,
          membership_status: 'active',
        },
        {
          id: MEMBER_2,
          venue_id: VENUE_ID,
          user_id: null,
          member_number: 'CLUB-0099',
          first_name: 'Unlinked',
          last_name: 'Guest',
          time_balance_minutes: 60,
          membership_status: 'active',
        },
      ],
      commander_notifications: [],
      commander_table_sessions: [],
      profiles: [{ id: USER_1, username: 'jane_p', display_name: 'Jane P' }],
    });
    installCardMinutesRpc(storedByOp);
  });

  it('inserts an in-app notification on fresh add/deduct/reversal for linked members, skips on replay and unlinked members, and never fails RPC on insert error', async () => {
    const fresh = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_1 },
      headers: await staffHeader(MANAGER),
      body: { time_balance_delta: 60, card_action: 'manual', card_operation_id: OP_1 },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.body.data.replayed).toBe(false);
    expect(harness.db.tables.commander_notifications).toHaveLength(1);
    expect(harness.db.tables.commander_notifications[0]).toMatchObject({
      venue_id: VENUE_ID,
      player_id: USER_1,
      notification_type: 'custom',
      channel: 'in_app',
      status: 'sent',
      metadata: {
        sub_type: 'card_time_adjusted',
        member_id: MEMBER_1,
        delta_minutes: 60,
        before_minutes: 120,
        after_minutes: 180,
        kind: 'manual',
      },
    });
    expect(harness.db.tables.commander_notifications[0].message).toContain('+60m');
    expect(harness.db.tables.commander_notifications[0].message).toContain('2h 0m -> 3h 0m');

    // Replay with same operation_id does NOT duplicate notification
    const replay = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_1 },
      headers: await staffHeader(MANAGER),
      body: { time_balance_delta: 60, card_action: 'manual', card_operation_id: OP_1 },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data.replayed).toBe(true);
    expect(harness.db.tables.commander_notifications).toHaveLength(1);

    // Unlinked member (user_id: null) writes zero notifications
    const unlinkedRes = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_2 },
      headers: await staffHeader(MANAGER),
      body: { time_balance_delta: 30, card_action: 'manual', card_operation_id: OP_2 },
    });
    expect(unlinkedRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_notifications).toHaveLength(1);

    // Failing commander_notifications insert never breaks the main RPC response
    harness.db.failTables.commander_notifications = true;
    const resilient = await call(memberHandler, {
      method: 'PUT',
      query: { id: MEMBER_1 },
      headers: await staffHeader(MANAGER),
      body: { time_balance_delta: -30, card_action: 'manual_deduct', card_operation_id: OP_3 },
    });
    expect(resilient.statusCode).toBe(200);
    expect(resilient.body.success).toBe(true);
    expect(resilient.body.data.member.time_balance_minutes).toBe(150);
  });
});

describe('3. POST /api/members/bulk-time-credit (RBAC, idempotency, table filter, sync, audit)', () => {
  let storedByOp;

  beforeEach(() => {
    broadcastTableSyncMock.mockClear();
    storedByOp = new Map();
    harness.reset({
      commander_staff: [OWNER, MANAGER, ADMIN, CASHIER, FLOOR, OTHER_MANAGER],
      commander_members: [
        {
          id: MEMBER_1,
          venue_id: VENUE_ID,
          user_id: USER_1,
          member_number: 'CLUB-001',
          first_name: 'Alice',
          last_name: 'One',
          time_balance_minutes: 60,
          membership_status: 'active',
        },
        {
          id: MEMBER_2,
          venue_id: VENUE_ID,
          user_id: USER_2,
          member_number: 'CLUB-002',
          first_name: 'Bob',
          last_name: 'Two',
          time_balance_minutes: 90,
          membership_status: 'active',
        },
        {
          id: MEMBER_3,
          venue_id: VENUE_ID,
          user_id: null,
          member_number: 'CLUB-003',
          first_name: 'Cara',
          last_name: 'Three',
          time_balance_minutes: 30,
          membership_status: 'active',
        },
      ],
      commander_table_sessions: [
        { id: 's-1', venue_id: VENUE_ID, member_id: MEMBER_1, player_name: 'Alice One', table_number: 2, seat_number: 1, status: 'active' },
        { id: 's-2', venue_id: VENUE_ID, member_id: MEMBER_2, player_name: 'Bob Two', table_number: 2, seat_number: 4, status: 'paused' },
        { id: 's-dup', venue_id: VENUE_ID, member_id: MEMBER_2, player_name: 'Bob Two', table_number: 2, seat_number: 5, status: 'active' },
        { id: 's-walkin', venue_id: VENUE_ID, member_id: null, player_name: 'Walk-In Guest', table_number: 2, seat_number: 6, status: 'active' },
        { id: 's-3', venue_id: VENUE_ID, member_id: MEMBER_3, player_name: 'Cara Three', table_number: 5, seat_number: 3, status: 'meal_break' },
        { id: 's-ended', venue_id: VENUE_ID, member_id: 'ended-member-id', player_name: 'Left Already', table_number: 5, seat_number: 8, status: 'ended' },
      ],
      commander_notifications: [],
      commander_audit_logs: [],
    });
    installCardMinutesRpc(storedByOp);
  });

  it('enforces auth, MANAGER_ROLES RBAC, Manager PIN override, and input validation', async () => {
    expect((await call(bulkCreditHandler, { method: 'GET' })).statusCode).toBe(405);
    expect((await call(bulkCreditHandler, { method: 'POST', body: { minutes: 30, batch_operation_id: BATCH_1 } })).statusCode).toBe(401);

    const cashierDenied = await call(bulkCreditHandler, {
      method: 'POST',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE_ID, minutes: 30, batch_operation_id: BATCH_1 },
    });
    expect(cashierDenied.statusCode).toBe(403);
    expect(cashierDenied.body.code).toBe('MANAGER_REQUIRED');

    // Cross-venue manager override denied
    const crossOverride = (await staffHeader(OTHER_MANAGER))['x-staff-session'];
    const crossRes = await call(bulkCreditHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER)), 'x-staff-override': crossOverride },
      body: { venue_id: VENUE_ID, minutes: 30, batch_operation_id: BATCH_1 },
    });
    expect(crossRes.statusCode).toBe(403);

    // Validation bounds
    expect((await call(bulkCreditHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_ID, minutes: 0, batch_operation_id: BATCH_1 },
    })).statusCode).toBe(400);

    expect((await call(bulkCreditHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_ID, minutes: 1441, batch_operation_id: BATCH_1 },
    })).statusCode).toBe(400);

    expect((await call(bulkCreditHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: { venue_id: VENUE_ID, minutes: 30, batch_operation_id: 'not-a-uuid' },
    })).statusCode).toBe(400);
  });

  it('credits all seated linked members once, skips walk-ins/ended, is 100% idempotent on retry, broadcasts per table, and logs audit + notifications', async () => {
    const opA1 = deriveMemberOperationId(BATCH_1, MEMBER_1);
    const opA2 = deriveMemberOperationId(BATCH_1, MEMBER_1);
    const opB = deriveMemberOperationId(BATCH_1, MEMBER_2);
    expect(opA1).toBe(opA2);
    expect(opA1).not.toBe(opB);
    expect(opA1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

    // Cashier terminal with valid same-venue Manager PIN override
    const mgrOverride = (await staffHeader(MANAGER))['x-staff-session'];
    const first = await call(bulkCreditHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(CASHIER)), 'x-staff-override': mgrOverride },
      body: {
        venue_id: VENUE_ID,
        minutes: 30,
        reason: 'Brief Power Outage',
        table_number: null,
        batch_operation_id: BATCH_1,
      },
    });
    expect(first.statusCode).toBe(200);
    expect(first.body.success).toBe(true);
    expect(first.body.data).toMatchObject({
      credited_count: 3,
      replayed_count: 0,
      failed_count: 0,
      skipped_walkin_count: 1,
      total_minutes_credited: 90,
      affected_tables: [2, 5],
    });
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_1).time_balance_minutes).toBe(90);
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_2).time_balance_minutes).toBe(120);
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_3).time_balance_minutes).toBe(60);

    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(2);
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 2,
      reason: 'member_card_time_updated',
    });
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 5,
      reason: 'member_card_time_updated',
    });

    // Two linked members received in-app notifications (MEMBER_3 has user_id: null)
    expect(harness.db.tables.commander_notifications).toHaveLength(2);
    expect(logActionMock).toHaveBeenCalledWith(
      { action: 'bulk_card_time_credit', category: 'cashier' },
      expect.objectContaining({
        venueId: VENUE_ID,
        metadata: expect.objectContaining({
          category_detail: 'cashier',
          batch_operation_id: BATCH_1,
          credited_count: 3,
          total_minutes_credited: 90,
        }),
      }),
    );

    // Retrying exact same batch_operation_id is 100% idempotent
    broadcastTableSyncMock.mockClear();
    const retry = await call(bulkCreditHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER),
      body: {
        venue_id: VENUE_ID,
        minutes: 30,
        reason: 'Brief Power Outage',
        table_number: null,
        batch_operation_id: BATCH_1,
      },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.body.data).toMatchObject({
      credited_count: 0,
      replayed_count: 3,
      failed_count: 0,
      total_minutes_credited: 0,
      affected_tables: [2, 5],
    });
    expect(broadcastTableSyncMock).not.toHaveBeenCalled();
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_1).time_balance_minutes).toBe(90);
    expect(harness.db.tables.commander_notifications).toHaveLength(2);
  });

  it('filters to a single table_number when specified', async () => {
    const res = await call(bulkCreditHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: VENUE_ID,
        minutes: 60,
        table_number: 5,
        batch_operation_id: BATCH_2,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      credited_count: 1,
      replayed_count: 0,
      failed_count: 0,
      total_minutes_credited: 60,
      affected_tables: [5],
    });
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_1).time_balance_minutes).toBe(60);
    expect(harness.db.tables.commander_members.find((m) => m.id === MEMBER_3).time_balance_minutes).toBe(90);
    expect(broadcastTableSyncMock).toHaveBeenCalledTimes(1);
    expect(broadcastTableSyncMock).toHaveBeenCalledWith({
      venueId: VENUE_ID,
      tableNumber: 5,
      reason: 'member_card_time_updated',
    });
  });
});

describe('4. GET /api/public/verify-receipt card-time receipt UUID verification + HMAC compatibility', () => {
  beforeEach(() => {
    harness.reset({
      commander_staff: [MANAGER, CASHIER, OTHER_MANAGER],
      poker_venues: [
        { id: VENUE_ID, name: 'Club JAQK' },
        { id: OTHER_VENUE_ID, name: 'Other Room' },
      ],
      commander_members: [
        { id: MEMBER_1, venue_id: VENUE_ID, first_name: 'Jane', last_name: 'Player', member_number: 'CLUB-0042' },
      ],
      commander_card_time_receipts: [
        {
          id: RECEIPT_1,
          venue_id: VENUE_ID,
          member_id: MEMBER_1,
          member_number: 'CLUB-0042',
          before_minutes: 120,
          after_minutes: 180,
          actor_id: CASHIER.id,
          actor_name: 'Pat Cashier',
          reason: 'Manual time addition',
          kind: 'manual',
          reverses_id: null,
          created_at: '2026-12-13T18:00:00.000Z',
        },
        {
          id: RECEIPT_2,
          venue_id: VENUE_ID,
          member_id: MEMBER_1,
          member_number: 'CLUB-0042',
          before_minutes: 180,
          after_minutes: 240,
          actor_id: CASHIER.id,
          actor_name: 'Pat Cashier',
          reason: 'Duplicate click',
          kind: 'manual',
          reverses_id: null,
          created_at: '2026-12-13T18:10:00.000Z',
        },
        {
          id: '72525916-e87a-4bd1-a437-844c1fcf4b31',
          venue_id: VENUE_ID,
          member_id: MEMBER_1,
          member_number: 'CLUB-0042',
          before_minutes: 240,
          after_minutes: 180,
          actor_id: MANAGER.id,
          actor_name: 'Morgan Manager',
          reason: 'Card adjustment reversal',
          kind: 'reversal',
          reverses_id: RECEIPT_2,
          created_at: '2026-12-13T18:15:00.000Z',
        },
        {
          id: RECEIPT_OTHER,
          venue_id: OTHER_VENUE_ID,
          member_id: MEMBER_2,
          member_number: 'OTH-999',
          before_minutes: 60,
          after_minutes: 120,
          actor_id: OTHER_MANAGER.id,
          actor_name: 'Other Manager',
          reason: 'Other venue receipt',
          kind: 'manual',
          reverses_id: null,
          created_at: '2026-12-13T18:00:00.000Z',
        },
      ],
      commander_high_hands: [
        { id: 'hh-1', venue_id: VENUE_ID, player_name: 'Jane Player', prize_amount: 250, status: 'paid', hand_rank: 'Quad Aces', created_at: '2026-12-13T18:00:00.000Z' },
      ],
      commander_audit_logs: [],
      commander_venue_settings: [],
    });
  });

  it('rejects unauthenticated callers with 401 (zero PII leak), rejects malformed UUID with 400, and hides cross-venue receipts with 404', async () => {
    const unauth = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { card_time_receipt_id: RECEIPT_1 },
    });
    expect(unauth.statusCode).toBe(401);
    expect(JSON.stringify(unauth.body)).not.toContain('Jane');
    expect(JSON.stringify(unauth.body)).not.toContain('CLUB-0042');

    const badUuid = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { card_time_receipt_id: 'not-a-valid-uuid' },
      headers: await staffHeader(CASHIER),
    });
    expect(badUuid.statusCode).toBe(400);
    expect(badUuid.body.error.code).toBe('INVALID_RECEIPT_ID');

    const crossVenue = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { card_time_receipt_id: RECEIPT_OTHER },
      headers: await staffHeader(CASHIER),
    });
    expect(crossVenue.statusCode).toBe(404);
    expect(JSON.stringify(crossVenue.body)).not.toContain('OTH-999');

    // Non-desk role (dealer) cannot verify card time receipts
    const DEALER_ONLY = staffRow('99999999-9999-4999-8999-999999999991', VENUE_ID, 'dealer');
    harness.db.tables.commander_staff.push(DEALER_ONLY);
    const dealerForbidden = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { card_time_receipt_id: RECEIPT_1 },
      headers: await staffHeader(DEALER_ONLY),
    });
    expect(dealerForbidden.statusCode).toBe(403);
    expect(dealerForbidden.body.error.code).toBe('FORBIDDEN');
  });

  it('verifies active and reversed card-time receipts accurately for authenticated same-venue staff without breaking HMAC tokens', async () => {
    const activeRes = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { card_time_receipt_id: RECEIPT_1 },
      headers: await staffHeader(CASHIER),
    });
    expect(activeRes.statusCode).toBe(200);
    expect(activeRes.headers['cache-control']).toBe('private, no-store');
    expect(activeRes.body.data).toMatchObject({
      authentic: true,
      type: 'card_time',
      reversed: false,
      status: 'active',
      venue_name: 'Club JAQK',
      receipt: {
        id: RECEIPT_1,
        member_id: MEMBER_1,
        member_name: 'Jane Player',
        member_number: 'CLUB-0042',
        before_minutes: 120,
        after_minutes: 180,
        delta_minutes: 60,
        actor_name: 'Pat Cashier',
        reason: 'Manual time addition',
      },
    });

    const reversedRes = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { card_time_receipt_id: RECEIPT_2 },
      headers: await staffHeader(MANAGER),
    });
    expect(reversedRes.statusCode).toBe(200);
    expect(reversedRes.body.data).toMatchObject({
      authentic: true,
      type: 'card_time',
      reversed: true,
      status: 'reversed',
      receipt: {
        id: RECEIPT_2,
        reversed_by_id: '72525916-e87a-4bd1-a437-844c1fcf4b31',
        reversed_by_actor: 'Morgan Manager',
      },
    });

    // Existing HMAC path remains intact
    const hmacToken = signReceiptVerificationToken({ k: 'hh', id: 'hh-1', v: VENUE_ID, a: 25000 });
    const hmacRes = await call(verifyReceiptHandler, {
      method: 'GET',
      query: { t: hmacToken },
    });
    expect(hmacRes.statusCode).toBe(200);
    expect(hmacRes.headers['cache-control']).toBe('no-store');
    expect(hmacRes.body.data).toMatchObject({
      authentic: true,
      kind: 'hh',
      amount: 250,
    });
  });
});

describe('5. Source contracts for Lane P2 UI surfaces and strict 4-digit PIN enforcement', () => {
  it('pages/commander/members/[id].js has zero unregistered modal backdrops, recovery banner, deep-link, high-value escalation & 4-digit PIN', () => {
    const src = readRepo('pages/commander/members/[id].js');
    expect(src).not.toMatch(/\bfixed\b.*\binset-0\b/);
    expect(src).toContain('<SatinDialog');
    expect(src).toContain('id="member-card-preview"');
    expect(src).toContain('Previous Adjustment Unconfirmed - Retry Safely With Same Key Or Discard');
    expect(src).toContain('Retry Safely');
    expect(src).toContain('Discard Pending Key');
    expect(src).toContain('router.query.expand');
    expect(src).toContain('router.query.receipt');
    expect(src).toContain("expandVal !== 'card-time'");
    expect(src).toContain('Manager PIN Required (${managerThresholdMinutes}m+ Threshold)');
    expect(src).toContain('Verify Manager PIN');
    expect(src).toContain('pinLength={4}');
    expect(src).not.toContain('window.open(');
    expect(src).not.toMatch(/[\u2013\u2014]/);
  });

  it('cashier.js, CashierSecondaryModals.jsx, BulkTimeCreditModal.jsx, tables.js, verify-receipt.js & cardTimeSlip.js meet all Phase 4 Lane P2 contracts', () => {
    const cashier = readRepo('pages/commander/cashier.js');
    const modals = readRepo('src/components/commander/cashier/CashierSecondaryModals.jsx');
    const bulkModal = readRepo('src/components/commander/tables/BulkTimeCreditModal.jsx');
    const tables = readRepo('pages/commander/tables.js');
    const verifyPage = readRepo('pages/commander/verify-receipt.js');
    const slip = readRepo('src/lib/commander/cardTimeSlip.js');
    const settingsPage = readRepo('pages/commander/settings.js');

    // Strict 4-digit cashier PIN
    expect(cashier).toContain('if (!/^\\d{4}$/.test(clean) || clean.length !== 4)');
    expect(cashier).toContain("setPinError('Enter 4-Digit PIN')");
    expect(modals).toContain('[0, 1, 2, 3]');
    expect(modals).not.toContain('[0, 1, 2, 3, 4, 5]');
    expect(modals).toContain('pinDigits.length === 4');

    // Bulk time credit modal + tables lazy dynamic wiring
    expect(bulkModal).toContain('id="bulk-time-credit"');
    expect(bulkModal).toContain('pinLength={4}');
    expect(bulkModal).toContain('purpose="override"');
    expect(bulkModal).not.toMatch(/[\u2013\u2014]/);
    expect(tables).toContain("dynamic(() => import('../../src/components/commander/tables/BulkTimeCreditModal'), { ssr: false })");
    expect(tables).toContain('Bulk Time Credit');

    // Verify receipt card-time lookup & slip
    expect(verifyPage).toContain('card_time_receipt_id');
    expect(verifyPage).toContain('Card Time Receipt ID');
    expect(verifyPage).toContain('verify-card-time-result');
    expect(verifyPage).not.toMatch(/[\u2013\u2014]/);
    expect(slip).toContain('Verify Receipt ID');
    expect(slip).not.toContain('window.open(');
    expect(slip).not.toMatch(/[\u2013\u2014]/);

    // Settings UI field
    expect(readRepo('src/components/commander/settings/SettingsSecondarySections.jsx')).toContain('Manager PIN Threshold For Card Time (Minutes)');
    expect(settingsPage).toContain('manual_time_manager_threshold_minutes');
  });
});
