/**
 * Phase 4 Lane P4-1 Unit & Security Test Suite
 *
 * Covers:
 *  1. Atomic Postgres RPC callers:
 *     - pages/api/comps/expiry.js -> fn_commander_comp_liability_aging
 *     - pages/api/promotions/jackpot-ledger.js -> fn_commander_jackpot_ledger_mutate
 *     - pages/api/high-hands/[id].js -> fn_commander_promo_payout_atomic
 *     - pages/api/promotions/[id]/awards/[awardId].js -> fn_commander_promo_payout_atomic
 *  2. Optimistic concurrency (409 CONCURRENT_MODIFICATION on stale expected_updated_at):
 *     - pages/api/promotions/[id].js
 *     - pages/api/comps/rates.js
 *     - pages/api/displays/[deviceId]/config.js
 *  3. Room-level "Pause Auto-Comps & Promo Automation" kill switch:
 *     - pages/api/promotions/automation-pause.js (RBAC, cross-venue, audit log)
 *     - src/lib/commander/compRateEarning.js (seatRateComps, chooseSeatAward, awardSessionRateComp, awardTournamentEntryComp)
 *     - src/lib/commander/bigWinTakeover.js (announceBigWin)
 *  4. CI PG17 proof & Playwright E2E spec registration wiring
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));
vi.mock('../../src/lib/commander/webPushSender', () => ({
  isWebPushConfigured: () => false,
  sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })),
}));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({
  publishVenueSocialEvent: vi.fn(async () => null),
}));
const logActionSpy = vi.fn(async () => null);
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: (...args) => logActionSpy(...args),
  logAudit: vi.fn(async () => null),
}));
vi.mock('../../src/lib/commander/promotionTotals', () => ({
  recomputePromotionTotals: vi.fn(async () => null),
}));

const { default: expiryHandler } = await import('../../pages/api/comps/expiry.js');
const { default: jackpotLedgerHandler } = await import('../../pages/api/promotions/jackpot-ledger.js');
const { default: highHandIdHandler } = await import('../../pages/api/high-hands/[id].js');
const { default: awardIdHandler } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { default: promotionIdHandler } = await import('../../pages/api/promotions/[id].js');
const { default: compRatesHandler } = await import('../../pages/api/comps/rates.js');
const { default: displayConfigHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: automationPauseHandler } = await import('../../pages/api/promotions/automation-pause.js');

const {
  seatRateComps,
  chooseSeatAward,
  awardSessionRateComp,
  awardTournamentEntryComp,
} = await import('../../src/lib/commander/compRateEarning.js');
const { announceBigWin } = await import('../../src/lib/commander/bigWinTakeover.js');
const {
  CONCURRENT_MODIFICATION_CODE,
  CONCURRENT_MODIFICATION_ERROR,
} = await import('../../src/lib/commander/optimisticConcurrency.js');

const ROOT = path.resolve(__dirname, '..', '..');
const VENUE = 42;
const OTHER_VENUE = 99;
const PIN_MGR2 = '7788';
const OWNER = staffRow('st-owner', VENUE, 'owner', { display_name: 'Owner One', pin: '1111' });
const MANAGER_1 = staffRow('st-mgr1', VENUE, 'manager', { display_name: 'Manager One', pin: '2222' });
const MANAGER_2 = staffRow('st-mgr2', VENUE, 'manager', { display_name: 'Manager Two', pin: PIN_MGR2 });
const FLOOR = staffRow('st-floor', VENUE, 'floor', { display_name: 'Floor One', pin: '3333' });
const CASHIER = staffRow('st-cashier', VENUE, 'cashier', { display_name: 'Cashier One', pin: '4444' });

function seed(tables = {}) {
  const db = resetWithExtras({
    commander_staff: [OWNER, MANAGER_1, MANAGER_2, FLOOR, CASHIER],
    commander_venue_settings: [{
      venue_id: VENUE,
      room_open: true,
      desk_customization: {
        dual_custody_promo_threshold: 600,
        comp_expiry_policy: { comp_expiry_days: 90, comp_expiry_warning_days: 14 },
        backup_jackpot_map: { primary_bbj: 'backup_bbj' },
        promotions: { tv_big_wins: true },
      },
      updated_at: '2026-12-13T00:00:00.000Z',
    }],
    commander_members: [],
    commander_member_comp_log: [],
    commander_jackpot_ledger: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_print_jobs: [],
    commander_high_hands: [],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_comp_rates: [],
    commander_table_displays: [],
    commander_notifications: [],
    commander_self_exclusions: [],
    commander_floor_operation_receipts: [],
    commander_audit_logs: [],
    commander_activity_log: [],
    ...tables,
  });
  installPinLimiter(db);
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ============================================================================
// 1. Atomic Postgres RPC Callers (Items #1 & #2)
// ============================================================================
describe('1. Atomic Postgres RPC Callers', () => {
  it('comps/expiry calls fn_commander_comp_liability_aging with limit 100 on GET/PUT and 500 on POST', async () => {
    const now = Date.now();
    const db = seed({
      commander_members: [
        {
          id: 'm-active', venue_id: VENUE, first_name: 'Amy', last_name: 'Active',
          comp_balance: 30, last_visit: new Date(now - 5 * 86400000).toISOString(),
          created_at: new Date(now - 200 * 86400000).toISOString(),
        },
        {
          id: 'm-soon', venue_id: VENUE, first_name: 'Sam', last_name: 'Soon',
          comp_balance: 50, last_visit: new Date(now - 82 * 86400000).toISOString(),
          created_at: new Date(now - 200 * 86400000).toISOString(),
        },
        {
          id: 'm-old', venue_id: VENUE, first_name: 'Old', last_name: 'Member',
          comp_balance: 80, last_visit: new Date(now - 190 * 86400000).toISOString(),
          created_at: new Date(now - 250 * 86400000).toISOString(),
        },
      ],
      commander_member_comp_log: [
        // Void and expired logs must NOT refresh m-old's inactivity timestamp
        { id: 'l1', venue_id: VENUE, member_id: 'm-old', amount: -10, type: 'void', created_at: new Date(now - 2 * 86400000).toISOString() },
        { id: 'l2', venue_id: VENUE, member_id: 'm-old', amount: -5, type: 'expired', created_at: new Date(now - 1 * 86400000).toISOString() },
      ],
    });
    db.rpcHandlers.commander_txn_award_comp = () => ({ data: { replayed: false }, error: null });

    const getRes = await call(expiryHandler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_1),
      query: { venue_id: String(VENUE) },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body.data.source).toBe('rpc');
    expect(getRes.body.data.total_liability).toBe(160);
    expect(getRes.body.data.expiring_soon_count).toBe(1);
    expect(getRes.body.data.eligible_expiry_count).toBe(1);
    const getRpc = db.rpcCalls.find((c) => c.fn === 'fn_commander_comp_liability_aging');
    expect(getRpc?.args?.p_member_limit).toBe(100);

    const postRes = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: VENUE, action: 'expire_inactive' },
    });
    expect(postRes.statusCode).toBe(200);
    expect(postRes.body.data.expired_count).toBe(1);
    const agingCalls = db.rpcCalls.filter((c) => c.fn === 'fn_commander_comp_liability_aging');
    expect(agingCalls[agingCalls.length - 1].args.p_member_limit).toBe(500);
  });

  it('jackpot-ledger POST uses fn_commander_jackpot_ledger_mutate for payout + backup auto-seed + cage + W-2G, transfer, and P0001 overdraft refusal', async () => {
    const now = new Date().toISOString();
    const db = seed({
      commander_jackpot_ledger: [
        { id: 'jl-1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 250000, balance_after_cents: 250000, created_by: 'Mgr', created_at: now },
        { id: 'jl-2', venue_id: VENUE, pool_key: 'backup_bbj', entry_type: 'drop', amount_cents: 40000, balance_after_cents: 40000, created_by: 'Mgr', created_at: now },
      ],
    });

    // 1. Payout >= $2,000 (2026 W-2G threshold) with backup auto-seed + linked player W-2G + dual custody
    const payRes = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': 'idem-p4-jp-1' },
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 2500,
        seed_amount: 300,
        winner_name: 'Alice Ace',
        player_id: 'u-winner-1',
        approver_pin: PIN_MGR2,
        note: 'BBJ Winner',
      },
    });
    expect(payRes.statusCode).toBe(200);
    expect(payRes.body.cage_recorded).toBe(true);
    expect(payRes.body.data.pools.primary_bbj).toBe(300);
    expect(payRes.body.data.pools.backup_bbj).toBe(100);
    expect(payRes.body.data.backup_auto_seed).toMatchObject({
      seeded: true,
      backup_pool: 'backup_bbj',
      transfer_amount: 300,
    });
    expect(payRes.body.data.w2g_event).toBeTruthy();
    expect(db.tables.commander_cash_transactions).toHaveLength(1);
    expect(db.tables.commander_tax_events).toHaveLength(1);
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_jackpot_ledger_mutate')).toBe(true);

    // 2. Transfer between reserve pools via atomic RPC
    const xferRes = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        target_pool: 'high_hand_pool',
        entry_type: 'transfer',
        amount: 100,
        note: 'Seed HH pool',
      },
    });
    expect(xferRes.statusCode).toBe(200);
    expect(xferRes.body.data.pools.primary_bbj).toBe(200);
    expect(xferRes.body.data.pools.high_hand_pool).toBe(100);

    // 3. Overdraft refused with 400 (RPC P0001)
    const overdraftRes = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        venue_id: VENUE,
        pool: 'high_hand_pool',
        entry_type: 'payout',
        amount: 500,
        winner_name: 'Overdraft Test',
      },
    });
    expect(overdraftRes.statusCode).toBe(400);
    expect(overdraftRes.body.error).toContain('Insufficient Pool Balance');
  });

  it('high-hands/[id] pay and void execute through fn_commander_promo_payout_atomic', async () => {
    const now = new Date().toISOString();
    const db = seed({
      commander_high_hands: [
        {
          id: 'hh-100', venue_id: VENUE, player_id: 'u-hh-1', player_name: 'Ray Royal',
          hand_rank: '10', table_number: 4, prize_amount: 2500, verified: true,
          verified_at: now, status: 'verified', notes: 'Royal Flush', created_at: now,
        },
        {
          id: 'hh-101', venue_id: VENUE, player_id: 'u-hh-2', player_name: 'Vic Verified',
          hand_rank: '8', table_number: 2, prize_amount: 300, verified: true,
          verified_at: now, status: 'verified', notes: 'Quad Kings', created_at: now,
        },
      ],
    });

    const payRes = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-100' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay', approver_pin: PIN_MGR2 },
    });
    expect(payRes.statusCode).toBe(200);
    expect(payRes.body.cage_recorded).toBe(true);
    expect(payRes.body.w2g_event).toBeTruthy();
    expect(payRes.body.print_job_id).toBeTruthy();
    expect(db.tables.commander_cash_transactions).toHaveLength(1);
    expect(db.tables.commander_tax_events).toHaveLength(1);
    expect(db.tables.commander_print_jobs).toHaveLength(1);
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_promo_payout_atomic' && c.args.p_source_kind === 'high_hand' && c.args.p_action === 'pay')).toBe(true);

    // Void unpaid verified high hand via atomic RPC
    const voidRes = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-101' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void' },
    });
    expect(voidRes.statusCode).toBe(200);
    expect(voidRes.body.high_hand.status).toBe('rejected');
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_promo_payout_atomic' && c.args.p_record_id === 'hh-101' && c.args.p_action === 'void')).toBe(true);
  });

  it('awards/[awardId] pay and void execute atomically across cage, W-2G draft/void, and print jobs', async () => {
    const db = seed({
      commander_promotions: [
        { id: 'promo-1', venue_id: VENUE, name: 'Hourly Cash Drawing', prize_type: 'cash', status: 'active' },
        { id: 'promo-merch', venue_id: VENUE, name: 'Merchandise Giveaway', prize_type: 'merchandise', status: 'active' },
      ],
      commander_promotion_awards: [
        {
          id: 'aw-cash', venue_id: VENUE, promotion_id: 'promo-1', player_id: 'u-aw-1',
          player_name: 'Dana Draw', award_type: 'drawing', prize_value: 2500,
          prize_description: 'Cash Drawing', status: 'approved', metadata: {},
        },
        {
          id: 'aw-merch', venue_id: VENUE, promotion_id: 'promo-merch', player_id: 'u-aw-2',
          player_name: 'Mike Merch', award_type: 'promotion', prize_value: 100,
          prize_description: 'Hoodie', status: 'approved', metadata: {},
        },
      ],
    });

    // Cash award pay -> cage row + W-2G + print job
    const payCash = await call(awardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-1', awardId: 'aw-cash' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay', approver_pin: PIN_MGR2 },
    });
    expect(payCash.statusCode).toBe(200);
    expect(payCash.body.award.status).toBe('paid');
    expect(payCash.body.cage_tx_id).toBeTruthy();
    expect(payCash.body.w2g_event).toBeTruthy();
    expect(payCash.body.print_job_id).toBeTruthy();
    expect(db.tables.commander_cash_transactions).toHaveLength(1);
    expect(db.tables.commander_tax_events).toHaveLength(1);

    // Non-cash award pay -> NO cage row
    const payMerch = await call(awardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-merch', awardId: 'aw-merch' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay' },
    });
    expect(payMerch.statusCode).toBe(200);
    expect(payMerch.body.cage_tx_id).toBeNull();
    expect(db.tables.commander_cash_transactions).toHaveLength(1);

    // Void paid cash award -> atomically voids cage row and deletes ungenerated W-2G
    const voidCash = await call(awardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-1', awardId: 'aw-cash' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void', notes: 'Winner disqualified' },
    });
    expect(voidCash.statusCode).toBe(200);
    expect(voidCash.body.award.status).toBe('void');
    expect(voidCash.body.tax_voided_count).toBe(1);
    expect(db.tables.commander_cash_transactions[0].voided_at).toBeTruthy();
    expect(db.tables.commander_tax_events).toHaveLength(0);
  });
});

// ============================================================================
// 2. Optimistic Concurrency CAS 409 (Item #22)
// ============================================================================
describe('2. Optimistic Concurrency (409 CONCURRENT_MODIFICATION)', () => {
  it('pages/api/promotions/[id] rejects stale expected_updated_at with 409 and accepts fresh', async () => {
    const t0 = '2026-12-13T01:00:00.000Z';
    const db = seed({
      commander_promotions: [{
        id: 'promo-cas-1', venue_id: VENUE, name: 'Old Promo', promotion_type: 'high_hand',
        prize_value: 200, status: 'active', updated_at: t0,
      }],
    });

    const stale = await call(promotionIdHandler, {
      method: 'PUT',
      query: { id: 'promo-cas-1' },
      headers: await staffHeader(MANAGER_1),
      body: { name: 'Stale Overwrite', expected_updated_at: '2026-12-12T23:00:00.000Z' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe(CONCURRENT_MODIFICATION_CODE);
    expect(stale.body.error).toBe(CONCURRENT_MODIFICATION_ERROR);
    expect(db.tables.commander_promotions[0].name).toBe('Old Promo');

    const fresh = await call(promotionIdHandler, {
      method: 'PUT',
      query: { id: 'promo-cas-1' },
      headers: await staffHeader(MANAGER_1),
      body: { name: 'Updated Promo', expected_updated_at: t0 },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.body.promotion.name).toBe('Updated Promo');
    expect(fresh.body.promotion.updated_at).not.toBe(t0);
  });

  it('pages/api/comps/rates rejects stale expected_updated_at with 409 before mutating is_default', async () => {
    const t0 = '2026-12-13T01:00:00.000Z';
    const db = seed({
      commander_comp_rates: [
        { id: 'rate-1', venue_id: VENUE, name: 'Standard', rate_type: 'hourly', comp_value: 2, is_default: true, updated_at: t0 },
        { id: 'rate-2', venue_id: VENUE, name: 'VIP', rate_type: 'hourly', comp_value: 4, is_default: false, updated_at: t0 },
      ],
    });

    const stale = await call(compRatesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER_1),
      body: { id: 'rate-2', is_default: true, comp_value: 5, expected_updated_at: '2026-12-12T00:00:00.000Z' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe(CONCURRENT_MODIFICATION_CODE);
    // rate-1 must still be default (not cleared before CAS check)
    expect(db.tables.commander_comp_rates.find((r) => r.id === 'rate-1').is_default).toBe(true);
    expect(db.tables.commander_comp_rates.find((r) => r.id === 'rate-2').comp_value).toBe(4);

    const fresh = await call(compRatesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER_1),
      body: { id: 'rate-2', comp_value: 6, expected_updated_at: t0 },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.body.rate.comp_value).toBe(6);
    expect(fresh.body.rate.updated_at).not.toBe(t0);
  });

  it('pages/api/displays/[deviceId]/config rejects stale expected_updated_at with 409 and accepts fresh', async () => {
    const t0 = '2026-12-13T01:00:00.000Z';
    const db = seed({
      commander_table_displays: [{
        id: 'disp-1', device_id: 'tv-main-1', venue_id: VENUE,
        display_mode: 'waitlist', rotation_screens: ['waitlist'],
        rotation_interval: 15, is_active: true, updated_at: t0,
      }],
    });

    const stale = await call(displayConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(MANAGER_1),
      body: { rotation_interval: 30, expected_updated_at: '2026-12-12T00:00:00.000Z' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.code).toBe(CONCURRENT_MODIFICATION_CODE);
    expect(db.tables.commander_table_displays[0].rotation_interval).toBe(15);

    const fresh = await call(displayConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-main-1' },
      headers: await staffHeader(MANAGER_1),
      body: { rotation_interval: 25, expected_updated_at: t0 },
    });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.body.data.display.rotation_interval).toBe(25);
    expect(fresh.body.data.display.updated_at).not.toBe(t0);
  });
});

// ============================================================================
// 3. 1-Tap "Pause Auto-Comps & Promo Automation" Kill Switch (Item #23)
// ============================================================================
describe('3. Pause Auto-Comps & Promo Automation Kill Switch', () => {
  it('enforces RBAC (GET staff, PUT manager/owner only, cross-venue 403), persists atomically, and writes audit logs', async () => {
    const db = seed();

    // Floor can GET status
    const floorGet = await call(automationPauseHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
      query: { venue_id: String(VENUE) },
    });
    expect(floorGet.statusCode).toBe(200);
    expect(floorGet.body.data.paused).toBe(false);

    // Floor and Cashier cannot PUT
    const floorPut = await call(automationPauseHandler, {
      method: 'PUT',
      headers: await staffHeader(FLOOR),
      body: { venue_id: VENUE, paused: true, reason: 'Floor attempt' },
    });
    expect(floorPut.statusCode).toBe(403);

    const cashierPut = await call(automationPauseHandler, {
      method: 'PUT',
      headers: await staffHeader(CASHIER),
      body: { venue_id: VENUE, paused: true },
    });
    expect(cashierPut.statusCode).toBe(403);

    // Cross-venue refused 403
    const crossVenue = await call(automationPauseHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: OTHER_VENUE, paused: true },
    });
    expect(crossVenue.statusCode).toBe(403);

    // Manager pauses automation -> persisted via fn_commander_desk_patch + audited
    const pauseRes = await call(automationPauseHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, paused: true, reason: 'Audit Hold' },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.body.data).toMatchObject({
      paused: true,
      paused_by: 'Manager One',
      reason: 'Audit Hold',
    });
    expect(db.tables.commander_venue_settings[0].desk_customization.automation_pause.paused).toBe(true);
    expect(db.tables.commander_activity_log.some((l) => l.event_type === 'automation_paused')).toBe(true);
    expect(logActionSpy).toHaveBeenCalledWith(
      { action: 'pause_room_automation', category: 'promotion' },
      expect.objectContaining({ venueId: VENUE, targetName: 'Auto-Comps & Promo Automation' })
    );
  });

  it('skips auto-comp earning and big-win TV takeovers while paused and resumes when unpaused', async () => {
    const db = seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        auto_comp_rate: 2,
        desk_customization: {
          automation_pause: {
            paused: true,
            paused_at: '2026-12-13T01:00:00.000Z',
            paused_by: 'Manager One',
            reason: 'Emergency Hold',
          },
          promotions: { tv_big_wins: true },
        },
        updated_at: '2026-12-13T01:00:00.000Z',
      }],
      commander_comp_rates: [{
        id: 'r-hourly', venue_id: VENUE, name: 'Hourly Cash', rate_type: 'hourly',
        comp_value: 2, min_minutes: 0, is_active: true, is_default: true,
      }, {
        id: 'r-tourney', venue_id: VENUE, name: 'Tourney Entry', rate_type: 'tournament',
        comp_value: 5, is_active: true, is_default: false,
      }],
      commander_members: [{
        id: 'm-1', venue_id: VENUE, first_name: 'Pat', last_name: 'Player',
        comp_balance: 10, membership_status: 'active',
      }],
    });

    const awardSpy = vi.fn(() => ({ data: { replayed: false }, error: null }));
    db.rpcHandlers.commander_txn_award_comp = awardSpy;

    const session = {
      id: 'sess-1',
      venue_id: VENUE,
      member_id: 'm-1',
      started_at: '2026-12-13T10:00:00.000Z',
      ended_at: '2026-12-13T12:00:00.000Z',
    };
    const seatRes = await seatRateComps(harness.client(), session, 120, {
      tableMeta: { game_type: 'nlh', stakes: '1/3' },
    });
    expect(seatRes.hourly).toBeNull();
    expect(seatRes.session).toBeNull();
    expect(seatRes.skipped_reason).toBe('automation_paused');

    const chooseRes = chooseSeatAward(seatRes, 2, 120);
    expect(chooseRes.amount).toBe(0);
    expect(chooseRes.skipped_reason).toBe('automation_paused');

    const sessionRes = await awardSessionRateComp(harness.client(), session, {
      amount: 4,
      reason: 'Hourly Cash',
      rate: { id: 'r-hourly' },
    });
    expect(sessionRes).toBe(0);

    const tourneyRes = await awardTournamentEntryComp(harness.client(), {
      tournament: { id: 't-1', venue_id: VENUE, name: 'Daily', buyin_amount: 100 },
      entry: { id: 'ent-1' },
      memberId: 'm-1',
    });
    expect(tourneyRes.awarded).toBe(0);
    expect(tourneyRes.skipped_reason).toBe('automation_paused');
    expect(awardSpy).not.toHaveBeenCalled();

    const tvRes = await announceBigWin({ headers: {} }, harness.client(), {
      venueId: VENUE,
      kind: 'high_hand',
      winnerName: 'Pat Player',
      amount: 1000,
    });
    expect(tvRes).toEqual({
      sent: false,
      skipped: true,
      skipped_reason: 'automation_paused',
      error: null,
    });

    // Unpause -> auto-comp calculation resumes immediately
    const resumeRes = await call(automationPauseHandler, {
      method: 'PUT',
      headers: await staffHeader(OWNER),
      body: { venue_id: VENUE, paused: false, reason: 'Clear' },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.body.data.paused).toBe(false);

    const resumedSeat = await seatRateComps(harness.client(), session, 120, {
      tableMeta: { game_type: 'nlh', stakes: '1/3' },
    });
    expect(resumedSeat.hourly?.amount).toBe(4);
    expect(resumedSeat.skipped_reason).toBeUndefined();
  });
});

// ============================================================================
// 4. CI & E2E Wiring Guards (Items #3 & #10)
// ============================================================================
describe('4. PG17 CI proof and Playwright E2E registration wiring', () => {
  it('wires scripts/ci/test-comps-and-promotions.sh into .github/workflows/ci.yml postgres job', () => {
    const ciYml = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ciYml).toContain('bash scripts/ci/test-comps-and-promotions.sh');
    expect(fs.existsSync(path.join(ROOT, 'scripts/ci/test-comps-and-promotions.sh'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'tests/fixtures/comps-and-promotions-schema.sql'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'tests/fixtures/comps-and-promotions-proof.sql'))).toBe(true);
  });

  it('registers tests/e2e/phase4-money-roundtrip.spec.ts in scripts/ci/browser-specs.txt', () => {
    const specList = fs.readFileSync(path.join(ROOT, 'scripts/ci/browser-specs.txt'), 'utf8');
    expect(specList).toContain('tests/e2e/phase4-money-roundtrip.spec.ts');
    expect(fs.existsSync(path.join(ROOT, 'tests/e2e/phase4-money-roundtrip.spec.ts'))).toBe(true);
  });
});
