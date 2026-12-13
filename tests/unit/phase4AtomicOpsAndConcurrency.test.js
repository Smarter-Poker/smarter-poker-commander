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
const { default: awardsHandler } = await import('../../pages/api/promotions/[id]/awards.js');
const { default: awardIdHandler } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { default: promotionIdHandler } = await import('../../pages/api/promotions/[id].js');
const { default: compRatesHandler } = await import('../../pages/api/comps/rates.js');
const { default: displayConfigHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: displayHeartbeatHandler } = await import('../../pages/api/displays/heartbeat.js');
const { default: deviceHeartbeatHandler } = await import('../../pages/api/displays/[deviceId]/heartbeat.js');
const { default: automationPauseHandler } = await import('../../pages/api/promotions/automation-pause.js');

const {
  seatRateComps,
  chooseSeatAward,
  awardSessionRateComp,
  awardTournamentEntryComp,
} = await import('../../src/lib/commander/compRateEarning.js');
const { announceBigWin } = await import('../../src/lib/commander/bigWinTakeover.js');
const { readAutomationPause, isAutomationPaused } = await import('../../src/lib/commander/automationPause.js');
const { summarizeCompLiabilityAging } = await import('../../src/lib/commander/compExpiry.js');
const { buildPromotionsLedger, payoutSource } = await import('../../src/lib/commander/promotionsLedger.js');
const { verifyReceiptVerificationToken } = await import('../../src/lib/commander/receiptVerification.js');
const { buildIrsIrisW2gCsv } = await import('../../src/lib/commander/irsEfileExport.js');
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
  db.uniqueKeys = {
    commander_floor_operation_receipts: ['venue_id', 'request_id'],
  };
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

  it('high-hands/[id] pays atomically via fn_commander_promo_payout_atomic and voids via single-statement CAS (zero TOCTOU)', async () => {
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

    // Void unpaid verified high hand uses single-statement atomic CAS update (never calls void RPC)
    const voidRes = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-101' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void' },
    });
    expect(voidRes.statusCode).toBe(200);
    expect(voidRes.body.high_hand.status).toBe('rejected');
    expect(voidRes.body.high_hand.verified).toBe(false);
    expect(voidRes.body.high_hand.verified_at).toBeNull();
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_promo_payout_atomic' && c.args.p_record_id === 'hh-101')).toBe(false);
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

  it('venue-scopes jackpot cageIdemKey and maps 23505 to HTTP 409 IDEMPOTENCY_KEY_CONFLICT across all 3 payout routes', async () => {
    const now = new Date().toISOString();
    const db = seed({
      commander_jackpot_ledger: [
        { id: 'jl-23505', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 100000, balance_after_cents: 100000, created_by: 'Mgr', created_at: now },
      ],
      commander_high_hands: [
        {
          id: 'hh-23505', venue_id: VENUE, player_id: 'u-hh-9', player_name: 'Pat',
          hand_rank: '8', table_number: 1, prize_amount: 400, verified: true,
          verified_at: now, status: 'verified', notes: 'Quads', created_at: now,
        },
      ],
      commander_promotions: [
        { id: 'promo-23505', venue_id: VENUE, name: 'Cash Promo', prize_type: 'cash', status: 'active' },
      ],
      commander_promotion_awards: [
        {
          id: 'aw-23505', venue_id: VENUE, promotion_id: 'promo-23505', player_id: 'u-aw-9',
          player_name: 'Sam', award_type: 'drawing', prize_value: 400,
          prize_description: 'Drawing', status: 'approved', metadata: {},
        },
      ],
      // Pre-seed colliding cash_out rows with mismatched amount / venue for HH and Award
      commander_cash_transactions: [
        { id: 'ct-hh', venue_id: OTHER_VENUE, type: 'cash_out', amount: 400, idempotency_key: 'promo-payout:high-hand:hh-23505' },
        { id: 'ct-aw', venue_id: VENUE, type: 'cash_out', amount: 999, idempotency_key: 'promo-payout:award:aw-23505' },
      ],
    });

    // 1. Jackpot payout carries venue-scoped cage key: promo-payout:pool-payout:<venueId>:<ref>
    const jpOk = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, pool: 'primary_bbj', entry_type: 'payout', amount: 400, winner_name: 'Alice' },
    });
    expect(jpOk.statusCode).toBe(200);
    const jpRpc = db.rpcCalls.find((c) => c.fn === 'fn_commander_jackpot_ledger_mutate');
    expect(jpRpc.args.p_cage_idempotency_key).toMatch(new RegExp(`^promo-payout:pool-payout:${VENUE}:`));

    // 2. Jackpot 23505 -> 409 IDEMPOTENCY_KEY_CONFLICT
    db.rpcHandlers.fn_commander_jackpot_ledger_mutate = () => ({
      data: null,
      error: { code: '23505', message: 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict' },
    });
    const jpConflict = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, pool: 'primary_bbj', entry_type: 'payout', amount: 200, winner_name: 'Alice' },
    });
    expect(jpConflict.statusCode).toBe(409);
    expect(jpConflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // 3. High-hand 23505 (real cmdRpcHarness cross-venue check) -> 409 IDEMPOTENCY_KEY_CONFLICT
    const hhConflict = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-23505' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay' },
    });
    expect(hhConflict.statusCode).toBe(409);
    expect(hhConflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(db.tables.commander_high_hands[0].status).toBe('verified');

    // 4. Award 23505 (real cmdRpcHarness mismatched amount check) -> 409 IDEMPOTENCY_KEY_CONFLICT
    const awConflict = await call(awardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-23505', awardId: 'aw-23505' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay' },
    });
    expect(awConflict.statusCode).toBe(409);
    expect(awConflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(db.tables.commander_promotion_awards[0].status).toBe('approved');
  });

  it('executes jackpot-ledger transfer atomically in 1 RPC: single GET entry, P0001 overdraft rollback, and 23505 conflict handling', async () => {
    const now = new Date().toISOString();
    const db = seed({
      commander_jackpot_ledger: [
        { id: 'jl-src', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 100000, balance_after_cents: 100000, created_by: 'Mgr', created_at: now },
      ],
    });

    // 1. Clean transfer executes in a SINGLE RPC call and shows as ONE transfer entry on GET
    const okXfer = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': 'idem-p5-xfer-1' },
      body: { venue_id: VENUE, pool: 'primary_bbj', target_pool: 'high_hand_pool', entry_type: 'transfer', amount: 200, note: 'Weekly seed' },
    });
    expect(okXfer.statusCode).toBe(200);
    const xferRpcCalls = db.rpcCalls.filter((c) => c.fn === 'fn_commander_jackpot_ledger_mutate');
    expect(xferRpcCalls).toHaveLength(1);
    expect(xferRpcCalls[0].args.p_entry_type).toBe('transfer');
    expect(xferRpcCalls[0].args.p_target_pool_key).toBe('high_hand_pool');
    expect(xferRpcCalls[0].args.p_amount_cents).toBe(20000);

    const getAfter = await call(jackpotLedgerHandler, {
      method: 'GET',
      headers: await staffHeader(MANAGER_1),
      query: { venue_id: String(VENUE) },
    });
    expect(getAfter.statusCode).toBe(200);
    expect(getAfter.body.data.pools.primary_bbj).toBe(800);
    expect(getAfter.body.data.pools.high_hand_pool).toBe(200);
    const transferEntries = getAfter.body.data.entries.filter((e) => e.entry_type === 'transfer');
    expect(transferEntries).toHaveLength(1);
    expect(transferEntries[0]).toMatchObject({ pool: 'primary_bbj', target_pool: 'high_hand_pool', amount: 200, note: 'Weekly seed' });
    expect(getAfter.body.data.entries.some((e) => /\[TRANSFER_(?:IN|FROM):/i.test(String(e.note || '')))).toBe(false);

    // 2. Transfer overdraft refused atomically with 400 (zero partial debit on source, zero credit on target)
    const rowsBeforeOverdraft = db.tables.commander_jackpot_ledger.length;
    const overdraftXfer = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, pool: 'primary_bbj', target_pool: 'backup_bbj', entry_type: 'transfer', amount: 5000 },
    });
    expect(overdraftXfer.statusCode).toBe(400);
    expect(overdraftXfer.body.error).toContain('Insufficient Pool Balance');
    expect(db.tables.commander_jackpot_ledger).toHaveLength(rowsBeforeOverdraft);

    // 3. RPC-level 23505 transfer idempotency conflict maps cleanly to HTTP 409 IDEMPOTENCY_KEY_CONFLICT
    db.rpcHandlers.fn_commander_jackpot_ledger_mutate = () => ({
      data: null,
      error: { code: '23505', message: 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict' },
    });
    const conflictXfer = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, pool: 'primary_bbj', target_pool: 'backup_bbj', entry_type: 'transfer', amount: 50 },
    });
    expect(conflictXfer.statusCode).toBe(409);
    expect(conflictXfer.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('returns 409 when awards/[awardId] void RPC returns a null record', async () => {
    const db = seed({
      commander_promotion_awards: [{
        id: 'aw-null-void', venue_id: VENUE, promotion_id: 'promo-1',
        player_name: 'Pat', award_type: 'drawing', prize_value: 100,
        prize_description: 'Drawing', status: 'approved', metadata: {},
      }],
    });
    db.rpcHandlers.fn_commander_promo_payout_atomic = () => ({ data: { record: null }, error: null });

    const res = await call(awardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-1', awardId: 'aw-null-void' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void' },
    });
    expect(res.statusCode).toBe(409);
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

    // Concurrent race BETWEEN initial read and CAS update on is_default=true:
    // loser gets 409 CONCURRENT_MODIFICATION and MUST NOT clear rate-1.is_default!
    const t1 = fresh.body.rate.updated_at;
    const origFrom = db.client.from;
    let racedOnce = false;
    db.client.from = (table) => {
      const b = origFrom(table);
      if (table === 'commander_comp_rates' && !racedOnce) {
        const origMaybe = b.maybeSingle;
        b.maybeSingle = async () => {
          const out = await origMaybe.call(b);
          if (!racedOnce && out.data?.id === 'rate-2') {
            racedOnce = true;
            const liveRow = db.tables.commander_comp_rates.find((r) => r.id === 'rate-2');
            liveRow.updated_at = '2026-12-13T05:00:00.000Z';
          }
          return out;
        };
      }
      return b;
    };
    const lostRace = await call(compRatesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER_1),
      body: { id: 'rate-2', is_default: true, expected_updated_at: t1 },
    });
    expect(lostRace.statusCode).toBe(409);
    expect(lostRace.body.code).toBe(CONCURRENT_MODIFICATION_CODE);
    expect(db.tables.commander_comp_rates.find((r) => r.id === 'rate-1').is_default).toBe(true);
    expect(db.tables.commander_comp_rates.find((r) => r.id === 'rate-2').is_default).toBe(false);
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

  it('fails SAFE on DB read errors (GET -> 503, isAutomationPaused -> true without throwing)', async () => {
    const db = seed({
      commander_comp_rates: [{
        id: 'r-hourly', venue_id: VENUE, name: 'Hourly Cash', rate_type: 'hourly',
        comp_value: 2, min_minutes: 0, is_active: true, is_default: true,
      }],
    });
    db.failTables.commander_venue_settings = true;

    const readRes = await readAutomationPause(harness.client(), VENUE);
    expect(readRes.error).toBeTruthy();

    const getRes = await call(automationPauseHandler, {
      method: 'GET',
      headers: await staffHeader(FLOOR),
      query: { venue_id: String(VENUE) },
    });
    expect(getRes.statusCode).toBe(503);
    expect(getRes.body.code).toBe('AUTOMATION_PAUSE_UNAVAILABLE');

    expect(await isAutomationPaused(harness.client(), VENUE)).toBe(true);

    const session = { id: 'sess-err', venue_id: VENUE, member_id: 'm-1' };
    const seatRes = await seatRateComps(harness.client(), session, 120);
    expect(seatRes.hourly).toBeNull();
    expect(seatRes.skipped_reason).toBe('automation_paused');
    expect(chooseSeatAward(seatRes, 2, 120)).toMatchObject({ amount: 0, skipped_reason: 'automation_paused' });

    const tvRes = await announceBigWin({ headers: {} }, harness.client(), {
      venueId: VENUE,
      kind: 'high_hand',
      winnerName: 'Pat',
      amount: 1000,
    });
    expect(tvRes).toEqual({ sent: false, skipped: true, skipped_reason: 'automation_paused', error: null });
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

// ============================================================================
// 5. Phase 5 Atomic RPC, Signed QR, W-2G TIN & Heartbeat Telemetry Hardening
// ============================================================================
describe('5. Phase 5 Atomic RPC, Signed QR, W-2G TIN & Heartbeat Telemetry Hardening', () => {
  it('high-hands/[id] atomically creates linked fractional award, mints verifiable signed QR, distinguishes rejected P0001, and cascades void via awards/[awardId]', async () => {
    const now = new Date().toISOString();
    const db = seed({
      commander_promotions: [
        { id: 'promo-hh-p5', venue_id: VENUE, name: 'Hourly High Hand', promotion_type: 'high_hand', prize_type: 'cash', status: 'active' },
      ],
      commander_high_hands: [
        {
          id: 'hh-p5-1', venue_id: VENUE, promotion_id: 'promo-hh-p5', player_id: 'u-hh-p5',
          player_name: 'Clara Cents', hand_rank: '9', table_number: 6, prize_amount: 2500.50,
          verified: true, verified_at: now, status: 'verified', notes: 'Straight Flush', created_at: now,
        },
        {
          id: 'hh-p5-rej', venue_id: VENUE, promotion_id: 'promo-hh-p5', player_id: 'u-hh-p5',
          player_name: 'Rory Race', hand_rank: '8', table_number: 2, prize_amount: 400,
          verified: true, verified_at: now, status: 'verified', notes: 'Quads', created_at: now,
        },
      ],
    });

    const payRes = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-p5-1' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay', approver_pin: PIN_MGR2 },
    });
    expect(payRes.statusCode).toBe(200);
    expect(payRes.body.linked_award_id).toBeTruthy();
    expect(payRes.body.award).toBeTruthy();
    expect(payRes.body.award.prize_value).toBe(2500.5);
    expect(payRes.body.award.metadata.high_hand_id).toBe('hh-p5-1');
    expect(payRes.body.verification_token).toBeTruthy();
    expect(payRes.body.verification_url).toContain('/commander/verify-receipt?t=');
    const verified = verifyReceiptVerificationToken(payRes.body.verification_token);
    expect(verified).toEqual({
      valid: true,
      payload: { k: 'hh', id: 'hh-p5-1', v: VENUE, a: 250050 },
    });
    expect(db.tables.commander_print_jobs[0].payload.receipts[0].verification_token).toBe(payRes.body.verification_token);
    expect(db.tables.commander_print_jobs[0].payload.receipts[0].verification_url).toBe(payRes.body.verification_url);
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_promo_payout_atomic' && c.args.p_linked_promotion_id === 'promo-hh-p5')).toBe(true);

    // Void the linked award -> cascades to cage, W-2G, and commander_high_hands
    const voidRes = await call(awardIdHandler, {
      method: 'PUT',
      query: { id: 'promo-hh-p5', awardId: payRes.body.linked_award_id },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void', notes: 'Disqualified hand' },
    });
    expect(voidRes.statusCode).toBe(200);
    expect(voidRes.body.linked_high_hand_id).toBe('hh-p5-1');
    expect(voidRes.body.linked_high_hand_voided).toBe(true);
    expect(voidRes.body.tax_voided_count).toBe(1);
    expect(db.tables.commander_high_hands.find((h) => h.id === 'hh-p5-1').status).toBe('rejected');
    expect(db.tables.commander_cash_transactions[0].voided_at).toBeTruthy();
    expect(db.tables.commander_tax_events).toHaveLength(0);

    // Race where DB rejects high hand before RPC runs -> P0001 with 'rejected' returns distinct error message
    db.rpcHandlers.fn_commander_promo_payout_atomic = () => ({
      data: null,
      error: { code: 'P0001', message: 'fn_commander_promo_payout_atomic: rejected high hand hh-p5-rej cannot be paid' },
    });
    const rejRes = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-p5-rej' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'pay' },
    });
    expect(rejRes.statusCode).toBe(409);
    expect(rejRes.body.error).toBe('Rejected High Hand Cannot Be Paid');
  });

  it('promotions/[id]/awards POST mark_paid=true routes atomically through fn_commander_promo_payout_atomic with exact cents and signed QR', async () => {
    const db = seed({
      commander_promotions: [
        { id: 'promo-draw-p5', venue_id: VENUE, name: 'Cash Drawing', promotion_type: 'drawing', prize_type: 'cash', prize_value: 325.75, status: 'active' },
      ],
    });

    const createPaid = await call(awardsHandler, {
      method: 'POST',
      query: { id: 'promo-draw-p5' },
      headers: await staffHeader(MANAGER_1),
      body: {
        player_id: 'u-draw-1',
        player_name: 'Devon Draw',
        prize_value: 325.75,
        mark_paid: true,
      },
    });
    expect(createPaid.statusCode).toBe(201);
    expect(createPaid.body.award.status).toBe('paid');
    expect(createPaid.body.award.prize_value).toBe(325.75);
    expect(createPaid.body.cage_tx_id).toBeTruthy();
    expect(createPaid.body.print_job_id).toBeTruthy();
    expect(createPaid.body.verification_token).toBeTruthy();
    expect(createPaid.body.verification_url).toContain('/commander/verify-receipt?t=');
    expect(verifyReceiptVerificationToken(createPaid.body.verification_token)).toEqual({
      valid: true,
      payload: { k: 'award', id: String(createPaid.body.award.id), v: VENUE, a: 32575 },
    });
    expect(db.tables.commander_cash_transactions).toHaveLength(1);
    expect(db.tables.commander_cash_transactions[0].amount).toBe(325.75);
    expect(db.tables.commander_print_jobs[0].payload.receipts[0].verification_token).toBe(createPaid.body.verification_token);
    expect(db.rpcCalls.some((c) => c.fn === 'fn_commander_promo_payout_atomic' && c.args.p_source_kind === 'award' && c.args.p_action === 'pay')).toBe(true);
  });

  it('jackpot-ledger emits IRS-valid event_types, carries refused TIN 24% withholding, cross-links promotionsLedger, eliminates phantom house top-up, mirrors house top-up, and mints signed QR', async () => {
    const now = new Date().toISOString();
    const db = seed({
      commander_tax_events: [
        {
          id: 'te-prior-refused', venue_id: VENUE, player_id: 'u-refused',
          event_type: 'high_hand', event_date: '2026-12-01', gross_amount: 1000,
          tin_status: 'refused', tin_status_at: '2026-12-01T10:00:00Z',
          withholding_required: true, withholding_rate: 0.24, withholding_amount: 240,
          w2g_generated: true, created_at: '2026-12-01T10:00:00Z',
        },
      ],
      commander_jackpot_ledger: [
        { id: 'jl-p5-main', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 250000, balance_after_cents: 250000, created_by: 'Mgr', created_at: now },
        { id: 'jl-p5-bak', venue_id: VENUE, pool_key: 'backup_bbj', entry_type: 'drop', amount_cents: 30000, balance_after_cents: 30000, created_by: 'Mgr', created_at: now },
        { id: 'jl-p5-hh', venue_id: VENUE, pool_key: 'high_hand_pool', entry_type: 'drop', amount_cents: 250000, balance_after_cents: 250000, created_by: 'Mgr', created_at: now },
      ],
    });

    // 1. Primary BBJ full payout with NO explicit seed_amount -> p_auto_drain_backup=true, zero house top-up, bad_beat_jackpot W-2G with 24% withholding
    const bbjPay = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': 'idem-p5-bbj-1' },
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 2500,
        winner_name: 'Refused Winner',
        player_id: 'u-refused',
        approver_pin: PIN_MGR2,
        note: 'BBJ Auto Drain',
      },
    });
    expect(bbjPay.statusCode).toBe(200);
    expect(bbjPay.body.data.pools.primary_bbj).toBe(300);
    expect(bbjPay.body.data.pools.backup_bbj).toBe(0);
    expect(bbjPay.body.data.backup_auto_seed.house_topup_cents).toBe(0);
    expect(bbjPay.body.verification_token).toBeTruthy();
    expect(bbjPay.body.verification_url).toContain('/commander/verify-receipt?t=');
    expect(verifyReceiptVerificationToken(bbjPay.body.verification_token)).toEqual({
      valid: true,
      payload: { k: 'jackpot', id: bbjPay.body.data.entry.id, v: VENUE, a: 250000 },
    });

    const bbjRpc = db.rpcCalls.find((c) => c.fn === 'fn_commander_jackpot_ledger_mutate');
    expect(bbjRpc.args.p_tax_event_type).toBe('bad_beat_jackpot');
    expect(bbjRpc.args.p_auto_drain_backup).toBe(true);
    expect(bbjRpc.args.p_seed_amount_cents).toBeNull();

    const bbjTax = bbjPay.body.data.w2g_event;
    expect(bbjTax.event_type).toBe('bad_beat_jackpot');
    expect(bbjTax.tin_status).toBe('refused');
    expect(bbjTax.withholding_required).toBe(true);
    expect(bbjTax.withholding_rate).toBe(0.24);
    expect(bbjTax.withholding_amount).toBe(600);
    expect(bbjTax.notes).toContain(`[RECORD_ID:${bbjPay.body.data.entry.id}]`);
    expect(bbjTax.notes).toContain(`[Source: pool-payout:${VENUE}:`);

    // 2. High-hand pool payout emits 'high_hand' event_type and 'jackpot' receipt kind (pointing to commander_jackpot_ledger)
    const hhPoolPay = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: { ...(await staffHeader(MANAGER_1)), 'idempotency-key': 'idem-p5-hhpool-1' },
      body: {
        venue_id: VENUE,
        pool: 'high_hand_pool',
        entry_type: 'payout',
        amount: 2500,
        winner_name: 'Hannah High',
        player_id: 'u-refused',
        approver_pin: PIN_MGR2,
      },
    });
    expect(hhPoolPay.statusCode).toBe(200);
    expect(hhPoolPay.body.data.w2g_event.event_type).toBe('high_hand');
    expect(verifyReceiptVerificationToken(hhPoolPay.body.verification_token).payload.k).toBe('jackpot');

    // 3. Verify IRS W-2G Box 3 wagerTypeLabel for EVERY RPC-emitted event_type (never falls into 'Poker Tournament')
    const csv = buildIrsIrisW2gCsv([bbjTax, hhPoolPay.body.data.w2g_event], { name: 'Proof Club' });
    expect(csv).toContain('Bad Beat Jackpot');
    expect(csv).toContain('High Hand Promotion');
    expect(csv).not.toContain('Poker Tournament');

    // 4. Verify promotionsLedger payoutSource + W-2G cross-link on BOTH cage row and pool payout row
    const cageRow = db.tables.commander_cash_transactions[0];
    expect(payoutSource(cageRow.idempotency_key)).toBe('jackpot_pool');
    const builtLedger = buildPromotionsLedger({
      startIso: new Date(Date.now() - 3600000).toISOString(),
      endIso: new Date(Date.now() + 3600000).toISOString(),
      payouts: [cageRow],
      poolEntries: [{
        id: bbjPay.body.data.entry.id,
        at: bbjPay.body.data.entry.at,
        pool: 'primary_bbj',
        pool_label: 'Primary Bad Beat',
        entry_type: 'payout',
        amount: 2500,
        actor: 'Manager One',
      }],
      taxEvents: [bbjTax],
    });
    const cageLedgerRow = builtLedger.rows.find((r) => r.event === 'Cage Payout');
    const poolLedgerRow = builtLedger.rows.find((r) => r.event === 'Jackpot Pool Payout');
    expect(cageLedgerRow.kind).toBe('jackpot_pool');
    expect(cageLedgerRow.w2g_unfiled).toBe(true);
    expect(cageLedgerRow.tax_event_id).toBe(bbjTax.id);
    expect(poolLedgerRow.w2g_unfiled).toBe(true);
    expect(poolLedgerRow.tax_event_id).toBe(bbjTax.id);

    // 5. Explicit seed_amount > backup balance mirrors BOTH seed_in (exact intermediate balance) AND house_topup_entry_id
    await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, pool: 'backup_bbj', entry_type: 'drop', amount: 150 },
    });
    const topupPay = await call(jackpotLedgerHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 300,
        seed_amount: 400,
        winner_name: 'Topup Winner',
      },
    });
    expect(topupPay.statusCode).toBe(200);
    expect(topupPay.body.data.backup_auto_seed.house_topup_amount).toBe(250);
    expect(topupPay.body.data.backup_auto_seed.house_topup_entry_id).toBeTruthy();
    const mirrorSeedEntries = topupPay.body.data.auto_seed_entries || [];
    const seedInMirror = mirrorSeedEntries.find((e) => e.id === topupPay.body.data.backup_auto_seed.seed_in_entry_id);
    const houseMirror = mirrorSeedEntries.find((e) => e.id === topupPay.body.data.backup_auto_seed.house_topup_entry_id);
    expect(seedInMirror).toMatchObject({ entry_type: 'seed_in', amount: 150, balance_after: 150 });
    expect(houseMirror).toMatchObject({ entry_type: 'seed', amount: 250, balance_after: 400 });
  });

  it('comps/expiry validates venue_id, maps 22023 -> 400, paginates >500 expiring/eligible members via p_member_offset, and sorts deterministically', async () => {
    const now = Date.now();
    const expiringMembers = Array.from({ length: 505 }, (_, i) => ({
      id: `m-exp-${String(i + 1).padStart(4, '0')}`,
      venue_id: VENUE,
      first_name: 'Exp',
      last_name: String(i + 1),
      comp_balance: 25,
      last_visit: new Date(now - 82 * 86400000).toISOString(),
      created_at: new Date(now - 200 * 86400000).toISOString(),
    }));
    const db = seed({ commander_members: expiringMembers });

    // 1. Invalid venue_id rejected with 400
    const badVenue = await call(expiryHandler, {
      method: 'GET',
      headers: await staffHeader({ ...OWNER, venue_id: null }),
      query: { venue_id: 'not-a-number' },
    });
    expect(badVenue.statusCode).toBe(400);

    // 2. Paginated send_warnings across 505 expiring members calls p_member_offset=0 and p_member_offset=500
    const warnRes = await call(expiryHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: VENUE, action: 'send_warnings' },
    });
    expect(warnRes.statusCode).toBe(200);
    expect(warnRes.body.data.warned_count).toBe(505);
    expect(warnRes.body.data.total_eligible_warnings).toBe(505);
    const agingCalls = db.rpcCalls.filter((c) => c.fn === 'fn_commander_comp_liability_aging');
    expect(agingCalls.map((c) => c.args.p_member_offset)).toEqual([0, 500]);

    // 3. Deterministic ID tiebreaker in summarizeCompLiabilityAging
    const tied = summarizeCompLiabilityAging([
      { id: 'mem-z', comp_balance: 50, last_visit: new Date(now - 82 * 86400000).toISOString() },
      { id: 'mem-a', comp_balance: 50, last_visit: new Date(now - 82 * 86400000).toISOString() },
      { id: 'mem-m', comp_balance: 50, last_visit: new Date(now - 120 * 86400000).toISOString() },
      { id: 'mem-b', comp_balance: 50, last_visit: new Date(now - 120 * 86400000).toISOString() },
    ], { expiryDays: 90, warningDays: 14, now: new Date(now) });
    expect(tied.expiring_soon_members.map((m) => m.id)).toEqual(['mem-a', 'mem-z']);
    expect(tied.eligible_members.map((m) => m.id)).toEqual(['mem-b', 'mem-m']);

    // 4. SQLSTATE 22023 from RPC maps cleanly to HTTP 400
    db.rpcHandlers.fn_commander_comp_liability_aging = () => ({
      data: null,
      error: { code: '22023', message: 'fn_commander_comp_liability_aging: p_expiry_days must be >= 0' },
    });
    const invalidParam = await call(expiryHandler, {
      method: 'GET',
      headers: await staffHeader(OWNER),
      query: { venue_id: String(VENUE) },
    });
    expect(invalidParam.statusCode).toBe(400);
  });

  it('CAS race-loss readback returns fresh current_updated_at (never null) across promotions/[id], comps/rates, and displays/[deviceId]/config', async () => {
    const t0 = '2026-12-13T01:00:00.000Z';
    const tWinner = '2026-12-13T09:00:00.000Z';
    const db = seed({
      commander_promotions: [{
        id: 'promo-race', venue_id: VENUE, name: 'Race Promo', promotion_type: 'high_hand',
        prize_value: 200, status: 'active', updated_at: t0,
      }],
      commander_comp_rates: [{
        id: 'rate-race', venue_id: VENUE, name: 'Race Rate', rate_type: 'hourly',
        comp_value: 2, is_default: false, updated_at: t0,
      }],
      commander_table_displays: [{
        id: 'disp-race', device_id: 'tv-race-1', venue_id: VENUE,
        display_mode: 'waitlist', rotation_screens: ['waitlist'],
        rotation_interval: 15, is_active: true, updated_at: t0,
      }],
    });

    // Inject mid-flight concurrent writer after first maybeSingle read on each table
    const origFrom = db.client.from;
    const raced = new Set();
    db.client.from = (table) => {
      const b = origFrom(table);
      if (['commander_promotions', 'commander_comp_rates', 'commander_table_displays'].includes(table) && !raced.has(table)) {
        const origMaybe = b.maybeSingle;
        b.maybeSingle = async () => {
          const out = await origMaybe.call(b);
          if (!raced.has(table) && out.data?.updated_at === t0) {
            raced.add(table);
            const live = db.tables[table][0];
            live.updated_at = tWinner;
          }
          return out;
        };
      }
      return b;
    };

    const pRes = await call(promotionIdHandler, {
      method: 'PUT',
      query: { id: 'promo-race' },
      headers: await staffHeader(MANAGER_1),
      body: { name: 'Loser Edit', expected_updated_at: t0 },
    });
    expect(pRes.statusCode).toBe(409);
    expect(pRes.body.current_updated_at).toBe(tWinner);

    const rRes = await call(compRatesHandler, {
      method: 'PUT',
      headers: await staffHeader(MANAGER_1),
      body: { id: 'rate-race', comp_value: 5, expected_updated_at: t0 },
    });
    expect(rRes.statusCode).toBe(409);
    expect(rRes.body.current_updated_at).toBe(tWinner);

    const dRes = await call(displayConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-race-1' },
      headers: await staffHeader(MANAGER_1),
      body: { rotation_interval: 30, expected_updated_at: t0 },
    });
    expect(dRes.statusCode).toBe(409);
    expect(dRes.body.current_updated_at).toBe(tWinner);
  });

  it('both heartbeat routes call fn_commander_display_heartbeat_telemetry, capture all Fire TV Pro telemetry, preserve staff config, and do not bump CAS updated_at', async () => {
    const t0 = '2026-12-13T01:00:00.000Z';
    const db = seed({
      commander_table_displays: [{
        id: 'disp-hb-1', device_id: 'tv-hb-1', venue_id: VENUE,
        display_mode: 'waitlist', rotation_screens: ['waitlist'],
        rotation_interval: 15, is_online: false, updated_at: t0,
        config: {
          tv_schedule: { enabled: true },
          audio_profile: { volume: 75 },
          reload_requested_at: '2026-12-13T00:30:00.000Z',
        },
      }],
    });

    // 1. /api/displays/[deviceId]/heartbeat captures ALL Fire TV Pro fields + reported_screen
    const devHb = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-hb-1' },
      headers: await staffHeader(MANAGER_1),
      body: {
        screen: 'waitlist',
        app_version: '2.9.0',
        viewport: '1920x1080',
        orientation: 'landscape',
        is_fullscreen: true,
        wake_lock: 'screen+video',
        stage_scale: 1.25,
        rotation_deg: 0,
        overscan_pct: 2.5,
        is_fire_tv: true,
        audio_unlocked: true,
      },
    });
    expect(devHb.statusCode).toBe(200);
    expect(devHb.body.reload_requested_at).toBe('2026-12-13T00:30:00.000Z');
    const rowAfterDev = db.tables.commander_table_displays[0];
    expect(rowAfterDev.updated_at).toBe(t0);
    expect(rowAfterDev.reported_screen).toBe('waitlist');
    expect(rowAfterDev.config.tv_schedule).toEqual({ enabled: true });
    expect(rowAfterDev.config.audio_profile).toEqual({ volume: 75 });
    expect(rowAfterDev.config.telemetry).toMatchObject({
      is_fullscreen: true,
      wake_lock: 'screen+video',
      stage_scale: 1.25,
      rotation_deg: 0,
      overscan_pct: 2.5,
      is_fire_tv: true,
      audio_unlocked: true,
    });

    // 2. /api/displays/heartbeat also uses fn_commander_display_heartbeat_telemetry and preserves updated_at
    const mainHb = await call(displayHeartbeatHandler, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        device_id: 'tv-hb-1',
        screen: 'promotions',
        is_fire_tv: true,
        is_fullscreen: true,
      },
    });
    expect(mainHb.statusCode).toBe(200);
    expect(db.tables.commander_table_displays[0].updated_at).toBe(t0);
    expect(db.tables.commander_table_displays[0].reported_screen).toBe('promotions');
    expect(db.rpcCalls.filter((c) => c.fn === 'fn_commander_display_heartbeat_telemetry')).toHaveLength(2);

    // 3. Subsequent staff CAS edit with original t0 STILL SUCCEEDS (no false 409 from heartbeats!)
    const cfgSave = await call(displayConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-hb-1' },
      headers: await staffHeader(MANAGER_1),
      body: { rotation_interval: 20, expected_updated_at: t0 },
    });
    expect(cfgSave.statusCode).toBe(200);
    expect(cfgSave.body.data.display.rotation_interval).toBe(20);
    expect(cfgSave.body.data.display.updated_at).not.toBe(t0);
  });
});
