/**
 * R5-2 Regression & Hardening Test Suite:
 *   1. Financial rollback RPC error handling + audit trail on:
 *      - POST  /api/time-billing/sessions/[id]/payment (comp & prepaid time rollbacks)
 *      - POST  /api/kiosk/buy-time (credit transfer rollback)
 *      - PATCH /api/time-billing/sessions/[id] (add_time rollback)
 *      - POST  /api/time-billing/sessions (start session rollback)
 *      - GET   /api/tournaments/[id]/clock & floor-view (commander_clock_write backfill logging)
 *   2. Permanent scanner hardening (`scripts/scan-swallowed-supabase-errors.mjs`):
 *      - Flags unassigned `await supabase.rpc(...)`, multi-line `.rpc(...)`, and `void supabase.rpc(...)`
 *      - Repo-wide scan returns 0 violations
 *   3. Role-escalation 403 enforcement (dealer/security/brush -> 403; authorized roles -> allowed):
 *      - POST /api/marketplace/dealers/[id]/book
 *      - POST /api/marketplace/equipment/[id]/rent
 *      - POST & PATCH /api/marketplace/dealers
 *      - PATCH /api/sessions/[id] (financial/override fields)
 *      - POST /api/tournaments/[id]/entries/[entryId]/restore
 *      - POST /api/tournaments/[id]/hand-for-hand (GET still allowed for dealer)
 *      - POST /api/tournaments/[id]/notify-alternates
 *      - POST /api/tournaments/[id]/convert-waitlist
 *      - POST / PATCH / DELETE /api/freerolls/[id]/qualifications
 *      - POST /api/games/[id]/must-move-notify
 *   4. Input validation hardening:
 *      - PUT /api/high-hands/[id] (pay & verify) & POST /api/high-hands reject negative/NaN prize_amount with 400
 *      - POST /api/tournaments/[id]/my-chips rejects negative/NaN/blank/boolean chips with 400
 *   5. GET rate limiting (`LIMITS.read`) on `/api/members` & `/api/members/[id]`
 *   6. `pages/api/settings.js` `report_presets` leak & clobber fix (GET strips for all roles; PUT preserves)
 *   7. `runInBatches` (`src/lib/commander/batchAsync.js`) bounded concurrency, ordering & error propagation
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import {
  scanSwallowedSupabaseErrors,
  scanSwallowedSupabaseErrorsInSource,
} from '../../scripts/scan-swallowed-supabase-errors.mjs';
import { runInBatches } from '../../src/lib/commander/batchAsync';

const ROOT = join(__dirname, '..', '..');

const rlState = vi.hoisted(() => ({
  allow: true,
  calls: [],
}));

const READ_LIMIT = { name: 'read', max: 120, windowMs: 60000 };
const WRITE_LIMIT = { name: 'write', max: 30, windowMs: 60000 };

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
// 2026-12-20: src/lib/commander/rateLimit.js counts on this limiter now (it ran the
// vendored one through a re-export shim), so the mock keeps the real counter.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({
  rateLimit: (await orig()).rateLimit,
  LIMITS: { read: READ_LIMIT, write: WRITE_LIMIT, auth: { name: 'auth' } },
  applyRateLimit: vi.fn((req, res, limit) => {
    rlState.calls.push({ method: req.method, limit });
    if (!rlState.allow) {
      res.status(429).json({ success: false, error: 'Too Many Requests' });
      return false;
    }
    return true;
  }),
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: { SETTINGS_UPDATE: { action: 'update', category: 'settings' } },
}));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async () => false,
  transactionDayIsClosed: async () => false,
  CLOSED_DAY_VOID_MESSAGE: 'Closed',
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 4,
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  sendSMS: vi.fn(async () => ({ success: false })),
  isTwilioConfigured: () => false,
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  sendPushNotification: vi.fn(async () => ({ success: false })),
  isOneSignalConfigured: () => false,
}));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })),
  sendWebPushToVenue: vi.fn(async () => ({ sent: 0 })),
}));
vi.mock('../../src/lib/commander/alternateNotifications', () => ({
  notifyAlternates: vi.fn(async () => ({ alternates: [], notified: 0, skipped_opt_out: 0 })),
  notifyNextAlternates: vi.fn(async () => null),
}));
vi.mock('../../src/lib/commander/tournamentSeating', () => ({
  claimOpenSeat: vi.fn(async () => null),
  LIVE_SEAT_STATUSES: ['registered', 'seated', 'active'],
}));
vi.mock('../../src/lib/commander/cageTags', () => ({
  recordPromoPayout: vi.fn(async () => ({ recorded: true, duplicate: false })),
}));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({
  publishVenueSocialEvent: vi.fn(async () => null),
}));
vi.mock('../../src/lib/commander/bigWinTakeover', () => ({
  announceBigWin: vi.fn(async () => null),
}));

// Handlers under test
const { default: timePaymentHandler } = await import('../../pages/api/time-billing/sessions/[id]/payment.js');
const { default: kioskBuyTimeHandler } = await import('../../pages/api/kiosk/buy-time.js');
const { default: timeSessionByIdHandler } = await import('../../pages/api/time-billing/sessions/[id]/index.js');
const { default: timeSessionsHandler } = await import('../../pages/api/time-billing/sessions/index.js');
const { default: clockHandler } = await import('../../pages/api/tournaments/[id]/clock.js');
const { default: floorViewHandler } = await import('../../pages/api/tournaments/[id]/floor-view.js');

const { default: bookDealerHandler } = await import('../../pages/api/marketplace/dealers/[id]/book.js');
const { default: rentEquipmentHandler } = await import('../../pages/api/marketplace/equipment/[id]/rent.js');
const { default: marketplaceDealersHandler } = await import('../../pages/api/marketplace/dealers.js');
const { default: playerSessionHandler } = await import('../../pages/api/sessions/[id].js');
const { default: restoreEntryHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/restore.js');
const { default: handForHandHandler } = await import('../../pages/api/tournaments/[id]/hand-for-hand.js');
const { default: notifyAlternatesHandler } = await import('../../pages/api/tournaments/[id]/notify-alternates.js');
const { default: convertWaitlistHandler } = await import('../../pages/api/tournaments/[id]/convert-waitlist.js');
const { default: freerollQualsHandler } = await import('../../pages/api/freerolls/[id]/qualifications.js');
const { default: mustMoveNotifyHandler } = await import('../../pages/api/games/[id]/must-move-notify.js');

const { default: highHandIdHandler } = await import('../../pages/api/high-hands/[id].js');
const { default: highHandsIndexHandler } = await import('../../pages/api/high-hands/index.js');
const { default: myChipsHandler } = await import('../../pages/api/tournaments/[id]/my-chips.js');

const { default: membersIndexHandler } = await import('../../pages/api/members/index.js');
const { default: memberByIdHandler } = await import('../../pages/api/members/[id].js');
const { default: settingsHandler } = await import('../../pages/api/settings.js');

const VENUE_ID = 12;
const STAFF = {
  owner: staffRow('11111111-1111-4111-8111-111111111101', VENUE_ID, 'owner'),
  manager: staffRow('11111111-1111-4111-8111-111111111102', VENUE_ID, 'manager'),
  floor: staffRow('11111111-1111-4111-8111-111111111103', VENUE_ID, 'floor'),
  dualrate: staffRow('11111111-1111-4111-8111-111111111104', VENUE_ID, 'dualrate'),
  cashier: staffRow('11111111-1111-4111-8111-111111111105', VENUE_ID, 'cashier'),
  brush: staffRow('11111111-1111-4111-8111-111111111106', VENUE_ID, 'brush'),
  dealer: staffRow('11111111-1111-4111-8111-111111111107', VENUE_ID, 'dealer'),
  security: staffRow('11111111-1111-4111-8111-111111111108', VENUE_ID, 'security'),
};
const PLAYER_USER = { id: '22222222-2222-4222-8222-222222222201', email: 'player@example.invalid' };
const GAME_UUID = '33333333-3333-4333-8333-333333333301';
const TABLE_UUID = '44444444-4444-4444-8444-444444444401';
const SEAT_UUID = '55555555-5555-4555-8555-555555555501';
const QUAL_UUID = '66666666-6666-4666-8666-666666666601';

const PRESET_SEED = [
  {
    id: 'preset-rev-1',
    name: 'Weekend Revenue',
    report_key: 'revenue',
    filters: { range: '7d' },
    created_by: 'Owner',
    created_at: '2026-12-11T10:00:00Z',
  },
];

function seedBase(overrides = {}) {
  rlState.allow = true;
  rlState.calls = [];
  const db = resetWithExtras({
    commander_staff: Object.values(STAFF),
    poker_venues: [{ id: VENUE_ID, name: 'Test Poker Room', timezone: 'America/Chicago', is_active: true }],
    commander_venue_settings: [{
      venue_id: VENUE_ID,
      room_open: true,
      time_billing_rate: 12,
      updated_at: '2026-12-11T12:00:00.000Z',
      desk_customization: {
        headerColor: '#1981EC',
        tc_config: { vault_state: { cash: 5000 } },
        report_presets: PRESET_SEED,
      },
    }],
    commander_members: [{
      id: 'mem-1',
      venue_id: VENUE_ID,
      first_name: 'Alex',
      last_name: 'River',
      member_number: 'M-100',
      membership_status: 'active',
      time_balance_minutes: 300,
      comp_balance: 100,
      created_at: '2026-12-01T00:00:00Z',
    }],
    commander_table_sessions: [{
      id: 'ts-1',
      venue_id: VENUE_ID,
      member_id: 'mem-1',
      player_name: 'Alex River',
      table_number: 4,
      seat_number: 2,
      status: 'active',
      rate_per_hour: 12,
      time_allocated_minutes: 120,
      time_added_minutes: 0,
      amount_paid: 0,
      started_at: '2026-12-12T00:00:00Z',
    }],
    commander_player_sessions: [{
      id: 'ps-1',
      venue_id: VENUE_ID,
      player_id: PLAYER_USER.id,
      status: 'active',
      check_in_at: '2026-12-12T00:00:00Z',
      total_buyin: 200,
      comps_earned: 10,
      games_played: 1,
    }],
    commander_cash_transactions: [],
    commander_audit_logs: [],
    commander_activity_log: [],
    commander_self_exclusions: [],
    commander_tables: [{
      id: TABLE_UUID,
      venue_id: VENUE_ID,
      table_number: 4,
      max_seats: 9,
      status: 'in_use',
      mode: 'cash',
      game_type: 'nlh',
      stakes: '1/3',
    }],
    commander_games: [{
      id: GAME_UUID,
      venue_id: VENUE_ID,
      table_id: TABLE_UUID,
      game_type: 'nlh',
      stakes: '1/3',
      status: 'running',
      is_must_move: true,
      parent_game_id: null,
      settings: {},
    }],
    commander_seats: [{
      id: SEAT_UUID,
      game_id: GAME_UUID,
      seat_number: 2,
      player_id: null,
      player_name: 'Alex River',
      status: 'occupied',
      seated_at: '2026-12-12T00:00:00Z',
    }],
    commander_dealer_marketplace: [{
      id: 'dealer-mkt-1',
      dealer_id: null,
      name: 'Sam Freelance',
      hourly_rate: 35,
      status: 'active',
    }],
    commander_dealer_bookings: [{
      id: 'bk-1',
      venue_id: VENUE_ID,
      dealer_marketplace_id: 'dealer-mkt-1',
      status: 'requested',
    }],
    commander_equipment_rentals: [{
      id: 'equip-1',
      vendor_id: null,
      name: 'Shuffler Pro',
      available: true,
      daily_rate: 100,
    }],
    commander_equipment_rental_orders: [],
    commander_tournaments: [{
      id: 'trn-1',
      venue_id: VENUE_ID,
      name: 'Friday Deepstack',
      status: 'running',
      current_level: 0,
      tournament_type: 'freezeout',
      buyin_amount: 100,
      buyin_fee: 20,
      starting_chips: 20000,
      blind_structure: [{ small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
      settings: {},
    }],
    commander_tournament_entries: [{
      id: 'ent-elim',
      tournament_id: 'trn-1',
      player_id: null,
      player_name: 'Busted Player',
      status: 'eliminated',
      finish_position: 5,
      payout_amount: 0,
      current_chips: 0,
      metadata: { chips_at_bust: 15000 },
    }, {
      id: 'ent-active',
      tournament_id: 'trn-1',
      player_id: PLAYER_USER.id,
      player_name: 'Live Player',
      status: 'active',
      table_number: 4,
      seat_number: 1,
      current_chips: 25000,
      registered_at: '2026-12-12T00:00:00Z',
      metadata: {},
    }],
    commander_waitlist: [{
      id: 'wl-1',
      venue_id: VENUE_ID,
      player_id: null,
      player_name: 'Queue Player',
      status: 'waiting',
      game_type: 'nlh',
      stakes: '1/3',
      position: 1,
    }],
    commander_freerolls: [{
      id: 'fr-1',
      venue_id: VENUE_ID,
      qualification_type: 'cash_hours',
      qualification_threshold: 10,
    }],
    commander_freeroll_qualifications: [],
    commander_high_hands: [{
      id: 'hh-1',
      venue_id: VENUE_ID,
      player_name: 'Pat Winner',
      notes: 'Quad Kings',
      hand_rank: '8',
      prize_amount: 250,
      status: 'pending',
      verified_at: null,
      paid_at: null,
    }],
    commander_notifications: [],
    ...overrides,
  });
  db.uniqueKeys = {
    commander_venue_settings: ['venue_id'],
    commander_cash_transactions: ['idempotency_key'],
  };
  db.users['player-jwt'] = PLAYER_USER;
  // Support jsonb .contains() on commander_tournament_entries for restore.js
  const baseFrom = db.client.from;
  db.client.from = (name) => {
    const b = baseFrom(name);
    b.contains = () => b.in('id', []);
    return b;
  };
  return db;
}

const as = (role) => staffHeader(STAFF[role]);

let errorSpy;

beforeEach(() => {
  seedBase();
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errorSpy?.mockRestore();
});

// ============================================================================
// 1. Financial Rollback RPC Error Handling & Clock Backfill Logging
// ============================================================================
describe('1. Financial rollback RPCs surface/log errors & record audit trail on failure', () => {
  it('POST /api/time-billing/sessions/[id]/payment surfaces comp rollback RPC error with rollback_failed: true + audit log', async () => {
    let compCallCount = 0;
    harness.db.rpcHandlers.commander_txn_award_comp = () => {
      compCallCount += 1;
      // 1st call = deduct comp succeeds; 2nd call = rollback comp fails!
      if (compCallCount === 1) return { data: { ok: true }, error: null };
      return { data: null, error: { code: '57014', message: 'rollback timeout' } };
    };
    harness.db.rpcHandlers.commander_adjust_table_session_payment = () => ({
      data: null,
      error: { code: 'XX000', message: 'session payment rpc failed' },
    });

    const res = await call(timePaymentHandler, {
      method: 'POST',
      query: { id: 'ts-1' },
      headers: await as('cashier'),
      body: { amount: 25, payment_method: 'comp', idempotency_key: 'idem-comp-rb-1' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.rollback_failed).toBe(true);
    expect(compCallCount).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[CRITICAL][time-billing/sessions/[id]/payment]'),
      expect.objectContaining({
        member_id: 'mem-1',
        session_id: 'ts-1',
        amount: 25,
        error_code: '57014',
      })
    );
    const audits = harness.db.tables.commander_audit_logs;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      venue_id: VENUE_ID,
      action: 'time_payment_comp_rollback_failed',
      status: 'failure',
      target_id: 'mem-1',
    });
  });

  it('POST /api/time-billing/sessions/[id]/payment surfaces prepaid time rollback RPC error with rollback_failed: true + audit log', async () => {
    let balCallCount = 0;
    harness.db.rpcHandlers.commander_adjust_member_balances = () => {
      balCallCount += 1;
      if (balCallCount === 1) return { data: { time_balance_minutes: 240 }, error: null };
      return { data: null, error: { code: '40P01', message: 'deadlock during time rollback' } };
    };
    harness.db.rpcHandlers.commander_adjust_table_session_payment = () => ({
      data: null,
      error: { code: 'XX000', message: 'payment rpc failed' },
    });

    const res = await call(timePaymentHandler, {
      method: 'POST',
      query: { id: 'ts-1' },
      headers: await as('cashier'),
      body: { amount: 12, payment_method: 'time_balance', idempotency_key: 'idem-time-rb-1' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.rollback_failed).toBe(true);
    expect(balCallCount).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[CRITICAL][time-billing/sessions/[id]/payment]'),
      expect.objectContaining({ member_id: 'mem-1', minutes: 60, error_code: '40P01' })
    );
    expect(harness.db.tables.commander_audit_logs).toHaveLength(1);
    expect(harness.db.tables.commander_audit_logs[0].action).toBe('time_payment_prepaid_rollback_failed');
  });

  it('POST /api/kiosk/buy-time surfaces credit-transfer rollback RPC error with rollback_failed: true + audit log', async () => {
    let balCalls = 0;
    harness.db.rpcHandlers.commander_adjust_member_balances = () => {
      balCalls += 1;
      if (balCalls === 1) return { data: { ok: true }, error: null };
      return { data: null, error: { code: '08006', message: 'connection lost on kiosk rollback' } };
    };
    harness.db.rpcHandlers.commander_adjust_session_added_minutes = () => ({
      data: null,
      error: { code: 'XX000', message: 'session add minutes failed' },
    });

    const res = await call(kioskBuyTimeHandler, {
      method: 'POST',
      headers: await as('cashier'),
      body: {
        member_id: 'mem-1',
        minutes: 60,
        use_member_credit: true,
        idempotency_key: 'kiosk-rb-1',
      },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.rollback_failed).toBe(true);
    expect(balCalls).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[CRITICAL][kiosk/buy-time]'),
      expect.objectContaining({ member_id: 'mem-1', minutes: 60, error_code: '08006' })
    );
    expect(harness.db.tables.commander_audit_logs).toHaveLength(1);
    expect(harness.db.tables.commander_audit_logs[0].action).toBe('kiosk_credit_transfer_rollback_failed');
  });

  it('PATCH /api/time-billing/sessions/[id] surfaces add_time rollback RPC error with rollback_failed: true + audit log', async () => {
    let balCalls = 0;
    harness.db.rpcHandlers.commander_adjust_member_balances = () => {
      balCalls += 1;
      if (balCalls === 1) return { data: null, error: null };
      return { data: null, error: { code: '53300', message: 'too many connections' } };
    };
    harness.db.rpcHandlers.commander_adjust_session_added_minutes = () => ({
      data: null,
      error: { code: 'XX000', message: 'add_time rpc failed' },
    });

    const res = await call(timeSessionByIdHandler, {
      method: 'PATCH',
      query: { id: 'ts-1' },
      headers: await as('cashier'),
      body: { action: 'add_time', minutes: 30 },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.rollback_failed).toBe(true);
    expect(balCalls).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[CRITICAL][time-billing/sessions/[id]]'),
      expect.objectContaining({ member_id: 'mem-1', session_id: 'ts-1', minutes: 30, error_code: '53300' })
    );
    expect(harness.db.tables.commander_audit_logs).toHaveLength(1);
    expect(harness.db.tables.commander_audit_logs[0].action).toBe('time_session_add_time_rollback_failed');
  });

  it('POST /api/time-billing/sessions surfaces start-session rollback RPC error with rollback_failed: true + audit log', async () => {
    let balCalls = 0;
    harness.db.rpcHandlers.commander_adjust_member_balances = () => {
      balCalls += 1;
      if (balCalls === 1) return { data: null, error: null };
      return { data: null, error: { code: '57P01', message: 'admin shutdown during rollback' } };
    };
    // Make insert into commander_table_sessions fail after deduction
    const origFrom = harness.db.client.from;
    harness.db.client.from = (name) => {
      const b = origFrom(name);
      if (name === 'commander_table_sessions') {
        const origInsert = b.insert;
        b.insert = (...args) => {
          origInsert.apply(b, args);
          const fail = {
            select: () => fail,
            maybeSingle: async () => ({ data: null, error: { code: '23505', message: 'seat conflict' } }),
          };
          return fail;
        };
      }
      return b;
    };

    const res = await call(timeSessionsHandler, {
      method: 'POST',
      headers: await as('cashier'),
      body: {
        player_name: 'Alex River',
        member_id: 'mem-1',
        table_number: 4,
        seat_number: 7,
        rate_per_hour: 12,
        time_allocated_minutes: 60,
      },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body.rollback_failed).toBe(true);
    expect(balCalls).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[CRITICAL][time-billing/sessions]'),
      expect.objectContaining({ member_id: 'mem-1', minutes: 60, error_code: '57P01' })
    );
    expect(harness.db.tables.commander_audit_logs).toHaveLength(1);
    expect(harness.db.tables.commander_audit_logs[0].action).toBe('time_session_start_rollback_failed');
  });

  it('clock.js and floor-view.js capture and log errors from commander_clock_write backfill RPC fallback', async () => {
    const forceBackfillFailure = (tournamentId) => {
      seedBase({
        commander_tournaments: [{
          id: tournamentId,
          venue_id: VENUE_ID,
          name: 'Backfill Test',
          status: 'running',
          current_level: 0,
          blind_structure: [{ small_blind: 100, big_blind: 200, ante: 200, duration: 20 }],
          settings: {}, // missing clock_state triggers backfill
        }],
      });
      const origFrom = harness.db.client.from;
      harness.db.client.from = (name) => {
        const b = origFrom(name);
        if (name === 'commander_tournaments') {
          b.update = () => {
            const failUpdate = {
              eq: () => failUpdate,
              is: () => failUpdate,
              then: (ok, bad) => Promise.resolve({ data: null, error: { code: 'PGRST100', message: 'jsonb filter unsupported' } }).then(ok, bad),
            };
            return failUpdate;
          };
        }
        return b;
      };
      harness.db.rpcHandlers.commander_clock_write = () => ({
        data: null,
        error: { code: 'XX000', message: 'clock_write rpc unavailable' },
      });
    };

    // 1. clock.js
    forceBackfillFailure('trn-backfill-clock');
    const clockRes = await call(clockHandler, {
      method: 'GET',
      query: { id: 'trn-backfill-clock' },
      headers: await as('floor'),
    });
    expect(clockRes.statusCode).toBe(200);
    expect(errorSpy).toHaveBeenCalledWith(
      '[clock.js] Clock backfill RPC fallback failed:',
      expect.objectContaining({ tournamentId: 'trn-backfill-clock', code: 'XX000' })
    );

    errorSpy.mockClear();

    // 2. floor-view.js
    forceBackfillFailure('trn-backfill-floor');
    const fvRes = await call(floorViewHandler, {
      method: 'GET',
      query: { id: 'trn-backfill-floor', include: 'tournament,clock' },
      headers: await as('floor'),
    });
    expect(fvRes.statusCode).toBe(200);
    expect(errorSpy).toHaveBeenCalledWith(
      '[floor-view] Clock backfill RPC fallback failed:',
      expect.objectContaining({ tournamentId: 'trn-backfill-floor', code: 'XX000' })
    );
  });
});

// ============================================================================
// 2. Permanent Scanner Hardening (scan-swallowed-supabase-errors.mjs)
// ============================================================================
describe('2. scan-swallowed-supabase-errors.mjs detects unassigned .rpc() calls', () => {
  it('flags single-line, multi-line, conditional, and void fire-and-forget .rpc() calls', () => {
    const samples = [
      `await supabase.rpc('x', { p: 1 });`,
      `await getSupabase()\n  .rpc('commander_adjust_member_balances', { p: 1 });`,
      `if (failed) await getSupabase().rpc('rollback_fn', {});`,
      `void supabase.rpc('fire_and_forget', {});`,
    ];
    for (const sample of samples) {
      const hits = scanSwallowedSupabaseErrorsInSource(sample);
      expect(hits.length, `expected hit for: ${sample}`).toBe(1);
      expect(hits[0].kind).toBe('unassigned_rpc');
    }
  });

  it('does NOT flag properly checked or returned .rpc() calls or comments', () => {
    const safeSamples = [
      `const { error } = await supabase.rpc('x', {});`,
      `const { data, error: rpcErr } = await getSupabase()\n  .rpc('x', {});`,
      `({ data, error } = await supabase.rpc('x', {}));`,
      `const res = await supabase.rpc('x', {});`,
      `return await floorTransaction(res, key, p => getSupabase().rpc('x', { p }));`,
      `// await supabase.rpc('commented_out')`,
      `/* await getSupabase().rpc('block_commented') */`,
    ];
    for (const sample of safeSamples) {
      expect(scanSwallowedSupabaseErrorsInSource(sample), `false positive on: ${sample}`).toEqual([]);
    }
  });

  it('scans the entire repository with 0 swallowed Supabase errors', () => {
    const result = scanSwallowedSupabaseErrors(ROOT);
    expect(result.total, JSON.stringify(result.byFile, null, 2)).toBe(0);
    expect(result.byFile).toEqual({});
  });
});

// ============================================================================
// 3. Role-Escalation 403 Guards on High-Risk Endpoints
// ============================================================================
describe('3. High-risk role-escalation gaps locked down (403 for dealer/security/brush; allowed for authorized roles)', () => {
  const lockedCases = [
    {
      label: 'POST /api/marketplace/dealers/[id]/book',
      handler: bookDealerHandler,
      method: 'POST',
      query: { id: 'dealer-mkt-1' },
      body: { venue_id: VENUE_ID, date: '2026-12-20', hours: 4 },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/marketplace/equipment/[id]/rent',
      handler: rentEquipmentHandler,
      method: 'POST',
      query: { id: 'equip-1' },
      body: { venue_id: VENUE_ID, start_date: '2026-12-20', end_date: '2026-12-22' },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'manager',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/marketplace/dealers',
      handler: marketplaceDealersHandler,
      method: 'POST',
      query: {},
      body: { name: 'New Dealer', service_area: ['Austin'], games_offered: ['NLH'] },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectAllowedStatus: 201,
    },
    {
      label: 'PATCH /api/marketplace/dealers',
      handler: marketplaceDealersHandler,
      method: 'PATCH',
      query: {},
      body: { booking_id: 'bk-1', status: 'cancelled' },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'manager',
      expectAllowedStatus: 200,
    },
    {
      label: 'PATCH /api/sessions/[id] financial fields (total_buyin/comps_earned/games_played)',
      handler: playerSessionHandler,
      method: 'PATCH',
      query: { id: 'ps-1' },
      body: { total_buyin: 9999, comps_earned: 500, games_played: 5 },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/tournaments/[id]/entries/[entryId]/restore',
      handler: restoreEntryHandler,
      method: 'POST',
      query: { id: 'trn-1', entryId: 'ent-elim' },
      body: {},
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/tournaments/[id]/hand-for-hand',
      handler: handForHandHandler,
      method: 'POST',
      query: { id: 'trn-1' },
      body: { action: 'start' },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/tournaments/[id]/notify-alternates',
      handler: notifyAlternatesHandler,
      method: 'POST',
      query: { id: 'trn-1' },
      body: { limit: 3 },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'manager',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/tournaments/[id]/convert-waitlist',
      handler: convertWaitlistHandler,
      method: 'POST',
      query: { id: 'trn-1' },
      body: { waitlist_ids: ['wl-1'] },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectNotForbidden: true,
    },
    {
      label: 'POST /api/freerolls/[id]/qualifications',
      handler: freerollQualsHandler,
      method: 'POST',
      query: { id: 'fr-1' },
      body: { player_name: 'Qualified Player', hours_logged: 12 },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'floor',
      expectAllowedStatus: 200,
    },
    {
      label: 'PATCH /api/freerolls/[id]/qualifications',
      handler: freerollQualsHandler,
      method: 'PATCH',
      query: { id: 'fr-1' },
      body: { action: 'register', qualification_id: QUAL_UUID },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'manager',
      setup: () => {
        harness.db.rpcHandlers.commander_freeroll_mark_attendance = () => ({ data: 'ok', error: null });
      },
      expectAllowedStatus: 200,
    },
    {
      label: 'DELETE /api/freerolls/[id]/qualifications',
      handler: freerollQualsHandler,
      method: 'DELETE',
      query: { id: 'fr-1', player_id: 'p-1' },
      body: {},
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'owner',
      expectAllowedStatus: 200,
    },
    {
      label: 'POST /api/games/[id]/must-move-notify',
      handler: mustMoveNotifyHandler,
      method: 'POST',
      query: { id: GAME_UUID },
      body: { seat_number: 2, destination_table: 1, grace_minutes: 5 },
      deniedRoles: ['dealer', 'security', 'brush'],
      allowedRole: 'dualrate',
      expectAllowedStatus: 200,
    },
  ];

  for (const tc of lockedCases) {
    it(`${tc.label}: denies ${tc.deniedRoles.join('/')} with 403 and allows ${tc.allowedRole}`, async () => {
      for (const role of tc.deniedRoles) {
        seedBase();
        if (tc.setup) tc.setup();
        const before = JSON.stringify(harness.db.tables);
        const res = await call(tc.handler, {
          method: tc.method,
          query: tc.query,
          body: tc.body,
          headers: await as(role),
        });
        expect(res.statusCode, `${tc.label} as ${role}`).toBe(403);
        expect(JSON.stringify(harness.db.tables), `${tc.label} must not mutate DB as ${role}`).toBe(before);
      }

      seedBase();
      if (tc.setup) tc.setup();
      const okRes = await call(tc.handler, {
        method: tc.method,
        query: tc.query,
        body: tc.body,
        headers: await as(tc.allowedRole),
      });
      if (tc.expectNotForbidden) {
        expect(okRes.statusCode, `${tc.label} as ${tc.allowedRole}`).not.toBe(403);
        expect(okRes.statusCode, `${tc.label} as ${tc.allowedRole}`).not.toBe(401);
      } else {
        expect(okRes.statusCode, `${tc.label} as ${tc.allowedRole}`).toBe(tc.expectAllowedStatus);
      }
    });
  }

  it('GET /api/tournaments/[id]/hand-for-hand remains readable by dealer tablets (200)', async () => {
    const res = await call(handForHandHandler, {
      method: 'GET',
      query: { id: 'trn-1' },
      headers: await as('dealer'),
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

// ============================================================================
// 4. Input Validation Hardening on Financial & Chip Routes
// ============================================================================
describe('4. Input validation rejects negative/NaN prize_amount and invalid chips with HTTP 400', () => {
  it('PUT /api/high-hands/[id] action=pay and action=verify reject negative and non-finite prize_amount with 400 without marking paid/verified', async () => {
    for (const action of ['pay', 'verify']) {
      for (const badPrize of [-100, -0.01, 'not-a-number', NaN, Infinity, true]) {
        seedBase();
        const res = await call(highHandIdHandler, {
          method: 'PUT',
          query: { id: 'hh-1' },
          headers: await as('manager'),
          body: { action, prize_amount: badPrize },
        });
        expect(res.statusCode, `high-hands/[id] ${action} prize=${String(badPrize)}`).toBe(400);
        expect(res.body.success).toBe(false);
        expect(harness.db.tables.commander_high_hands[0].status).toBe('pending');
        expect(harness.db.tables.commander_high_hands[0].verified_at).toBeNull();
      }
    }
  });

  it('POST /api/high-hands rejects negative and non-finite prize_amount with 400 and inserts nothing', async () => {
    for (const badPrize of [-50, 'abc', NaN, Infinity, false]) {
      seedBase();
      const beforeCount = harness.db.tables.commander_high_hands.length;
      const res = await call(highHandsIndexHandler, {
        method: 'POST',
        headers: await as('manager'),
        body: {
          venue_id: VENUE_ID,
          player_name: 'Bad Prize Player',
          hand_description: 'Quad Aces',
          hand_rank: 8,
          prize_amount: badPrize,
        },
      });
      expect(res.statusCode, `POST /api/high-hands prize=${String(badPrize)}`).toBe(400);
      expect(res.body.success).toBe(false);
      expect(harness.db.tables.commander_high_hands).toHaveLength(beforeCount);
    }
  });

  it('POST /api/tournaments/[id]/my-chips rejects negative, NaN, blank string, and boolean chips with 400; accepts valid non-negative chips', async () => {
    for (const badChips of [-1, -500, 'abc', NaN, Infinity, '', '   ', false, true, []]) {
      seedBase();
      const res = await call(myChipsHandler, {
        method: 'POST',
        query: { id: 'trn-1' },
        headers: { authorization: 'Bearer player-jwt' },
        body: { chips: badChips },
      });
      expect(res.statusCode, `my-chips chips=${JSON.stringify(badChips)}`).toBe(400);
      expect(res.body.success).toBe(false);
      expect(harness.db.tables.commander_tournament_entries[1].current_chips).toBe(25000);
    }

    seedBase();
    const okRes = await call(myChipsHandler, {
      method: 'POST',
      query: { id: 'trn-1' },
      headers: { authorization: 'Bearer player-jwt' },
      body: { chips: 42500 },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.current_chips).toBe(42500);
  });
});

// ============================================================================
// 5. GET Rate Limiting on Heavy Member Routes
// ============================================================================
describe('5. GET /api/members and GET /api/members/[id] enforce LIMITS.read rate limiting', () => {
  it('GET /api/members calls applyRateLimit with LIMITS.read and returns 429 when throttled', async () => {
    const okRes = await call(membersIndexHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID) },
      headers: await as('floor'),
    });
    expect(okRes.statusCode).toBe(200);
    expect(rlState.calls).toContainEqual({ method: 'GET', limit: READ_LIMIT });

    rlState.allow = false;
    const throttled = await call(membersIndexHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE_ID) },
      headers: await as('floor'),
    });
    expect(throttled.statusCode).toBe(429);
  });

  it('GET /api/members/[id] calls applyRateLimit with LIMITS.read and returns 429 when throttled', async () => {
    const okRes = await call(memberByIdHandler, {
      method: 'GET',
      query: { id: 'mem-1' },
      headers: await as('floor'),
    });
    expect(okRes.statusCode).toBe(200);
    expect(rlState.calls).toContainEqual({ method: 'GET', limit: READ_LIMIT });

    rlState.allow = false;
    const throttled = await call(memberByIdHandler, {
      method: 'GET',
      query: { id: 'mem-1' },
      headers: await as('floor'),
    });
    expect(throttled.statusCode).toBe(429);
  });
});

// ============================================================================
// 6. pages/api/settings.js report_presets Leak & Clobber Protection
// ============================================================================
describe('6. /api/settings strips report_presets on GET and never overwrites them on PUT', () => {
  it('GET /api/settings strips report_presets from desk_customization for both non-managers and owners/managers', async () => {
    for (const role of ['dealer', 'floor', 'manager', 'owner']) {
      const res = await call(settingsHandler, {
        method: 'GET',
        headers: await as(role),
      });
      expect(res.statusCode, `GET /api/settings as ${role}`).toBe(200);
      expect(res.body.data.desk_customization).toBeDefined();
      expect(res.body.data.desk_customization.report_presets).toBeUndefined();
      expect(res.body.data.desk_customization.headerColor).toBe('#1981EC');
    }
  });

  it('PUT /api/settings omits report_presets from incomingDeskColors so saving Settings can never clobber Report Presets', async () => {
    const res = await call(settingsHandler, {
      method: 'PUT',
      headers: await as('owner'),
      body: {
        desk_customization: {
          headerColor: '#2563EB',
          report_presets: [{ id: 'clobber-attempt', name: 'Wiped' }],
        },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.desk_customization.report_presets).toBeUndefined();
    const storedDesk = harness.db.tables.commander_venue_settings[0].desk_customization;
    expect(storedDesk.headerColor).toBe('#2563EB');
    expect(storedDesk.report_presets).toEqual(PRESET_SEED);
  });
});

// ============================================================================
// 7. Bounded Concurrent Batching Helper (src/lib/commander/batchAsync.js)
// ============================================================================
describe('7. runInBatches enforces bounded concurrency, preserves order, and propagates errors', () => {
  it('never exceeds batchSize concurrent in-flight tasks and preserves deterministic input order', async () => {
    const items = Array.from({ length: 17 }, (_, i) => i);
    let inFlight = 0;
    let peakInFlight = 0;

    const results = await runInBatches(items, 4, async (item, index) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      // Later items within a batch resolve sooner to verify result ordering is independent of finish time
      const delay = (4 - (index % 4)) * 3;
      await new Promise((resolve) => setTimeout(resolve, delay));
      inFlight -= 1;
      return item * 10;
    });

    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(results).toEqual(items.map((n) => n * 10));
  });

  it('propagates rejected errors cleanly without swallowing them', async () => {
    await expect(
      runInBatches([1, 2, 3, 4, 5], 2, async (item) => {
        if (item === 4) throw new Error('batch item 4 failed');
        return item;
      })
    ).rejects.toThrow('batch item 4 failed');
  });

  it('returns [] for empty or non-array input', async () => {
    expect(await runInBatches([], 5, async (x) => x)).toEqual([]);
    expect(await runInBatches(null, 5, async (x) => x)).toEqual([]);
  });
});
