/**
 * Promotions Hardening Audit Anti-Regression Suite (Lane H1)
 *
 * Covers all 15 permanent root-cause fixes across Promotions Compliance,
 * Jackpots, W-2G, Close-Day Tie-Out, Role Matrix Parity, and Domain A hardening.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';

const ROOT = resolve(__dirname, '../..');
const readRepoFile = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/promotionTotals', () => ({ recomputePromotionTotals: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/socialAutoPost', () => ({ publishVenueSocialEvent: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToPlayer: vi.fn(async () => ({ sent: 0 })) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueRolloverHour: vi.fn(async () => 0),
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 })),
}));
vi.mock('../../src/lib/commander/bigWinTakeover', () => ({
  announceBigWin: vi.fn(async () => ({ sent: true })),
  readBigWinsEnabled: vi.fn(async () => true),
  BIG_WIN_SETTING_PATH: ['promotions', 'tv_big_wins'],
}));

const { default: jackpotLedger } = await import('../../pages/api/promotions/jackpot-ledger.js');
const { default: promotionsIndex } = await import('../../pages/api/promotions/index.js');
const { default: promotionIdHandler } = await import('../../pages/api/promotions/[id].js');
const { default: promoDrawing } = await import('../../pages/api/promotions/[id]/drawing.js');
const { default: promoAwardId } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { default: highHandsIndex } = await import('../../pages/api/high-hands/index.js');
const { default: highHandIdHandler } = await import('../../pages/api/high-hands/[id].js');

const { normalizePromotionFields, VALID_PROMOTION_TYPES } = await import('../../src/lib/commander/promotionFields.js');
const { getIneligibleDrawingEntryKeys } = await import('../../src/lib/commander/promotionCompliance.js');
const { computeDayMoneySummary, computeDayPromotionsTieOut } = await import('../../src/lib/commander/dayMoneySummary.js');
const {
  journalSummaryFromDayMoney,
  buildCloseDayAccountingSummary,
  buildQuickBooksJournalCsv,
  buildXeroJournalCsv,
  buildAccountingJournalLines,
} = await import('../../src/lib/commander/accountingExport.js');
const { computeCageReconciliation } = await import('../../src/lib/commander/accountingPeriodLock.js');
const { canDo } = await import('../../src/lib/commander/promotionRoles.js');
const { businessDateKey } = await import('../../src/lib/commander/businessDate.js');
const { sanitizeDuplicatedPromoSettings } = await import('../../src/components/commander/promotions/tabs/promotionsShared.js');
const {
  ACTION_LABEL_MAP,
  getActionBadgeClasses,
  isDebitLedgerAction,
} = await import('../../src/components/commander/promotions/JackpotPoolLedgerPanel.jsx');

const VENUE = 88;
const PIN_MGR1 = '1212';
const PIN_MGR2 = '3434';

const OWNER = { ...staffRow('own-1', VENUE, 'owner'), display_name: 'Room Owner', pin_code: '9090' };
const MANAGER_1 = { ...staffRow('mgr-1', VENUE, 'manager'), display_name: 'Manager One', pin_code: PIN_MGR1 };
const MANAGER_2 = { ...staffRow('mgr-2', VENUE, 'manager'), display_name: 'Manager Two', pin_code: PIN_MGR2 };
const ADMIN = { ...staffRow('adm-1', VENUE, 'admin'), display_name: 'Room Admin', pin_code: '5656' };
const FLOOR = { ...staffRow('flr-1', VENUE, 'floor'), display_name: 'Floor Lead', pin_code: '7878' };

function seed(extra = {}) {
  const db = resetWithExtras({
    commander_staff: [OWNER, MANAGER_1, MANAGER_2, ADMIN, FLOOR],
    commander_venue_settings: [{ venue_id: VENUE, room_open: true, desk_customization: {}, updated_at: new Date(Date.now() - 600000).toISOString() }],
    commander_venues: [{ id: VENUE, name: 'Hardening Card Club' }],
    commander_members: [],
    commander_self_exclusions: [],
    commander_promotions: [],
    commander_promotion_awards: [],
    commander_high_hands: [],
    commander_progressive_jackpots: [],
    commander_jackpot_ledger: [],
    commander_cash_transactions: [],
    commander_tax_events: [],
    commander_print_jobs: [],
    commander_notifications: [],
    commander_player_preferences: [],
    commander_floor_operation_receipts: [],
    commander_activity_log: [],
    commander_table_sessions: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_member_comp_log: [],
    commander_comp_redemptions: [],
    commander_day_closes: [],
    profiles: [],
    ...extra,
  });
  db.uniqueKeys = {
    commander_floor_operation_receipts: ['venue_id', 'request_id'],
  };
  installDeskPatch(db);
  db.rpcHandlers.fn_verify_staff_pin = async (params) => {
    const match = (db.tables.commander_staff || []).find(
      (s) => String(s.venue_id) === String(params?.p_venue_id)
        && s.is_active !== false
        && String(s.pin_code || '') === String(params?.p_pin || '')
    );
    return { data: match ? match.id : null, error: null };
  };
  // Mirror Postgres `created_at timestamptz default now()` on tables that rely on DB defaults
  const realFrom = db.client.from;
  db.client.from = (tableName) => {
    const builder = realFrom(tableName);
    if (tableName === 'commander_floor_operation_receipts' || tableName === 'commander_cash_transactions') {
      const realInsert = builder.insert;
      builder.insert = (payload) => {
        const stamped = Array.isArray(payload)
          ? payload.map((r) => ({ created_at: new Date().toISOString(), ...r }))
          : { created_at: new Date().toISOString(), ...payload };
        return realInsert.call(builder, stamped);
      };
    }
    return builder;
  };
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

// ============================================================================
// 1. Reserve-Pool Payout Cage Tie-Out
// ============================================================================
describe('1. Reserve-pool payout writes cage row and ties out to zero variance', () => {
  it('calls recordPromoPayout on jackpot-ledger payout and produces cage_tie_out_variance === 0', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T18:00:00Z'));
    const todayKey = businessDateKey(new Date(), 'America/Chicago', 0);
    const db = seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        desk_customization: {
          dual_custody_promo_threshold: 0,
          tc_config: {
            last_open_day: { business_date: todayKey, opening_bank: 2000 },
            jackpot_pools: {
              primary_bbj: 5000,
              backup_bbj: 1000,
              high_hand_pool: 500,
              splash_pot_pool: 0,
              entries: [],
            },
          },
        },
        updated_at: new Date(Date.now() - 60000).toISOString(),
      }],
      commander_jackpot_ledger: [
        { id: 'jl-seed-1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 500000, balance_after_cents: 500000, created_by: 'Mgr', created_at: new Date(Date.now() - 120000).toISOString() },
        { id: 'jl-seed-2', venue_id: VENUE, pool_key: 'backup_bbj', entry_type: 'drop', amount_cents: 100000, balance_after_cents: 100000, created_by: 'Mgr', created_at: new Date(Date.now() - 120000).toISOString() },
        { id: 'jl-seed-3', venue_id: VENUE, pool_key: 'high_hand_pool', entry_type: 'drop', amount_cents: 50000, balance_after_cents: 50000, created_by: 'Mgr', created_at: new Date(Date.now() - 120000).toISOString() },
      ],
    });

    const res = await call(jackpotLedger, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 400,
        winner_name: 'Alice Ace',
        note: 'Reserve BBJ Payout',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.cage_recorded).toBe(true);
    expect(res.body.data.cage_recorded).toBe(true);
    expect(db.tables.commander_cash_transactions).toHaveLength(1);
    expect(db.tables.commander_cash_transactions[0].amount).toBe(400);
    expect(db.tables.commander_cash_transactions[0].idempotency_key).toMatch(/^promo-payout:pool-payout:/);

    const money = await computeDayMoneySummary(harness.client(), VENUE, todayKey, {
      timeZone: 'America/Chicago',
      rolloverHour: 0,
      includePromotions: true,
    });
    expect(money.cage.promo_payout_cash).toBe(400);
    expect(money.cage.total_promo_payouts).toBe(400);
    expect(money.cage.expected_cash_drawer).toBe(1600);
    expect(money.promotions.total_promo_payouts).toBe(400);
    expect(money.promotions.cage_tie_out_variance).toBe(0);
  });
});

// ============================================================================
// 2 & 3. Close-Day UI promo_payout_cash & QuickBooks/Xero CSV Byte-for-Byte Parity
// ============================================================================
describe('2 & 3. Close-Day UI promo_payout_cash and QuickBooks/Xero CSV parity', () => {
  it('close-day.js copies promo_payout_cash and matches server computeCageReconciliation', () => {
    const src = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
    ].map(readRepoFile).join('\n');
    expect(src).toContain('useState({ promo_payout_cash: 0 })');
    expect(src).toContain('promo_payout_cash: asNumber(cage.promo_payout_cash, 0)');
    expect(src).toContain('data-testid="close-day-promotions-tie-out"');
    expect(src).toContain('Promotions &amp; Jackpot Tie-Out');

    const serverRecon = computeCageReconciliation({
      startingBank: 2000,
      cashIn: 1500,
      cashOut: 600,
      payouts: 450,
      countedCash: 2450,
    });
    expect(serverRecon.expected_closing_cash).toBe(2450);
    expect(serverRecon.variance).toBe(0);
  });

  it('produces byte-for-byte identical QuickBooks and Xero CSVs vs journalSummaryFromDayMoney (accounts 2300/5150 + adjustments)', () => {
    const dateKey = '2026-12-11';
    const venueName = 'Hardening Card Club';
    const dayMoney = {
      cage: {
        total_buy_ins: 1600,
        buy_ins_only: 1400,
        total_cash_outs: 800,
        total_time_sales: 120,
        total_memberships: 80,
        net_drop: 800,
        total_promo_payouts: 500,
        promo_payout_cash: 500,
      },
      revenue: {
        time_revenue: 120,
        membership_revenue: 80,
        tournament_fees: 60,
        comps_awarded: 45,
      },
      promotions: {
        jackpot_drops_total: 900,
        total_promo_payouts: 500,
        cage_promo_payouts_total: 500,
        cage_tie_out_variance: 0,
      },
      adjustments_net_delta: -25,
    };

    const serverSummary = journalSummaryFromDayMoney(dayMoney, {
      dateKey,
      venueName,
      cashVariance: 10,
      adjustmentsNetDelta: -25,
    });
    const liveUiSummary = buildCloseDayAccountingSummary({
      record: null,
      todayKey: dateKey,
      venueName,
      dayStats: {
        time_revenue: 120,
        membership_revenue: 80,
        tournament_revenue: 60,
        comps_awarded: 45,
        peak_tables: 6,
      },
      cageStats: dayMoney.cage,
      promotionsTieOut: dayMoney.promotions,
      adjustmentsNetDelta: -25,
      hasActualCash: true,
      cashVariance: 10,
    });
    const closedUiSummary = buildCloseDayAccountingSummary({
      record: {
        close_date: dateKey,
        totals: {
          time_revenue: 120,
          membership_revenue: 80,
          tournament_revenue: 60,
          comps_awarded: 45,
          cash_variance: 10,
          buy_ins_only: 1400,
          total_buy_ins: 1600,
          total_cash_outs: 800,
          promotions_tie_out: dayMoney.promotions,
          adjustments_net_delta: -25,
        },
      },
      todayKey: dateKey,
      venueName,
    });

    const serverQb = buildQuickBooksJournalCsv(serverSummary, { venueName });
    const liveQb = buildQuickBooksJournalCsv(liveUiSummary, { venueName });
    const closedQb = buildQuickBooksJournalCsv(closedUiSummary, { venueName });
    expect(liveQb).toBe(serverQb);
    expect(closedQb).toBe(serverQb);

    const serverXero = buildXeroJournalCsv(serverSummary, { venueName });
    const liveXero = buildXeroJournalCsv(liveUiSummary, { venueName });
    const closedXero = buildXeroJournalCsv(closedUiSummary, { venueName });
    expect(liveXero).toBe(serverXero);
    expect(closedXero).toBe(serverXero);

    const lines = buildAccountingJournalLines(liveUiSummary, { date: dateKey, venueName });
    const codes = lines.map((l) => l.account_code);
    expect(codes).toContain('2300');
    expect(codes).toContain('5150');
    expect(lines.some((l) => l.memo.includes('Manager Adjusting Entries'))).toBe(true);
  });
});

// ============================================================================
// 4. Self-Exclusion & Ban Gate Hardening
// ============================================================================
describe('4. Self-exclusion and ban gate hardening', () => {
  it('refuses reserve-pool payout for a banned or self-excluded player BEFORE mutating balances', async () => {
    const db = seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        desk_customization: {
          dual_custody_promo_threshold: 0,
          tc_config: {
            jackpot_pools: { primary_bbj: 3000, backup_bbj: 500, high_hand_pool: 0, splash_pot_pool: 0, entries: [] },
          },
        },
        updated_at: new Date(Date.now() - 60000).toISOString(),
      }],
      commander_members: [
        { id: 'mem-banned', venue_id: VENUE, user_id: 'u-banned', first_name: 'Banned', last_name: 'Player', membership_status: 'banned' },
      ],
    });

    const res = await call(jackpotLedger, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 500,
        member_id: 'mem-banned',
        winner_name: 'Banned Player',
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('PLAYER_BANNED');
    expect(db.tables.commander_venue_settings[0].desk_customization.tc_config.jackpot_pools.primary_bbj).toBe(3000);
    expect(db.tables.commander_jackpot_ledger).toHaveLength(0);
    expect(db.tables.commander_cash_transactions).toHaveLength(0);
  });

  it('paginates commander_self_exclusions past 500 rows and filters by venue/network scope', async () => {
    const futureIso = new Date(Date.now() + 86400000 * 30).toISOString();
    const exclusions = [];
    // Insert 550 exclusions for OTHER venues plus 520 for THIS venue so row > 500 is tested under keyset pagination
    for (let i = 1; i <= 550; i++) {
      exclusions.push({
        id: `ex-other-${String(i).padStart(4, '0')}`,
        venue_id: 999,
        member_id: `other-mem-${i}`,
        player_id: null,
        exclusion_type: 'temporary',
        exclusion_status: 'active',
        scope: 'venue',
        expires_at: futureIso,
        lifted_at: null,
      });
    }
    for (let i = 1; i <= 520; i++) {
      exclusions.push({
        id: `ex-local-${String(i).padStart(4, '0')}`,
        venue_id: VENUE,
        member_id: `local-mem-${i}`,
        player_id: null,
        exclusion_type: 'temporary',
        exclusion_status: 'active',
        scope: 'venue',
        expires_at: futureIso,
        lifted_at: null,
      });
    }
    exclusions.push({
      id: 'ex-z-network-tail',
      venue_id: 999,
      member_id: 'net-excluded-mem',
      player_id: null,
      exclusion_type: 'permanent',
      exclusion_status: 'active',
      scope: 'network',
      expires_at: null,
      lifted_at: null,
    });
    seed({ commander_self_exclusions: exclusions });

    const ineligible = await getIneligibleDrawingEntryKeys(harness.client(), VENUE, [
      { key: 'm:local-mem-520', member_id: 'local-mem-520' },
      { key: 'm:net-excluded-mem', member_id: 'net-excluded-mem' },
      { key: 'm:other-mem-10', member_id: 'other-mem-10' },
      { key: 'm:clean-mem', member_id: 'clean-mem' },
    ]);

    expect(ineligible.has('m:local-mem-520')).toBe(true);
    expect(ineligible.has('m:net-excluded-mem')).toBe(true);
    expect(ineligible.has('m:other-mem-10')).toBe(false);
    expect(ineligible.has('m:clean-mem')).toBe(false);
  });

  it.each(['2026-01-13T06:05:00Z', '2026-01-13T18:05:00Z'])('filters banned and self-excluded members out of drawing add_qualifying so total_tickets is not inflated (%s)', async (asOf) => {
    const now = Date.parse(asOf);
    const start = new Date(now - 3 * 3600000).toISOString();
    const end = new Date(now - 60000).toISOString();
    // Cover the seeded seat-time window even when the three-hour session
    // crosses Chicago midnight; this test verifies eligibility, not wall time.
    const fromKey = businessDateKey(new Date(start), 'America/Chicago', 0);
    const toKey = businessDateKey(new Date(end), 'America/Chicago', 0);

    seed({
      commander_promotions: [{
        id: 'draw-1',
        venue_id: VENUE,
        name: 'Friday Drawing',
        promotion_type: 'drawing',
        prize_type: 'cash',
        prize_value: 500,
        status: 'active',
        start_date: fromKey,
        end_date: toKey,
        settings: { drawing: { hours_per_ticket: 1, exclude_previous_winners: true, entries: [], draws: [] } },
        updated_at: new Date(now - 60000).toISOString(),
      }],
      commander_members: [
        { id: 'mem-ok', venue_id: VENUE, first_name: 'Good', last_name: 'Player', membership_status: 'active' },
        { id: 'mem-ban', venue_id: VENUE, first_name: 'Banned', last_name: 'Player', membership_status: 'banned' },
        { id: 'mem-ex', venue_id: VENUE, first_name: 'Excluded', last_name: 'Player', membership_status: 'active' },
      ],
      commander_self_exclusions: [
        {
          id: 'ex-draw-1',
          venue_id: VENUE,
          member_id: 'mem-ex',
          exclusion_type: 'permanent',
          exclusion_status: 'active',
          scope: 'venue',
          lifted_at: null,
        },
      ],
      commander_table_sessions: [
        { id: 's1', venue_id: VENUE, member_id: 'mem-ok', player_name: 'Good Player', started_at: start, ended_at: end, total_paused_minutes: 0 },
        { id: 's2', venue_id: VENUE, member_id: 'mem-ban', player_name: 'Banned Player', started_at: start, ended_at: end, total_paused_minutes: 0 },
        { id: 's3', venue_id: VENUE, member_id: 'mem-ex', player_name: 'Excluded Player', started_at: start, ended_at: end, total_paused_minutes: 0 },
      ],
    });

    const res = await call(promoDrawing, {
      method: 'POST',
      query: { id: 'draw-1' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'add_qualifying' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.entries).toHaveLength(1);
    expect(res.body.data.entries[0].member_id).toBe('mem-ok');
    expect(res.body.data.total_tickets).toBe(2);
  });
});

// ============================================================================
// 5. Postgres CHECK 'custom' -> 'other' + Non-Existent Columns Stripped
// ============================================================================
describe('5. Promotion type CHECK validation and nonexistent column mapping', () => {
  it('maps custom -> other, accepts all live CHECK types, and returns 400 on unknown promotion_type', async () => {
    for (const validType of VALID_PROMOTION_TYPES) {
      expect(normalizePromotionFields({ promotion_type: validType }).value.promotion_type).toBe(validType);
    }
    expect(normalizePromotionFields({ promotion_type: 'custom' }).value.promotion_type).toBe('other');
    expect(normalizePromotionFields({ promotion_type: 'bogus_xyz' }).error).toBe('Invalid Promotion Type');

    const db = seed();
    const createCustom = await call(promotionsIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, name: 'Custom Promo', promotion_type: 'custom', prize_value: 250 },
    });
    expect(createCustom.statusCode).toBe(201);
    expect(createCustom.body.promotion.promotion_type).toBe('other');

    const createBad = await call(promotionsIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: { venue_id: VENUE, name: 'Invalid Promo', promotion_type: 'made_up_type' },
    });
    expect(createBad.statusCode).toBe(400);

    const promoId = createCustom.body.promotion.id;
    const updateAlias = await call(promotionIdHandler, {
      method: 'PUT',
      query: { id: promoId },
      headers: await staffHeader(MANAGER_1),
      body: { promo_type: 'custom', prize_amount: 400 },
    });
    expect(updateAlias.statusCode).toBe(200);
    const savedRow = db.tables.commander_promotions.find((p) => p.id === promoId);
    expect(savedRow.promotion_type).toBe('other');
    expect(savedRow.prize_value).toBe(400);
    expect('promo_type' in savedRow).toBe(false);
    expect('prize_amount' in savedRow).toBe(false);

    const updateBad = await call(promotionIdHandler, {
      method: 'PUT',
      query: { id: promoId },
      headers: await staffHeader(MANAGER_1),
      body: { promotion_type: 'unsupported_type' },
    });
    expect(updateBad.statusCode).toBe(400);
  });
});

// ============================================================================
// 6. Backup BBJ Auto-Seed Chronological Balances, Mapping & UI Sign
// ============================================================================
describe('6. Backup BBJ auto-seed chronological ordering, mapping, and ledger UI helpers', () => {
  it('writes payout < seed_in (balanceAfterPayout + transfer) < reset with strictly increasing timestamps', async () => {
    const db = seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        desk_customization: {
          dual_custody_promo_threshold: 0,
          backup_jackpot_map: { 'jp-main': 'jp-backup' },
        },
        updated_at: new Date(Date.now() - 60000).toISOString(),
      }],
      commander_progressive_jackpots: [
        { id: 'jp-main', venue_id: VENUE, name: 'Main BBJ', current_amount: 10000, seed_amount: 8000, status: 'active' },
        { id: 'jp-backup', venue_id: VENUE, name: 'Backup BBJ', current_amount: 2500, seed_amount: 1000, status: 'active' },
      ],
    });

    // Partial payout of $6,000 leaves $4,000; reset to $8,000 requires $4,000 seed:
    // $2,500 from jp-backup (seed_in balance_after = 4000 + 2500 = 6500) + $1,500 house top-up (reset balance_after = 8000)
    const res = await call(promotionsIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        resource: 'jackpot',
        action: 'payout_jackpot',
        venue_id: VENUE,
        jackpot_id: 'jp-main',
        payout_amount: 6000,
        reset_amount: 8000,
        loser_pct: 50,
        winner_pct: 25,
        table_pct: 25,
        loser_name: 'Loser One',
        winner_name: 'Winner Two',
      },
    });

    expect(res.statusCode).toBe(200);
    const mainRows = db.tables.commander_jackpot_ledger
      .filter((r) => r.pool_key === 'progressive:jp-main')
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    expect(mainRows.map((r) => r.entry_type)).toEqual(['payout', 'seed_in', 'reset']);
    expect(mainRows.map((r) => r.balance_after_cents)).toEqual([400000, 650000, 800000]);
    expect(new Date(mainRows[0].created_at).getTime()).toBeLessThan(new Date(mainRows[1].created_at).getTime());
    expect(new Date(mainRows[1].created_at).getTime()).toBeLessThan(new Date(mainRows[2].created_at).getTime());
  });

  it('restricts primary_bbj backup dropdown to reserve pools and renders transfer_out as negative red debit', () => {
    const modalSrc = readRepoFile('src/components/commander/promotions/PromotionComplianceSettingsModal.jsx');
    expect(modalSrc).toContain("mp.id === 'primary_bbj'");
    expect(modalSrc).toContain('RESERVE_BACKUP_OPTIONS.filter((o) => o.value !== mp.id)');

    expect(ACTION_LABEL_MAP.transfer_out).toBe('Transfer Out');
    expect(ACTION_LABEL_MAP.transfer_in).toBe('Transfer In');
    expect(ACTION_LABEL_MAP.seed_in).toBe('Auto-Seed In');
    expect(isDebitLedgerAction('payout')).toBe(true);
    expect(isDebitLedgerAction('transfer_out')).toBe(true);
    expect(isDebitLedgerAction('seed_in')).toBe(false);
    expect(getActionBadgeClasses('transfer_out')).toContain('text-[#EF4444]');

    const panelSrc = readRepoFile('src/components/commander/promotions/JackpotPoolLedgerPanel.jsx');
    expect(panelSrc).toContain('if (payload.backup_auto_seed?.seeded)');
    expect(panelSrc).toContain('fetchLedger()');
  });
});

// ============================================================================
// 7. Complete Idempotency-Key Wiring
// ============================================================================
describe('7. Request-level idempotency across jackpot-ledger, high-hands POST, and UI callers', () => {
  it('replays POST /api/promotions/jackpot-ledger on duplicate Idempotency-Key and retries after 409 dual-custody', async () => {
    const db = seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        desk_customization: {
          dual_custody_promo_threshold: 600,
          tc_config: {
            jackpot_pools: { primary_bbj: 2000, backup_bbj: 0, high_hand_pool: 0, splash_pot_pool: 0, entries: [] },
          },
        },
        updated_at: new Date(Date.now() - 60000).toISOString(),
      }],
      commander_jackpot_ledger: [
        { id: 'jl-idem-seed', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 200000, balance_after_cents: 200000, created_by: 'Mgr', created_at: new Date(Date.now() - 120000).toISOString() },
      ],
    });

    const key = 'idem-jl-payout-001';
    const baseHeaders = { ...(await staffHeader(MANAGER_1)), 'idempotency-key': key };

    // First attempt without approver PIN -> 409 DUAL_CUSTODY_REQUIRED (marks receipt failed)
    const first = await call(jackpotLedger, {
      method: 'POST',
      headers: baseHeaders,
      body: { venue_id: VENUE, pool: 'primary_bbj', entry_type: 'payout', amount: 800, winner_name: 'Bob' },
    });
    expect(first.statusCode).toBe(409);

    // Retry with same key + second staff PIN -> 200
    const second = await call(jackpotLedger, {
      method: 'POST',
      headers: baseHeaders,
      body: { venue_id: VENUE, pool: 'primary_bbj', entry_type: 'payout', amount: 800, winner_name: 'Bob', approver_pin: PIN_MGR2 },
    });
    expect(second.statusCode).toBe(200);
    expect(second.body.data.pools.primary_bbj).toBe(1200);

    // Duplicate retry after commit -> exact replay without mutating balance a second time
    const replay = await call(jackpotLedger, {
      method: 'POST',
      headers: baseHeaders,
      body: { venue_id: VENUE, pool: 'primary_bbj', entry_type: 'payout', amount: 800, winner_name: 'Bob', approver_pin: PIN_MGR2 },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['Idempotency-Replayed'] || replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.data.entry.id).toBe(second.body.data.entry.id);
    expect(db.tables.commander_cash_transactions).toHaveLength(1);
    expect(db.tables.commander_venue_settings[0].desk_customization.tc_config.jackpot_pools.primary_bbj).toBe(1200);
  });

  it('replays POST /api/high-hands on duplicate Idempotency-Key without creating a second row', async () => {
    const db = seed();
    const headers = { ...(await staffHeader(MANAGER_1)), 'idempotency-key': 'idem-hh-create-001' };
    const body = {
      venue_id: VENUE,
      player_name: 'Cara Flush',
      hand_description: 'Quad Queens',
      hand_rank: 8,
      prize_amount: 300,
      auto_verify: true,
    };

    const first = await call(highHandsIndex, { method: 'POST', headers, body });
    expect(first.statusCode).toBe(201);
    expect(db.tables.commander_high_hands).toHaveLength(1);

    const replay = await call(highHandsIndex, { method: 'POST', headers, body });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers['Idempotency-Replayed'] || replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.high_hand.id).toBe(first.body.high_hand.id);
    expect(db.tables.commander_high_hands).toHaveLength(1);
  });

  it('UI callers send Idempotency-Key on handleVerify, handleVoid, and HighHandsTab onSubmitHand', () => {
    const hhPage = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
    ].map(readRepoFile).join('\n');
    const verifyBlock = hhPage.slice(hhPage.indexOf('const handleVerify ='), hhPage.indexOf('const executePayHand ='));
    const voidBlock = hhPage.slice(hhPage.indexOf('const handleVoid ='), hhPage.indexOf('const handleDelete ='));
    expect(verifyBlock).toContain("'Idempotency-Key': makeIdempotencyKey()");
    expect(voidBlock).toContain("'Idempotency-Key': makeIdempotencyKey()");

    const hhTab = readRepoFile('src/components/commander/promotions/tabs/HighHandsTab.jsx');
    expect(hhTab).toContain("'Idempotency-Key': makeIdempotencyKey()");
  });
});

// ============================================================================
// 8. W-2G Void Cleanup & BBJ 0%-Loser Split
// ============================================================================
describe('8. W-2G void cleanup and BBJ 0%-loser split drafting', () => {
  it('deletes ungenerated W-2G drafts and annotates generated W-2G records when voiding a paid award', async () => {
    const nowIso = new Date().toISOString();
    const db = seed({
      commander_promotions: [
        { id: 'promo-1', venue_id: VENUE, name: 'Big Drawing', promotion_type: 'drawing', prize_type: 'cash', status: 'active' },
      ],
      commander_promotion_awards: [
        { id: 'aw-draft', promotion_id: 'promo-1', venue_id: VENUE, player_name: 'Draft Winner', award_type: 'drawing', prize_value: 2500, status: 'paid', paid_at: nowIso, metadata: {} },
        { id: 'aw-filed', promotion_id: 'promo-1', venue_id: VENUE, player_name: 'Filed Winner', award_type: 'drawing', prize_value: 2500, status: 'paid', paid_at: nowIso, metadata: {} },
      ],
      commander_tax_events: [
        { id: 'tx-draft', venue_id: VENUE, event_type: 'promotion', event_date: '2026-12-12', gross_amount: 2500, w2g_generated: false, notes: '[Player: Draft Winner] [Source: award:aw-draft] Big Drawing' },
        { id: 'tx-filed', venue_id: VENUE, event_type: 'promotion', event_date: '2026-12-12', gross_amount: 2500, w2g_generated: true, notes: '[Player: Filed Winner] [Source: award:aw-filed] Big Drawing' },
      ],
    });

    const r1 = await call(promoAwardId, {
      method: 'PUT',
      query: { id: 'promo-1', awardId: 'aw-draft' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void' },
    });
    expect(r1.statusCode).toBe(200);
    expect(db.tables.commander_tax_events.find((t) => t.id === 'tx-draft')).toBeUndefined();

    const r2 = await call(promoAwardId, {
      method: 'PUT',
      query: { id: 'promo-1', awardId: 'aw-filed' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'void' },
    });
    expect(r2.statusCode).toBe(200);
    const filedRow = db.tables.commander_tax_events.find((t) => t.id === 'tx-filed');
    expect(filedRow).toBeTruthy();
    expect(filedRow.notes).toContain('[VOIDED]');
  });

  it('drafts no loser W-2G on 0%-loser BBJ split and drafts winner W-2G even with blank winner_name', async () => {
    const db = seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        desk_customization: { dual_custody_promo_threshold: 0 },
        updated_at: new Date(Date.now() - 60000).toISOString(),
      }],
      commander_progressive_jackpots: [
        { id: 'jp-split', venue_id: VENUE, name: 'Mini BBJ', current_amount: 5000, seed_amount: 1000, status: 'active' },
      ],
    });

    const res = await call(promotionsIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        resource: 'jackpot',
        action: 'payout_jackpot',
        venue_id: VENUE,
        jackpot_id: 'jp-split',
        payout_amount: 4000,
        reset_amount: 1000,
        loser_pct: 0,
        winner_pct: 100,
        table_pct: 0,
        loser_name: '',
        winner_name: '',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(db.tables.commander_tax_events).toHaveLength(1);
    const tax = db.tables.commander_tax_events[0];
    expect(tax.gross_amount).toBe(4000);
    expect(tax.notes).toContain('[Player: Bad Beat Winner]');
    expect(tax.notes).toContain(':winner]');
    expect(tax.notes).not.toContain(':loser]');
  });
});

// ============================================================================
// 9. Complete Role Matrix UI/API Parity Across All 7 Roles
// ============================================================================
describe('9. Role matrix UI/API parity across all 7 roles', () => {
  it('enforces exact per-action role permissions for all 7 staff roles', () => {
    const roles = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'cashier', 'brush'];
    const matrix = (action) => roles.filter((r) => canDo(r, action));

    expect(matrix('award.record')).toEqual(['owner', 'manager']);
    expect(matrix('award.approve')).toEqual(['owner', 'manager']);
    expect(matrix('award.pay')).toEqual(['owner', 'manager', 'admin']);
    expect(matrix('award.void')).toEqual(['owner', 'manager']);
    expect(matrix('highhand.pay')).toEqual(['owner', 'manager']);
    expect(matrix('highhand.verify')).toEqual(['owner', 'manager', 'admin', 'dualrate', 'floor']);
    expect(matrix('highhand.prize')).toEqual(['owner', 'manager', 'admin', 'dualrate', 'floor']);
    expect(matrix('highhand.auto_verify')).toEqual(['owner', 'manager']);
    expect(matrix('highhand.tv_publish')).toEqual(['owner', 'manager', 'admin']);
    expect(matrix('promotion.create')).toEqual(['owner', 'manager']);
    expect(matrix('jackpot.manage')).toEqual(['owner', 'manager']);
  });

  it('wires explicit per-action permission flags in Promotions UI, RecordHighHandModal, and High Hands TV takeover', () => {
    const promoPage = readRepoFile('pages/commander/promotions.js');
    expect(promoPage).toContain("canRecordAward = canDo(staff, 'award.record')");
    expect(promoPage).toContain("canApproveAward = canDo(staff, 'award.approve')");
    expect(promoPage).toContain("canPayAward = canDo(staff, 'award.pay')");
    expect(promoPage).toContain("canVoidAward = canDo(staff, 'award.void')");
    expect(promoPage).toContain("canPayHighHand = canDo(staff, 'highhand.pay')");
    expect(promoPage).toContain("canVerifyHighHand = canDo(staff, 'highhand.verify')");
    expect(promoPage).toContain('promotionId={highHandPromo?.id || null}');

    const recordModal = readRepoFile('src/components/commander/promotions/RecordHighHandModal.jsx');
    expect(recordModal).toContain("canDo(staff, 'highhand.prize')");
    expect(recordModal).toContain("canDo(staff, 'highhand.auto_verify')");
    expect(recordModal).toContain('promotion_id: promotionId || null');

    const hhPage = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
    ].map(readRepoFile).join('\n');
    expect(hhPage).toContain("const canPublishTv = canDo(staffRole, 'highhand.tv_publish');");
    expect(hhPage).toContain('disabled={publishingTv || !canPublishTv}');
    expect(hhPage).toContain('disabled={!canPublishTv || submitting');
    expect(hhPage.match(/reasonFor\('highhand\.tv_publish'\)/g)).toHaveLength(2);
  });
});

// ============================================================================
// 10. dayMoneySummary Exact Dedupe & Live Solvency Reserves
// ============================================================================
describe('10. dayMoneySummary exact promo deduplication and live solvency reserves', () => {
  it('deduplicates linked high hands and BBJ awards by exact ID without under-counting manual awards, and uses live pool reserves', async () => {
    const now = new Date().toISOString();
    const startIso = new Date(Date.now() - 3600000).toISOString();
    const endIso = new Date(Date.now() + 3600000).toISOString();
    const todayKey = businessDateKey(new Date(), 'America/Chicago', 0);

    seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        room_open: true,
        desk_customization: {
          tc_config: {
            jackpot_pools: {
              primary_bbj: 1500,
              backup_bbj: 500,
              high_hand_pool: 400,
              splash_pot_pool: 100,
            },
          },
        },
      }],
      commander_progressive_jackpots: [
        { id: 'jp-live', venue_id: VENUE, name: 'Live BBJ', current_amount: 12000, status: 'active' },
        { id: 'jp-closed', venue_id: VENUE, name: 'Closed BBJ', current_amount: 99999, status: 'closed' },
      ],
      commander_promotion_awards: [
        // Manual high_hand award (no High Hand ID link) -> $300 MUST be counted
        { id: 'aw-hh-manual', venue_id: VENUE, award_type: 'high_hand', prize_value: 300, status: 'paid', paid_at: now, notes: 'Manual Bonus', metadata: {} },
        // Linked high_hand award -> deduplicates hh-linked ($500)
        { id: 'aw-hh-linked', venue_id: VENUE, award_type: 'high_hand', prize_value: 500, status: 'paid', paid_at: now, notes: 'High Hand ID hh-linked', metadata: {} },
        // Manual bad_beat award (no metadata.jackpot_id) -> $250 MUST be counted
        { id: 'aw-bbj-manual', venue_id: VENUE, award_type: 'bad_beat', prize_value: 250, status: 'paid', paid_at: now, notes: 'Consolation', metadata: {} },
        // Linked bad_beat award -> deduplicates progressive:jp-live payout ($5,000)
        { id: 'aw-bbj-linked', venue_id: VENUE, award_type: 'bad_beat', prize_value: 5000, status: 'paid', paid_at: now, notes: 'Winner', metadata: { jackpot_id: 'jp-live' } },
      ],
      commander_high_hands: [
        { id: 'hh-linked', venue_id: VENUE, prize_amount: 500, status: 'paid', updated_at: now, created_at: now },
        { id: 'hh-standalone', venue_id: VENUE, prize_amount: 400, status: 'paid', updated_at: now, created_at: now },
      ],
      commander_jackpot_ledger: [
        // Progressive payout for jp-live ($5,000), zero drops today
        { id: 'jl-pay', venue_id: VENUE, pool_key: 'progressive:jp-live', entry_type: 'payout', amount_cents: 500000, balance_after_cents: 1200000, created_at: now },
        // Latest dedicated row for primary_bbj overrides JSON 1500 -> 2000
        { id: 'jl-res', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'seed', amount_cents: 50000, balance_after_cents: 200000, created_at: now },
      ],
    });

    const tieOut = await computeDayPromotionsTieOut(harness.client(), VENUE, todayKey, {
      timeZone: 'America/Chicago',
      rolloverHour: 0,
      range: { start: startIso, end: endIso },
    });

    // Exact total: 300 (manual HH) + 500 (linked HH) + 400 (standalone HH) + 250 (manual BBJ) + 5000 (ledger BBJ) = 6450
    expect(tieOut.total_promo_payouts).toBe(6450);
    // Live reserves: 12000 (active jp-live only) + (2000 primary_bbj + 500 backup_bbj + 400 high_hand_pool + 100 splash_pot_pool) = 15000
    expect(tieOut.solvency.reserves_held).toBe(15000);
    expect(tieOut.solvency.status).not.toBe('critical');
  });
});

// ============================================================================
// 11. Remaining Domain A Hardening
// ============================================================================
describe('11. Domain A hardening: invalid high-hand rank 400, editor double-submit, toast z-index, duplicate strip, drawing award link', () => {
  it('PUT /api/high-hands/[id] returns HTTP 400 on unrecognized hand_rank instead of writing null', async () => {
    const db = seed({
      commander_high_hands: [
        { id: 'hh-edit-1', venue_id: VENUE, player_name: 'Pat', hand_rank: '8', notes: 'Quad Tens', status: 'pending', created_at: new Date().toISOString() },
      ],
    });

    const res = await call(highHandIdHandler, {
      method: 'PUT',
      query: { id: 'hh-edit-1' },
      headers: await staffHeader(MANAGER_1),
      body: { hand_rank: 'Not A Real Poker Hand' },
    });

    expect(res.statusCode).toBe(400);
    expect(db.tables.commander_high_hands[0].hand_rank).toBe('8');
  });

  it('strips runtime drawing entries/draws and rollover timestamps on duplicate while preserving config', () => {
    const cleaned = sanitizeDuplicatedPromoSettings({
      display_order: 2,
      interval_minutes: 60,
      current_rollover: 750,
      last_period_closed_at: '2026-12-11T10:00:00Z',
      period_started_at: '2026-12-11T10:00:00Z',
      last_rollover_at: '2026-12-11T09:00:00Z',
      drawing: {
        hours_per_ticket: 2,
        exclude_previous_winners: true,
        entries: [{ key: 'm:1', manual_tickets: 5 }],
        draws: [{ id: 'draw-old' }],
      },
    });
    expect(cleaned.display_order).toBe(2);
    expect(cleaned.interval_minutes).toBe(60);
    expect(cleaned.current_rollover).toBeUndefined();
    expect(cleaned.last_period_closed_at).toBeUndefined();
    expect(cleaned.period_started_at).toBeUndefined();
    expect(cleaned.last_rollover_at).toBeUndefined();
    expect(cleaned.drawing).toEqual({ hours_per_ticket: 2, exclude_previous_winners: true });
  });

  it('resolves commander_members.user_id into drawing award player_id and retries saveDrawing on optimistic conflict', async () => {
    const nowIso = new Date().toISOString();
    const db = seed({
      commander_members: [
        { id: 'mem-win', venue_id: VENUE, user_id: 'user-linked-42', first_name: 'Lucky', last_name: 'Winner', membership_status: 'active' },
      ],
      commander_promotions: [{
        id: 'draw-retry',
        venue_id: VENUE,
        name: 'Cash Drawing',
        promotion_type: 'drawing',
        prize_type: 'cash',
        prize_value: 300,
        status: 'active',
        settings: {
          drawing: {
            hours_per_ticket: 1,
            exclude_previous_winners: true,
            entries: [{ key: 'm:mem-win', member_id: 'mem-win', player_name: 'Lucky Winner', manual_tickets: 3, qualifying_tickets: 0 }],
            draws: [],
          },
        },
        updated_at: nowIso,
      }],
    });

    // Inject a single optimistic-concurrency bump right before the award_id back-link update
    let promoUpdateCount = 0;
    const origFromFn = db.client.from;
    db.client.from = (table) => {
      const builder = origFromFn(table);
      if (table === 'commander_promotions') {
        const origUpdate = builder.update.bind(builder);
        builder.update = (vals) => {
          promoUpdateCount += 1;
          if (promoUpdateCount === 2) {
            // Simulate another writer bumping updated_at right before first back-link attempt
            db.tables.commander_promotions[0].updated_at = new Date(Date.now() + 5000).toISOString();
          }
          return origUpdate(vals);
        };
      }
      return builder;
    };

    const res = await call(promoDrawing, {
      method: 'POST',
      query: { id: 'draw-retry' },
      headers: await staffHeader(MANAGER_1),
      body: { action: 'draw', prize_value: 300 },
    });

    expect(res.statusCode).toBe(200);
    expect(db.tables.commander_promotion_awards).toHaveLength(1);
    expect(db.tables.commander_promotion_awards[0].player_id).toBe('user-linked-42');
    const savedDraw = db.tables.commander_promotions[0].settings.drawing.draws[0];
    expect(savedDraw.award_id).toBe(db.tables.commander_promotion_awards[0].id);
    expect(promoUpdateCount).toBeGreaterThanOrEqual(3);
  });

  it('guards PromotionEditorModal against double-submit, raises Promotions toast zIndex above scrim, and pre-formats HighHandDisplay ranks', () => {
    const editorSrc = readRepoFile('src/components/commander/promotions/PromotionEditorModal.jsx');
    expect(editorSrc).toContain('savingRef.current');
    expect(editorSrc.match(/isLoading=\{saving\}/g)).toHaveLength(3);

    const scrimCss = readRepoFile('styles/commander-satin-primitives.css');
    const scrimMatch = scrimCss.match(/\.cmd-satin-scrim[\s\S]*?z-index:\s*(\d+)/);
    const scrimZ = Number(scrimMatch?.[1] || 99999);
    const promoSrc = readRepoFile('pages/commander/promotions.js');
    const toastZMatch = promoSrc.match(/position:\s*'fixed',\s*bottom:\s*24,\s*right:\s*24,\s*zIndex:\s*(\d+)/);
    expect(Number(toastZMatch?.[1] || 0)).toBeGreaterThan(scrimZ);

    const hhTabSrc = readRepoFile('src/components/commander/promotions/tabs/HighHandsTab.jsx');
    expect(hhTabSrc).toContain('hand_rank: formatHandRankLabel(hh.hand_rank)');
    expect(hhTabSrc).toContain('throw new Error(errMsg)');
  });
});
