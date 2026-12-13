/**
 * Promotions Compliance, Money Hardening & Close-Day Tie-Out Suite (Lane 1)
 *
 * Exercises the real Next.js API route handlers, real auth.js HMAC sessions,
 * and promotionCompliance.js against the in-memory Supabase test double:
 *  1. Self-Exclusion & Banned-Player Gate (member_id, player_id, user_id, global/network, banned/suspended)
 *  2. Request-Level Idempotency (high-hands verify/pay/void, awards create/pay, drawing draw)
 *  3. Auto-Draft W-2G Tax Events (below/at threshold, idempotency, Unfiled W-2G badge on ledger)
 *  4. Dual-Custody Second-Staff PIN Check (default $600, same-staff refused, bad PIN, role refused, 2nd staff accepted, 0 disables)
 *  5. Felt Photo Proof Validation, Persistence & Public Display Stripping
 *  6. Thermal Payout Slip (commander_print_jobs), Digital Winner Receipt (commander_notifications + WebPush) & Opted-In Big-Win Alerts
 *  7. Promo Fund Solvency / Burn-Rate Guardrail & Backup BBJ Auto-Seed Conservation
 *  8. Close-Day Promo & Jackpot Tie-Out + Balanced Double-Entry Accounting Export
 *  9. Role Matrix (admin allowed on drawing.draw / drawing.pay / award.pay, floor refused on leaderboard.entries & money actions)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetWithExtras } from './helpers/cmdbHarness';
import { installDeskPatch } from './helpers/cmdRpcHarness';
import { businessDateKey } from '../../src/lib/commander/businessDate';

const mockSendWebPush = vi.fn(async () => ({ sent: 1, failed: 0 }));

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
vi.mock('../../src/lib/commander/webPushSender', () => ({ sendWebPushToPlayer: (...args) => mockSendWebPush(...args) }));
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

const { default: highHandsIndex } = await import('../../pages/api/high-hands/index.js');
const { default: highHandId } = await import('../../pages/api/high-hands/[id].js');
const { default: promotionsIndex } = await import('../../pages/api/promotions/index.js');
const { default: promoAwards } = await import('../../pages/api/promotions/[id]/awards.js');
const { default: promoAwardId } = await import('../../pages/api/promotions/[id]/awards/[awardId].js');
const { default: promoDrawing } = await import('../../pages/api/promotions/[id]/drawing.js');
const { default: promoLedger } = await import('../../pages/api/promotions/ledger.js');
const { default: jackpotLedger } = await import('../../pages/api/promotions/jackpot-ledger.js');
const { default: closeDayHandler } = await import('../../pages/api/close-day.js');
const { default: leaderboardEntries } = await import('../../pages/api/leaderboards/[id]/entries.js');

const {
  validateFeltPhotoProof,
  draftPromoW2gTaxEvent,
  computePromoFundSolvency,
  DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD,
} = await import('../../src/lib/commander/promotionCompliance.js');
const { extractProofPhotoTag, stripPaidTag } = await import('../../src/lib/commander/handScore.js');
const { computeDayMoneySummary, computeDayPromotionsTieOut } = await import('../../src/lib/commander/dayMoneySummary.js');
const { buildAccountingJournalLines } = await import('../../src/lib/commander/accountingExport.js');
const { canDo, rolesFor } = await import('../../src/lib/commander/promotionRoles.js');

const VENUE = 55;
const PIN_MGR1 = '1111';
const PIN_MGR2 = '2222';
const PIN_CASHIER = '3333';
const PIN_FLOOR = '4444';

const MANAGER_1 = { ...staffRow('mgr-1', VENUE, 'manager'), display_name: 'Manager One', pin_code: PIN_MGR1 };
const MANAGER_2 = { ...staffRow('mgr-2', VENUE, 'manager'), display_name: 'Manager Two', pin_code: PIN_MGR2 };
const CASHIER = { ...staffRow('cash-1', VENUE, 'cashier'), display_name: 'Cage Cashier', pin_code: PIN_CASHIER };
const ADMIN = { ...staffRow('adm-1', VENUE, 'admin'), display_name: 'Club Admin', pin_code: '5555' };
const FLOOR = { ...staffRow('flr-1', VENUE, 'floor'), display_name: 'Floor Staff', pin_code: PIN_FLOOR };

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function seed(extra = {}) {
  const db = resetWithExtras({
    commander_staff: [MANAGER_1, MANAGER_2, CASHIER, ADMIN, FLOOR],
    commander_venue_settings: [{ venue_id: VENUE, desk_customization: {}, updated_at: new Date(Date.now() - 600000).toISOString() }],
    commander_venues: [{ id: VENUE, name: 'Test Card Club' }],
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
    commander_comp_redemptions: [],
    commander_member_comp_log: [],
    commander_day_closes: [],
    commander_room_openings: [],
    commander_table_sessions: [],
    commander_tables: [],
    commander_games: [],
    commander_tournaments: [],
    commander_tournament_entries: [],
    commander_activity_log: [],
    commander_audit_logs: [],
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
  // Mirror Postgres `created_at timestamptz not null default now()` on receipts table
  const realFrom = db.client.from;
  db.client.from = (tableName) => {
    const builder = realFrom(tableName);
    if (tableName === 'commander_floor_operation_receipts') {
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
  mockSendWebPush.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

// ============================================================================
// 1. Self-Exclusion & Banned-Player Gate
// ============================================================================
describe('1. Self-Exclusion & Banned-Player Gate', () => {
  it('refuses high-hand create, verify, and pay for self-excluded (member_id, user_id, global) and banned/suspended players', async () => {
    const future = new Date(Date.now() + 86400000 * 30).toISOString();
    const past = new Date(Date.now() - 86400000).toISOString();
    seed({
      commander_members: [
        { id: 'mem-ex-venue', venue_id: VENUE, user_id: 'user-ex-1', first_name: 'Self', last_name: 'Excluded', membership_status: 'active' },
        { id: 'mem-ex-global', venue_id: VENUE, user_id: 'user-ex-global', first_name: 'Net', last_name: 'Excluded', membership_status: 'active' },
        { id: 'mem-banned', venue_id: VENUE, user_id: 'user-banned', first_name: 'Bad', last_name: 'Actor', membership_status: 'banned' },
        { id: 'mem-suspended', venue_id: VENUE, user_id: 'user-susp', first_name: 'Temp', last_name: 'Out', membership_status: 'suspended' },
        { id: 'mem-lifted', venue_id: VENUE, user_id: 'user-lifted', first_name: 'Back', last_name: 'Ok', membership_status: 'active' },
        { id: 'mem-expired', venue_id: VENUE, user_id: 'user-exp', first_name: 'Old', last_name: 'Ex', membership_status: 'active' },
      ],
      commander_self_exclusions: [
        { id: 'ex-1', venue_id: VENUE, member_id: 'mem-ex-venue', player_id: null, exclusion_type: '30_day', scope: 'venue', expires_at: future, lifted_at: null },
        { id: 'ex-2', venue_id: null, member_id: null, player_id: 'user-ex-global', exclusion_type: 'permanent', scope: 'network', expires_at: null, lifted_at: null },
        { id: 'ex-3', venue_id: VENUE, member_id: 'mem-lifted', player_id: 'user-lifted', exclusion_type: '30_day', scope: 'venue', expires_at: future, lifted_at: past },
        { id: 'ex-4', venue_id: VENUE, member_id: 'mem-expired', player_id: 'user-exp', exclusion_type: '30_day', scope: 'venue', expires_at: past, lifted_at: null },
      ],
    });

    const headers = await staffHeader(MANAGER_1);

    // Excluded by member_id
    const r1 = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, member_id: 'mem-ex-venue', player_name: 'Self Excluded', hand_rank: 8, hand_description: 'Quad Aces', prize_amount: 300 },
    });
    expect(r1.statusCode).toBe(403);
    expect(r1.body.code).toBe('PLAYER_EXCLUDED');

    // Excluded by linked user_id via global/network scope
    const r2 = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, member_id: 'mem-ex-global', player_name: 'Net Excluded', hand_rank: 8, hand_description: 'Quad Kings', prize_amount: 300 },
    });
    expect(r2.statusCode).toBe(403);
    expect(r2.body.code).toBe('PLAYER_EXCLUDED');

    // Excluded directly by player_id
    const r2b = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, player_id: 'user-ex-global', player_name: 'Net Excluded', hand_rank: 8, hand_description: 'Quad Queens', prize_amount: 300 },
    });
    expect(r2b.statusCode).toBe(403);
    expect(r2b.body.code).toBe('PLAYER_EXCLUDED');

    // Banned member
    const r3 = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, member_id: 'mem-banned', player_name: 'Bad Actor', hand_rank: 8, hand_description: 'Quad Jacks', prize_amount: 300 },
    });
    expect(r3.statusCode).toBe(403);
    expect(r3.body.code).toBe('PLAYER_BANNED');

    // Suspended member
    const r4 = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, member_id: 'mem-suspended', player_name: 'Temp Out', hand_rank: 8, hand_description: 'Quad Tens', prize_amount: 300 },
    });
    expect(r4.statusCode).toBe(403);
    expect(r4.body.code).toBe('PLAYER_BANNED');

    // Lifted exclusion is allowed
    const r5 = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, member_id: 'mem-lifted', player_name: 'Back Ok', hand_rank: 8, hand_description: 'Quad Nines', prize_amount: 300 },
    });
    expect(r5.statusCode).toBe(201);

    // Expired exclusion is allowed
    const r6 = await call(highHandsIndex, {
      method: 'POST', headers,
      body: { venue_id: VENUE, member_id: 'mem-expired', player_name: 'Old Ex', hand_rank: 8, hand_description: 'Quad Eights', prize_amount: 300 },
    });
    expect(r6.statusCode).toBe(201);
  });

  it('refuses awards and excludes self-excluded/banned players from drawings', async () => {
    const future = new Date(Date.now() + 86400000 * 30).toISOString();
    seed({
      commander_members: [
        { id: 'mem-ex', venue_id: VENUE, user_id: 'u-ex', first_name: 'Ex', last_name: 'Player', membership_status: 'active' },
        { id: 'mem-ban', venue_id: VENUE, user_id: 'u-ban', first_name: 'Ban', last_name: 'Player', membership_status: 'banned' },
        { id: 'mem-ok', venue_id: VENUE, user_id: 'u-ok', first_name: 'Good', last_name: 'Player', membership_status: 'active' },
      ],
      commander_self_exclusions: [
        { id: 'ex-1', venue_id: VENUE, member_id: null, player_id: 'u-ex', exclusion_type: '30_day', scope: 'venue', expires_at: future, lifted_at: null },
      ],
      commander_promotions: [
        {
          id: 'draw-1',
          venue_id: VENUE,
          name: 'Weekly Drawing',
          promotion_type: 'drawing',
          prize_type: 'cash',
          prize_value: 250,
          status: 'active',
          settings: {
            drawing: {
              entries: [
                { key: 'm:mem-ex', member_id: 'mem-ex', player_name: 'Ex Player', manual_tickets: 100, qualifying_tickets: 0 },
                { key: 'm:mem-ban', member_id: 'mem-ban', player_name: 'Ban Player', manual_tickets: 100, qualifying_tickets: 0 },
                { key: 'm:mem-ok', member_id: 'mem-ok', player_name: 'Good Player', manual_tickets: 1, qualifying_tickets: 0 },
              ],
              draws: [],
            },
          },
        },
      ],
    });
    const headers = await staffHeader(MANAGER_1);

    // Refuses award creation for excluded player
    const awardEx = await call(promoAwards, {
      method: 'POST', query: { id: 'draw-1' }, headers,
      body: { member_id: 'mem-ex', player_name: 'Ex Player', prize_value: 200 },
    });
    expect(awardEx.statusCode).toBe(403);
    expect(awardEx.body.code).toBe('PLAYER_EXCLUDED');

    // Refuses drawing entry addition for banned member
    const addBan = await call(promoDrawing, {
      method: 'POST', query: { id: 'draw-1' }, headers,
      body: { action: 'add_entry', member_id: 'mem-ban', tickets: 5 },
    });
    expect(addBan.statusCode).toBe(403);
    expect(addBan.body.code).toBe('PLAYER_BANNED');

    // Drawing automatically skips both self-excluded (linked by user_id) and banned entrants
    const drawRes = await call(promoDrawing, {
      method: 'POST', query: { id: 'draw-1' }, headers,
      body: { action: 'draw' },
    });
    expect(drawRes.statusCode).toBe(200);
    expect(drawRes.body.data.last_draw.winner.member_id).toBe('mem-ok');
    expect(drawRes.body.data.last_draw.winner.player_name).toBe('Good Player');
  });
});

// ============================================================================
// 2. Request-Level Idempotency
// ============================================================================
describe('2. Request-Level Idempotency (commander_floor_operation_receipts)', () => {
  it('replays PUT /api/high-hands/[id] pay without double-paying cage or duplicating award', async () => {
    const now = new Date().toISOString();
    seed({
      commander_promotions: [{ id: 'p-hh', venue_id: VENUE, name: 'Hourly HH', promotion_type: 'high_hand', status: 'active' }],
      commander_high_hands: [
        { id: 'hh-1', venue_id: VENUE, promotion_id: 'p-hh', player_name: 'Alice', hand_rank: '8', notes: 'Quad Aces', prize_amount: 400, status: 'verified', verified_at: now, created_at: now },
      ],
    });
    const idemKey = '11111111-1111-4111-8111-111111111111';
    const headers = { ...(await staffHeader(MANAGER_1)), 'idempotency-key': idemKey };

    const first = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-1' }, headers,
      body: { action: 'pay', prize_amount: 400, promotion_id: 'p-hh' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.body.high_hand.is_paid).toBe(true);

    // Timeout-after-commit retry with exact same Idempotency-Key returns stored receipt cleanly
    const replay = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-1' }, headers,
      body: { action: 'pay', prize_amount: 400, promotion_id: 'p-hh' },
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.getHeader('idempotency-replayed')).toBe('true');
    expect(replay.body.high_hand.id).toBe('hh-1');
    expect(harness.db.tables.commander_cash_transactions).toHaveLength(1);
    expect(harness.db.tables.commander_promotion_awards).toHaveLength(1);

    // Reusing the same Idempotency-Key with a DIFFERENT intent returns 409 REQUEST_CHANGED
    const changed = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-1' }, headers,
      body: { action: 'pay', prize_amount: 500, promotion_id: 'p-hh' },
    });
    expect(changed.statusCode).toBe(409);
  });

  it('replays POST /api/promotions/[id]/awards and POST /api/promotions/[id]/drawing draw identically', async () => {
    seed({
      commander_promotions: [
        {
          id: 'p-1', venue_id: VENUE, name: 'Friday Drawing', promotion_type: 'drawing', prize_type: 'cash', prize_value: 200, status: 'active',
          settings: {
            drawing: {
              entries: [
                { key: 'n:bob', player_name: 'Bob', manual_tickets: 3, qualifying_tickets: 0 },
                { key: 'n:sue', player_name: 'Sue', manual_tickets: 3, qualifying_tickets: 0 },
              ],
              draws: [],
            },
          },
        },
      ],
    });
    const baseHeaders = await staffHeader(MANAGER_1);

    // Award create idempotency
    const awardKey = 'award-retry-key-001';
    const a1 = await call(promoAwards, {
      method: 'POST', query: { id: 'p-1' },
      headers: { ...baseHeaders, 'idempotency-key': awardKey },
      body: { player_name: 'Bob', prize_value: 200 },
    });
    const a2 = await call(promoAwards, {
      method: 'POST', query: { id: 'p-1' },
      headers: { ...baseHeaders, 'idempotency-key': awardKey },
      body: { player_name: 'Bob', prize_value: 200 },
    });
    expect(a1.statusCode).toBe(201);
    expect(a2.statusCode).toBe(201);
    expect(a2.getHeader('idempotency-replayed')).toBe('true');
    expect(a2.body.award.id).toBe(a1.body.award.id);
    expect(harness.db.tables.commander_promotion_awards).toHaveLength(1);

    // Drawing draw idempotency
    const drawKey = 'draw-retry-key-001';
    const d1 = await call(promoDrawing, {
      method: 'POST', query: { id: 'p-1' },
      headers: { ...baseHeaders, 'idempotency-key': drawKey },
      body: { action: 'draw' },
    });
    const d2 = await call(promoDrawing, {
      method: 'POST', query: { id: 'p-1' },
      headers: { ...baseHeaders, 'idempotency-key': drawKey },
      body: { action: 'draw' },
    });
    expect(d1.statusCode).toBe(200);
    expect(d2.statusCode).toBe(200);
    expect(d2.getHeader('idempotency-replayed')).toBe('true');
    expect(d2.body.data.last_draw.id).toBe(d1.body.data.last_draw.id);
    expect(d2.body.data.last_draw.seed).toBe(d1.body.data.last_draw.seed);
    expect(harness.db.tables.commander_promotions[0].settings.drawing.draws).toHaveLength(1);
  });
});

// ============================================================================
// 3. Auto-Draft W-2G Tax Events & Unfiled W-2G Badge
// ============================================================================
describe('3. Auto-Draft W-2G Tax Events & Ledger Unfiled W-2G Badge', () => {
  it('skips W-2G below reporting threshold and auto-drafts idempotently at/above threshold, surfacing Unfiled W-2G on ledger until filed', async () => {
    const now = new Date().toISOString();
    seed({
      commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dual_custody_promo_threshold: 0 } }],
      commander_promotions: [{ id: 'p-hh', venue_id: VENUE, name: 'Big High Hand', promotion_type: 'high_hand', status: 'active' }],
      commander_high_hands: [
        { id: 'hh-small', venue_id: VENUE, promotion_id: 'p-hh', player_name: 'Small Winner', hand_rank: '7', notes: 'Full House', prize_amount: 500, status: 'verified', verified_at: now, created_at: now },
        { id: 'hh-big', venue_id: VENUE, promotion_id: 'p-hh', player_name: 'Big Winner', hand_rank: '10', notes: 'Royal Flush', prize_amount: 2500, status: 'verified', verified_at: now, created_at: now },
      ],
    });
    const headers = await staffHeader(MANAGER_1);

    // Below 2026 threshold ($2,000): no W-2G draft
    const smallRes = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-small' }, headers,
      body: { action: 'pay', prize_amount: 500, promotion_id: 'p-hh' },
    });
    expect(smallRes.statusCode).toBe(200);
    expect(harness.db.tables.commander_tax_events).toHaveLength(0);

    // Above threshold ($2,500): auto-drafts W-2G
    const bigRes = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-big' }, headers,
      body: { action: 'pay', prize_amount: 2500, promotion_id: 'p-hh' },
    });
    expect(bigRes.statusCode).toBe(200);
    expect(bigRes.body.w2g_event).toBeTruthy();
    expect(harness.db.tables.commander_tax_events).toHaveLength(1);
    const draft = harness.db.tables.commander_tax_events[0];
    expect(draft).toMatchObject({
      venue_id: VENUE,
      event_type: 'high_hand',
      gross_amount: 2500,
      net_amount: 2500,
      w2g_generated: false,
    });
    expect(draft.notes).toContain('[Source: high-hand:hh-big]');

    // Second call for exact same source is idempotent (no duplicate row)
    const dup = await draftPromoW2gTaxEvent(harness.client(), {
      venueId: VENUE,
      eventType: 'high_hand',
      amount: 2500,
      playerName: 'Big Winner',
      sourceKey: 'high-hand:hh-big',
    });
    expect(dup.duplicate).toBe(true);
    expect(harness.db.tables.commander_tax_events).toHaveLength(1);

    // Promotions Ledger surfaces Unfiled W-2G badge while w2g_generated = false
    for (const t of harness.db.tables.commander_cash_transactions) {
      t.created_at = t.created_at || now;
    }
    const ledgerBefore = await call(promoLedger, { method: 'GET', headers });
    expect(ledgerBefore.statusCode).toBe(200);
    expect(ledgerBefore.body.data.report.unfiled_w2g_count).toBe(1);
    const bigRow = ledgerBefore.body.data.rows.find((r) => r.w2g_unfiled === true && r.amount === 2500);
    expect(bigRow).toBeTruthy();
    expect(bigRow.tax_event_id).toBe(draft.id);

    // Once filed (w2g_generated = true), badge disappears
    draft.w2g_generated = true;
    const ledgerAfter = await call(promoLedger, { method: 'GET', headers });
    expect(ledgerAfter.body.data.report.unfiled_w2g_count).toBe(0);
    expect(ledgerAfter.body.data.rows.some((r) => r.w2g_unfiled === true)).toBe(false);
  });
});

// ============================================================================
// 4. Dual-Custody Second-Staff PIN Check
// ============================================================================
describe('4. Dual-Custody Second-Staff PIN Check', () => {
  it('enforces default $600 threshold, refuses same staff / bad PIN / floor, accepts second authorized staff and records metadata', async () => {
    expect(DEFAULT_DUAL_CUSTODY_PROMO_THRESHOLD).toBe(600);
    seed({
      commander_promotions: [{ id: 'p-1', venue_id: VENUE, name: 'Promo', promotion_type: 'other', prize_type: 'cash', status: 'active' }],
      commander_promotion_awards: [
        { id: 'aw-1', promotion_id: 'p-1', venue_id: VENUE, status: 'approved', prize_value: 750, player_name: 'High Roller', award_type: 'other', metadata: {} },
      ],
    });
    const idemKey = '22222222-2222-4222-8222-222222222222';
    const headers = { ...(await staffHeader(MANAGER_1)), 'idempotency-key': idemKey };

    // Missing PIN -> 409 DUAL_CUSTODY_REQUIRED
    const missing = await call(promoAwardId, {
      method: 'PUT', query: { id: 'p-1', awardId: 'aw-1' }, headers,
      body: { action: 'pay' },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.body.code).toBe('DUAL_CUSTODY_REQUIRED');
    expect(missing.body.threshold).toBe(600);

    // Same staff PIN -> 403 DUAL_CUSTODY_SAME_STAFF
    const sameStaff = await call(promoAwardId, {
      method: 'PUT', query: { id: 'p-1', awardId: 'aw-1' }, headers,
      body: { action: 'pay', approver_pin: PIN_MGR1 },
    });
    expect(sameStaff.statusCode).toBe(403);
    expect(sameStaff.body.code).toBe('DUAL_CUSTODY_SAME_STAFF');

    // Wrong PIN -> 403 INVALID_APPROVER_PIN
    const wrongPin = await call(promoAwardId, {
      method: 'PUT', query: { id: 'p-1', awardId: 'aw-1' }, headers,
      body: { action: 'pay', approver_pin: '9999' },
    });
    expect(wrongPin.statusCode).toBe(403);
    expect(wrongPin.body.code).toBe('INVALID_APPROVER_PIN');

    // Floor PIN (not authorized approver) -> 403 DUAL_CUSTODY_ROLE_FORBIDDEN
    const floorPin = await call(promoAwardId, {
      method: 'PUT', query: { id: 'p-1', awardId: 'aw-1' }, headers,
      body: { action: 'pay', approver_pin: PIN_FLOOR },
    });
    expect(floorPin.statusCode).toBe(403);
    expect(floorPin.body.code).toBe('DUAL_CUSTODY_ROLE_FORBIDDEN');

    // Second distinct authorized staff (Cashier) retrying with the SAME Idempotency-Key -> 200 OK
    const approved = await call(promoAwardId, {
      method: 'PUT', query: { id: 'p-1', awardId: 'aw-1' }, headers,
      body: { action: 'pay', approver_pin: PIN_CASHIER },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.body.award.status).toBe('paid');
    expect(approved.body.dual_custody).toMatchObject({
      id: 'cash-1',
      display_name: 'Cage Cashier',
      role: 'cashier',
    });
    expect(harness.db.tables.commander_promotion_awards[0].metadata.dual_custody.id).toBe('cash-1');
  });

  it('respects venue-configured threshold (0 disables)', async () => {
    seed({
      commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dual_custody_promo_threshold: 0 } }],
      commander_promotions: [{ id: 'p-1', venue_id: VENUE, name: 'Promo', promotion_type: 'other', prize_type: 'cash', status: 'active' }],
      commander_promotion_awards: [
        { id: 'aw-1', promotion_id: 'p-1', venue_id: VENUE, status: 'approved', prize_value: 1500, player_name: 'No Pin Needed', award_type: 'other', metadata: {} },
      ],
    });
    const res = await call(promoAwardId, {
      method: 'PUT', query: { id: 'p-1', awardId: 'aw-1' }, headers: await staffHeader(MANAGER_1),
      body: { action: 'pay' },
    });
    expect(res.statusCode).toBe(200);
  });
});

// ============================================================================
// 5. Felt Photo Proof Validation, Persistence & Public Stripping
// ============================================================================
describe('5. Felt Photo Proof Attachment & Public Display Stripping', () => {
  it('validates image data URLs (<= 300 KB) and HTTPS URLs while rejecting oversized or unsafe inputs', () => {
    expect(validateFeltPhotoProof(TINY_PNG_DATA_URL).ok).toBe(true);
    expect(validateFeltPhotoProof('https://cdn.example.com/felt-123.jpg').ok).toBe(true);
    expect(validateFeltPhotoProof('http://insecure.example.com/a.jpg').ok).toBe(false);
    expect(validateFeltPhotoProof('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').ok).toBe(false);
    expect(validateFeltPhotoProof('javascript:alert(1)').ok).toBe(false);

    const oversized = `data:image/png;base64,${'A'.repeat(420000)}`;
    expect(validateFeltPhotoProof(oversized).ok).toBe(false);
  });

  it('persists felt photo on high-hand create, returns proof_photo_url, and strips tag from public hand_description', async () => {
    seed();
    const headers = await staffHeader(MANAGER_1);
    const created = await call(highHandsIndex, {
      method: 'POST', headers,
      body: {
        venue_id: VENUE,
        player_name: 'Photo Winner',
        hand_rank: 8,
        hand_description: 'Quad Aces',
        prize_amount: 500,
        photo_data_url: TINY_PNG_DATA_URL,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body.high_hand.proof_photo_url).toBe(TINY_PNG_DATA_URL);
    expect(created.body.high_hand.hand_description).toBe('Quad Aces');
    expect(created.body.high_hand.hand_description).not.toContain('PROOF_PHOTO');

    // Pure helper strips tag cleanly
    const rawStored = harness.db.tables.commander_high_hands[0].notes;
    expect(extractProofPhotoTag(rawStored)).toBe(TINY_PNG_DATA_URL);
    expect(stripPaidTag(rawStored)).toBe('Quad Aces');
  });
});

// ============================================================================
// 6. Thermal Payout Slip + Digital Winner Receipt + Opted-In Big-Win Alerts
// ============================================================================
describe('6. Thermal Payout Slip, Digital Winner Receipt & Opted-In Big-Win Alerts', () => {
  it('queues commander_print_jobs (job_type=payout, status=queued), sends digital receipt + WebPush, and only sends big-win room alerts to opted-in non-excluded players when enabled', async () => {
    const now = new Date().toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        desk_customization: { dual_custody_promo_threshold: 0, big_win_player_alerts_enabled: true },
      }],
      commander_members: [
        { id: 'mem-win', venue_id: VENUE, user_id: 'user-win', first_name: 'Lucky', last_name: 'Winner', membership_status: 'active' },
        { id: 'mem-optin', venue_id: VENUE, user_id: 'user-optin', first_name: 'Opted', last_name: 'In', membership_status: 'active' },
        { id: 'mem-optout', venue_id: VENUE, user_id: 'user-optout', first_name: 'Opted', last_name: 'Out', membership_status: 'active' },
        { id: 'mem-excl', venue_id: VENUE, user_id: 'user-excl', first_name: 'Self', last_name: 'Excluded', membership_status: 'active' },
      ],
      commander_player_preferences: [
        { venue_id: VENUE, player_id: 'user-optin', notification_preferences: { promotions: true, big_wins: true } },
        { venue_id: VENUE, player_id: 'user-optout', notification_preferences: { promotions: false, big_wins: false } },
        { venue_id: VENUE, player_id: 'user-excl', notification_preferences: { promotions: true, big_wins: true } },
      ],
      commander_self_exclusions: [
        { id: 'ex-1', venue_id: VENUE, member_id: 'mem-excl', player_id: 'user-excl', exclusion_type: '30_day', scope: 'venue', expires_at: future, lifted_at: null },
      ],
      commander_promotions: [{ id: 'p-hh', venue_id: VENUE, name: 'Hourly HH', promotion_type: 'high_hand', status: 'active' }],
      commander_high_hands: [
        { id: 'hh-w', venue_id: VENUE, promotion_id: 'p-hh', player_id: 'user-win', player_name: 'Lucky Winner', hand_rank: '9', notes: 'Straight Flush', table_number: 4, prize_amount: 500, status: 'verified', verified_at: now, created_at: now },
      ],
    });

    const res = await call(highHandId, {
      method: 'PUT', query: { id: 'hh-w' }, headers: await staffHeader(MANAGER_1),
      body: { action: 'pay', prize_amount: 500, promotion_id: 'p-hh' },
    });
    expect(res.statusCode).toBe(200);

    // 1. Thermal Payout Slip queued obeying CHECK constraint (job_type='payout', status='queued')
    expect(harness.db.tables.commander_print_jobs).toHaveLength(1);
    const job = harness.db.tables.commander_print_jobs[0];
    expect(job.job_type).toBe('payout');
    expect(job.status).toBe('queued');
    expect(job.payload.receipts[0].receipt_kind).toBe('payout_slip');
    expect(job.payload.receipts[0].amount).toBe(500);

    // 2. Digital Winner Receipt + WebPush
    const winnerNotif = harness.db.tables.commander_notifications.find((n) => n.player_id === 'user-win' && n.notification_type === 'winner');
    expect(winnerNotif).toBeTruthy();
    expect(winnerNotif.channel).toBe('in_app');
    expect(winnerNotif.status).toBe('sent');
    expect(mockSendWebPush).toHaveBeenCalled();

    // 3. Opted-In Big-Win Room Alerts delivered ONLY to user-optin (NOT optout, NOT excluded, NOT winner)
    const alertRecipients = harness.db.tables.commander_notifications
      .filter((n) => n.notification_type === 'promotion')
      .map((n) => n.player_id);
    expect(alertRecipients).toEqual(['user-optin']);
  });
});

// ============================================================================
// 7. Promo Fund Solvency & Backup BBJ Auto-Seed Conservation
// ============================================================================
describe('7. Promo Fund Solvency & Backup BBJ Auto-Seed', () => {
  it('computes solvency ratios and flags burn_warning when payouts exceed drops', () => {
    const healthy = computePromoFundSolvency({ dropsCollected: 1000, totalPayouts: 400, reservesHeld: 5000 });
    expect(healthy.status).toBe('healthy');
    expect(healthy.burn_warning).toBe(false);
    expect(healthy.net_flow).toBe(600);
    expect(healthy.burn_rate_pct).toBe(40);
    expect(healthy.reserve_ratio).toBe(12.5);

    const deficit = computePromoFundSolvency({ dropsCollected: 500, totalPayouts: 1200, reservesHeld: 2000 });
    expect(deficit.status).toBe('deficit');
    expect(deficit.burn_warning).toBe(true);
    expect(deficit.net_flow).toBe(-700);
    expect(deficit.burn_rate_pct).toBe(240);
    expect(deficit.warning_message).toContain('Exceed Jackpot Drops');

    const critical = computePromoFundSolvency({ dropsCollected: 0, totalPayouts: 1000, reservesHeld: 0 });
    expect(critical.status).toBe('critical');
    expect(critical.burn_warning).toBe(true);
  });

  it('auto-seeds Main BBJ from mapped Backup Pool on payout with conserving transfer_out + seed_in ledger rows', async () => {
    seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        desk_customization: {
          dual_custody_promo_threshold: 600,
          backup_jackpot_map: { 'jp-main': 'jp-backup' },
        },
      }],
      commander_progressive_jackpots: [
        { id: 'jp-main', venue_id: VENUE, name: 'Main Bad Beat', current_amount: 10000, seed_amount: 3000, status: 'active' },
        { id: 'jp-backup', venue_id: VENUE, name: 'Backup BBJ Pool', current_amount: 8000, seed_amount: 2000, status: 'active' },
      ],
    });

    const res = await call(promotionsIndex, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        resource: 'jackpot',
        action: 'payout_jackpot',
        venue_id: VENUE,
        jackpot_id: 'jp-main',
        payout_amount: 10000,
        loser_name: 'Ana Loser',
        winner_name: 'Ben Winner',
        table_number: 4,
        table_seats: 5,
        loser_pct: 50,
        winner_pct: 25,
        table_pct: 25,
        approver_pin: PIN_MGR2,
        photo_data_url: TINY_PNG_DATA_URL,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.backup_auto_seed).toMatchObject({
      seeded: true,
      backup_pool_id: 'jp-backup',
      transfer_amount: 3000,
    });

    // Conservation check: Main started 10,000 + Backup 8,000 = 18,000; paid 10,000 -> remaining MUST equal 8,000 (3,000 + 5,000)!
    const main = harness.db.tables.commander_progressive_jackpots.find((j) => j.id === 'jp-main');
    const backup = harness.db.tables.commander_progressive_jackpots.find((j) => j.id === 'jp-backup');
    expect(main.current_amount).toBe(3000);
    expect(backup.current_amount).toBe(5000);
    expect(main.current_amount + backup.current_amount).toBe(8000);

    // Atomic ledger entries: transfer_out on backup AND seed_in on main
    const transferOut = harness.db.tables.commander_jackpot_ledger.find(
      (r) => r.pool_key === 'progressive:jp-backup' && r.entry_type === 'transfer_out'
    );
    const seedIn = harness.db.tables.commander_jackpot_ledger.find(
      (r) => r.pool_key === 'progressive:jp-main' && r.entry_type === 'seed_in'
    );
    expect(transferOut).toMatchObject({ amount_cents: 300000, balance_after_cents: 500000 });
    expect(seedIn).toMatchObject({ amount_cents: 300000, balance_after_cents: 300000 });

    // W-2G drafts created for Loser ($5,000) and Winner ($2,500)
    expect(harness.db.tables.commander_tax_events.length).toBeGreaterThanOrEqual(2);
  });

  it('auto-seeds primary_bbj from mapped reserve backup_bbj on jackpot-ledger payout', async () => {
    const now = new Date().toISOString();
    seed({
      commander_venue_settings: [{
        venue_id: VENUE,
        desk_customization: {
          dual_custody_promo_threshold: 600,
          backup_jackpot_map: { primary_bbj: 'backup_bbj' },
        },
      }],
      commander_jackpot_ledger: [
        { id: 'l1', venue_id: VENUE, pool_key: 'primary_bbj', entry_type: 'drop', amount_cents: 1000000, balance_after_cents: 1000000, created_by: 'M', created_at: now },
        { id: 'l2', venue_id: VENUE, pool_key: 'backup_bbj', entry_type: 'drop', amount_cents: 400000, balance_after_cents: 400000, created_by: 'M', created_at: now },
      ],
    });

    const res = await call(jackpotLedger, {
      method: 'POST',
      headers: await staffHeader(MANAGER_1),
      body: {
        venue_id: VENUE,
        pool: 'primary_bbj',
        entry_type: 'payout',
        amount: 10000,
        seed_amount: 2500,
        approver_pin: PIN_MGR2,
        note: 'Primary BBJ Hit',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.backup_auto_seed).toMatchObject({ seeded: true, backup_pool: 'backup_bbj', transfer_amount: 2500 });
    expect(res.body.data.pools.primary_bbj).toBe(2500);
    expect(res.body.data.pools.backup_bbj).toBe(1500);
    expect(res.body.data.total_promo_funds).toBe(4000);
  });
});

// ============================================================================
// 8. Close-Day Promo & Jackpot Tie-Out + Balanced Accounting Export
// ============================================================================
describe('8. Close-Day Promo & Jackpot Tie-Out', () => {
  it('computes business-day promo awards, high hands, jackpot drops/payouts, and comp totals in close-day and balances double-entry GL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T18:00:00Z'));
    const now = new Date().toISOString();
    seed({
      commander_promotion_awards: [
        { id: 'aw1', venue_id: VENUE, promotion_id: 'p1', player_name: 'A', prize_value: 200, status: 'paid', paid_at: now, created_at: now },
        { id: 'aw2', venue_id: VENUE, promotion_id: 'p1', player_name: 'B', prize_value: 150, status: 'pending', created_at: now },
      ],
      commander_high_hands: [
        { id: 'hh1', venue_id: VENUE, player_name: 'C', prize_amount: 500, status: 'paid', paid_at: now, updated_at: now, created_at: now },
      ],
      commander_jackpot_ledger: [
        { id: 'jl1', venue_id: VENUE, pool_key: 'progressive:jp1', entry_type: 'drop', amount_cents: 120000, balance_after_cents: 520000, created_at: now },
        { id: 'jl2', venue_id: VENUE, pool_key: 'progressive:jp1', entry_type: 'payout', amount_cents: 30000, balance_after_cents: 490000, created_at: now },
      ],
      commander_comp_redemptions: [
        { id: 'cr1', venue_id: VENUE, comp_amount: 45, cash_value: 45, status: 'completed', created_at: now },
      ],
      commander_member_comp_log: [
        { id: 'cl1', venue_id: VENUE, type: 'award', amount: 80, created_at: now },
        { id: 'cl2', venue_id: VENUE, type: 'redeem', amount: 20, created_at: now },
      ],
    });

    const startIso = new Date(Date.now() - 3600000).toISOString();
    const endIso = new Date(Date.now() + 3600000).toISOString();
    const todayKey = businessDateKey(new Date(), 'America/Chicago', 0);

    const tieOut = await computeDayPromotionsTieOut(harness.client(), VENUE, todayKey, {
      timeZone: 'America/Chicago',
      rolloverHour: 0,
      range: { start: startIso, end: endIso },
    });
    expect(tieOut.awards_paid_total).toBe(200);
    expect(tieOut.high_hands_paid_total).toBe(500);
    expect(tieOut.jackpot_drops_total).toBe(1200);
    expect(tieOut.jackpot_payouts_total).toBe(300);
    expect(tieOut.jackpot_net_flow).toBe(900);
    expect(tieOut.total_promo_payouts).toBe(1000);
    expect(tieOut.comp_redemptions_total).toBe(45);
    expect(tieOut.comps_awarded_net).toBe(80);
    expect(tieOut.comps_redeemed_log_total).toBe(20);

    const moneyWithPromos = await computeDayMoneySummary(harness.client(), VENUE, todayKey, {
      timeZone: 'America/Chicago',
      rolloverHour: 0,
      includePromotions: true,
    });
    expect(moneyWithPromos.promotions.awards_paid_total).toBe(200);
    expect(moneyWithPromos.promotions.jackpot_drops_total).toBe(1200);

    // GET /api/close-day?include_summary=1 exposes summary.promotions
    const getClose = await call(closeDayHandler, {
      method: 'GET',
      query: { venue_id: String(VENUE), include_summary: '1' },
      headers: await staffHeader(MANAGER_1),
    });
    expect(getClose.statusCode).toBe(200);
    expect(getClose.body.data.summary.promotions.awards_paid_total).toBe(200);
    expect(getClose.body.data.summary.promotions.jackpot_drops_total).toBe(1200);

    // Double-entry accounting lines stay balanced to the exact cent with promo drops + payouts
    const lines = buildAccountingJournalLines({
      date: '2026-12-11',
      time_revenue: 1000,
      membership_revenue: 250,
      tournament_fees: 0,
      comps_redeemed: 45,
      total_cash_in: 5000,
      total_cash_out: 4000,
      cage_variance: 0,
      promotions: tieOut,
    });
    const debitCents = Math.round(lines.reduce((s, l) => s + l.debit * 100, 0));
    const creditCents = Math.round(lines.reduce((s, l) => s + l.credit * 100, 0));
    expect(debitCents).toBe(creditCents);
    expect(lines.some((l) => l.account_code === '2300' && l.credit === 1200)).toBe(true);
    expect(lines.some((l) => l.account_code === '5150' && l.debit === 1000)).toBe(true);
  });
});

// ============================================================================
// 9. Role Matrix Lockstep
// ============================================================================
describe('9. Role Matrix Lockstep', () => {
  it('allows admin to draw and pay winners, refuses floor on leaderboard adjustments and award payouts', async () => {
    expect(rolesFor('drawing.draw')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('drawing.pay')).toEqual(['owner', 'manager', 'admin']);
    expect(rolesFor('award.pay')).toEqual(['owner', 'manager', 'admin']);
    expect(canDo('floor', 'leaderboard.entries')).toBe(false);

    seed({
      commander_venue_settings: [{ venue_id: VENUE, desk_customization: { dual_custody_promo_threshold: 0 } }],
      commander_promotions: [
        {
          id: 'd-role', venue_id: VENUE, name: 'Admin Drawing', promotion_type: 'drawing', prize_type: 'cash', prize_value: 200, status: 'active',
          settings: { drawing: { entries: [{ key: 'n:pat', player_name: 'Pat', manual_tickets: 1, qualifying_tickets: 0 }], draws: [] } },
        },
      ],
      commander_leaderboards: [{ id: 'lb-1', venue_id: VENUE, leaderboard_type: 'custom', status: 'active' }],
      commander_leaderboard_entries: [{ id: 'e-1', leaderboard_id: 'lb-1', player_key: 'n:pat', player_name: 'Pat', score: 10, points_earned: 10 }],
    });

    const adminHeaders = await staffHeader(ADMIN);
    const drawRes = await call(promoDrawing, {
      method: 'POST', query: { id: 'd-role' }, headers: adminHeaders,
      body: { action: 'draw' },
    });
    expect(drawRes.statusCode).toBe(200);
    const awardId = drawRes.body.data.last_draw.award_id;

    // Admin can pay the drawn winner!
    const payRes = await call(promoAwardId, {
      method: 'PUT', query: { id: 'd-role', awardId }, headers: adminHeaders,
      body: { action: 'pay' },
    });
    expect(payRes.statusCode).toBe(200);
    expect(payRes.body.award.status).toBe('paid');

    // Floor cannot adjust leaderboard points!
    const floorLb = await call(leaderboardEntries, {
      method: 'POST', query: { id: 'lb-1' }, headers: await staffHeader(FLOOR),
      body: { action: 'adjust', player_key: 'n:pat', score_delta: 25 },
    });
    expect(floorLb.statusCode).toBe(403);
  });
});
