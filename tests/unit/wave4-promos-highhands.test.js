import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { computeIntervalCountdown } from '../../src/lib/commander/highHandCountdown';
import { promoPayoutAtomic } from './helpers/cmdRpcHarness';

// ── Shared mock infrastructure for API handler tests ─────────────────────────
const state = {
  staff: { id: 'staff-1', venue_id: 42, role: 'manager', display_name: 'Floor Manager' },
  tables: {},
  inserts: [],
  updates: [],
  upserts: [],
  deletes: [],
  failPaidAtColumn: false,
};

function makeChain(table) {
  let rows = [...(state.tables[table] || [])];
  let op = 'select';
  let payload = null;
  const filters = [];

  const applyFilters = (list) => list.filter(row => filters.every(fn => fn(row)));

  const execute = () => {
    if (op === 'insert') {
      const toInsert = Array.isArray(payload) ? payload : [payload];
      const created = toInsert.map((item, i) => ({
        id: item.id || `${table}-${state.inserts.length + i + 1}`,
        created_at: item.created_at || new Date().toISOString(),
        ...item,
      }));
      state.inserts.push({ table, payload });
      state.tables[table] = [...(state.tables[table] || []), ...created];
      return { data: Array.isArray(payload) ? created : created[0], error: null, count: created.length };
    }
    if (op === 'upsert') {
      state.upserts.push({ table, payload });
      const items = Array.isArray(payload) ? payload : [payload];
      const created = items.map((item, i) => ({ id: item.id || `${table}-up-${i + 1}`, ...item }));
      return { data: Array.isArray(payload) ? created : created[0], error: null };
    }
    if (op === 'update') {
      if (state.failPaidAtColumn && table === 'commander_high_hands' && payload && 'paid_at' in payload) {
        return { data: null, error: { code: 'PGRST204', message: "Could not find the 'paid_at' column" } };
      }
      state.updates.push({ table, payload, filtersCount: filters.length });
      const matched = applyFilters(rows);
      const updated = matched.map(r => ({ ...r, ...payload }));
      state.tables[table] = (state.tables[table] || []).map(r => {
        const hit = updated.find(u => u.id === r.id);
        return hit || r;
      });
      return { data: updated, error: null };
    }
    if (op === 'delete') {
      state.deletes.push({ table, filtersCount: filters.length });
      const matchedIds = new Set(applyFilters(rows).map(r => r.id));
      state.tables[table] = (state.tables[table] || []).filter(r => !matchedIds.has(r.id));
      return { data: null, error: null };
    }
    const filtered = applyFilters(rows);
    return { data: filtered, error: null, count: filtered.length };
  };

  const chain = {
    select() { return chain; },
    insert(p) { op = 'insert'; payload = p; return chain; },
    upsert(p) { op = 'upsert'; payload = p; return chain; },
    update(p) { op = 'update'; payload = p; return chain; },
    delete() { op = 'delete'; return chain; },
    eq(col, val) { filters.push(r => String(r?.[col]) === String(val)); return chain; },
    neq(col, val) { filters.push(r => String(r?.[col]) !== String(val)); return chain; },
    is(col, val) {
      filters.push(r => (val === null ? (r?.[col] === null || r?.[col] === undefined) : r?.[col] === val));
      return chain;
    },
    ilike(col, val) {
      const target = String(val || '').toLowerCase();
      filters.push(r => String(r?.[col] || '').toLowerCase() === target);
      return chain;
    },
    in(col, vals) { filters.push(r => (vals || []).map(String).includes(String(r?.[col]))); return chain; },
    not(col, operator, val) {
      if (operator === 'is' && val === null) {
        filters.push(r => r?.[col] !== null && r?.[col] !== undefined);
      }
      return chain;
    },
    gte(col, val) { filters.push(r => !r?.[col] || String(r[col]) >= String(val)); return chain; },
    lt(col, val) { filters.push(r => !r?.[col] || String(r[col]) < String(val)); return chain; },
    or() { return chain; },
    order() { return chain; },
    range() { return chain; },
    limit() { return chain; },
    single() {
      const res = execute();
      if (res.error) return Promise.resolve({ data: null, error: res.error });
      const row = Array.isArray(res.data) ? (res.data[0] || null) : res.data;
      return Promise.resolve({ data: row, error: row ? null : { code: 'PGRST116', message: 'No rows' } });
    },
    maybeSingle() {
      const res = execute();
      if (res.error) return Promise.resolve({ data: null, error: res.error });
      const row = Array.isArray(res.data) ? (res.data[0] || null) : res.data;
      return Promise.resolve({ data: row, error: null });
    },
    then(resolve, reject) {
      return Promise.resolve(execute()).then(resolve, reject);
    },
  };
  return chain;
}

const mockSupabase = {
  from: (table) => makeChain(table),
  rpc: vi.fn(async (fn, args) => {
    if (fn === 'fn_commander_promo_payout_atomic') {
      return promoPayoutAtomic({ tables: state.tables, writes: [] }, args);
    }
    return { data: null, error: null };
  }),
  channel: () => ({ send: vi.fn().mockResolvedValue({}), on: vi.fn().mockReturnThis(), subscribe: vi.fn() }),
  removeChannel: vi.fn(),
  auth: {
    getUser: vi.fn().mockRejectedValue(new Error('auth.getUser MUST NOT be called on PIN staff routes')),
  },
};

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => mockSupabase,
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (req, res) => {
    if (!state.staff) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return null;
    }
    return state.staff;
  }),
  guardWriteStaff: vi.fn(async (req, res) => (req.method === 'GET' ? true : state.staff)),
  verifyPin: vi.fn(async () => null),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {} },
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn(),
}));

vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: vi.fn(async () => 'America/Chicago'),
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: "America/Chicago", rolloverHour: 0 }),
  clearVenueRolloverCache: () => {},
  clearVenueTimeZoneCache: () => {},
}));

function mockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { res.statusCode = code; return res; },
    json(data) { res.body = data; res.headersSent = true; return res; },
  };
  return res;
}

// ── Imports under test ───────────────────────────────────────────────────────
import highHandsHandler, { normalizeHandRank, comparableHandScore } from '../../pages/api/high-hands/index';
import highHandIdHandler from '../../pages/api/high-hands/[id]';
import promotionsHandler from '../../pages/api/promotions/index';
import promotionIdHandler from '../../pages/api/promotions/[id]';
import awardsHandler from '../../pages/api/promotions/[id]/awards';
import awardIdHandler from '../../pages/api/promotions/[id]/awards/[awardId]';
import leaderboardsHandler from '../../pages/api/leaderboards/index';
import leaderboardIdHandler from '../../pages/api/leaderboards/[id]';
import entriesHandler from '../../pages/api/leaderboards/[id]/entries';

const ROOT = process.cwd();
const readSource = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Load real pure helper functions from JSX .js page files (Vite does not
// transform JSX in .js imports, so evaluate only the pure helper preamble).
function loadHighHandsHelpers() {
  // Moved out of the page with the high-hands split; the page re-exports evaluatePokerHand.
  const src = readSource('src/components/commander/high-hands/highHandsShared.js');
  const start = src.indexOf('export const CARD_RANKS = [');
  const end = src.indexOf('export function getSuitColor(');
  const snippet = src.slice(start, end)
    .replace(/export function /g, 'function ')
    .replace(/export const /g, 'const ')
    .replace(/Icon:\s*\w+/g, 'Icon: null');
  const factory = new Function(`${snippet}\nreturn { evaluatePokerHand };`);
  return factory();
}

function loadPromotionsHelpers() {
  // Moved out of the page with the tab split (2026-12-11); the page re-exports them.
  const src = readSource('src/components/commander/promotions/tabs/promotionsShared.js');
  const start = src.indexOf('export const HAND_RANKS = [');
  const end = src.indexOf('export function extractError(');
  const snippet = src.slice(start, end).replace(/export function /g, 'function ').replace(/export const /g, 'const ');
  const factory = new Function(`${snippet}\nreturn { isPromoActive, formatHandRankLabel };`);
  return factory();
}

// The countdown moved to its own module on 2026-12-11 (comps and high-hands audit).
const { evaluatePokerHand } = loadHighHandsHelpers();
const { isPromoActive, formatHandRankLabel } = loadPromotionsHelpers();

beforeEach(() => {
  state.staff = { id: 'staff-1', venue_id: 42, role: 'manager', display_name: 'Floor Manager' };
  state.tables = {
    commander_venue_settings: [{ venue_id: 42, desk_customization: { dual_custody_promo_threshold: 0 } }],
  };
  state.inserts = [];
  state.updates = [];
  state.upserts = [];
  state.deletes = [];
  state.failPaidAtColumn = false;
  mockSupabase.auth.getUser.mockClear();
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. High Hands (HH-P0-1..HH-P0-7 + P1 Evaluator & Countdown)
// ═════════════════════════════════════════════════════════════════════════════
describe('Wave 4C — High Hands P0 Fixes & P1 Upgrades', () => {
  it('normalizes string hand ranks and breaks ties within the same hand category (HH-P0-7 / PR-P0-6)', () => {
    expect(normalizeHandRank('Four of a Kind')).toBe(8);
    expect(normalizeHandRank('Three of a Kind')).toBe(4);
    expect(normalizeHandRank('8')).toBe(8);
    expect(normalizeHandRank(7141300)).toBe(7141300);

    const acesFull = evaluatePokerHand(['As', 'Ah'], ['Ad', 'Kc', 'Ks', '7d', '2c'], true);
    const tensFull = evaluatePokerHand(['Ts', 'Th'], ['Td', '2c', '2s', '9d', '4c'], true);
    const quadSevens = evaluatePokerHand(['7s', '7h'], ['7d', '7c', 'Ks', '9d', '4c'], true);

    expect(acesFull.rankName).toBe('Full House');
    expect(tensFull.rankName).toBe('Full House');
    expect(quadSevens.rankName).toBe('Four of a Kind');
    expect(comparableHandScore(acesFull.exactScore)).toBeGreaterThan(comparableHandScore(tensFull.exactScore));
    expect(comparableHandScore(tensFull.exactScore)).toBeGreaterThan(comparableHandScore(7));
    expect(comparableHandScore(quadSevens.exactScore)).toBeGreaterThan(comparableHandScore(acesFull.exactScore));
    expect(comparableHandScore(8)).toBeGreaterThan(comparableHandScore(acesFull.exactScore));
  });

  it('enforces "both hole cards play" in the 7-card evaluator (HH-P1-2)', () => {
    // Board has quad Kings; player holds As 2c.
    // With both hole cards required, player uses As + 2c + 3 Kings = Three of a Kind (Trips).
    // Without both hole cards required, player uses As + 4 Kings = Four of a Kind.
    const bothRequired = evaluatePokerHand(['As', '2c'], ['Ks', 'Kh', 'Kd', 'Kc', '5s'], true);
    const anyFive = evaluatePokerHand(['As', '2c'], ['Ks', 'Kh', 'Kd', 'Kc', '5s'], false);

    expect(bothRequired.rankName).toBe('Three of a Kind');
    expect(anyFive.rankName).toBe('Four of a Kind');
  });

  it('parses HH:MM schedule strings into clean MM:SS countdown without NaN (PR-P0-6 / HH-P1-1)', () => {
    const now = new Date(2026, 11, 1, 14, 25, 15); // 14:25:15 local
    const cd = computeIntervalCountdown(
      { start_time: '12:00', end_time: '23:00', settings: { interval_minutes: 60 } },
      now
    );
    expect(cd.status).toBe('running');
    expect(cd.display).toBe('34:45');
    expect(cd.display).not.toContain('NaN');
  });

  it('GET /api/high-hands picks higher exact full house as current_high and enforces venue scope', async () => {
    const nowIso = new Date().toISOString();
    state.tables.commander_high_hands = [
      { id: 'hh-1', venue_id: 42, player_name: 'Alice', notes: 'Tens Full', hand_rank: '7100200', verified_at: nowIso, created_at: nowIso },
      { id: 'hh-2', venue_id: 42, player_name: 'Bob', notes: 'Aces Full', hand_rank: '7141300', verified_at: nowIso, created_at: nowIso },
    ];

    const res = mockRes();
    await highHandsHandler({ method: 'GET', query: { venue_id: '42' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('cache-control')).toBe('private, no-store');
    expect(res.body.current_high.id).toBe('hh-2');
    expect(res.body.current_high.hand_description).toBe('Aces Full');

    // Cross-venue blocked
    const res403 = mockRes();
    await highHandsHandler({ method: 'GET', query: { venue_id: '999' }, headers: {} }, res403);
    expect(res403.statusCode).toBe(403);
  });

  it('PUT /api/high-hands/[id] action="pay" falls back cleanly if paid_at column is absent (HH-P1-3)', async () => {
    state.failPaidAtColumn = true;
    state.tables.commander_high_hands = [
      { id: 'hh-10', venue_id: 42, promotion_id: 'promo-hh', player_name: 'Bob', notes: 'Quad Aces', hand_rank: '8141300', prize_amount: 500, verified_at: new Date().toISOString() },
    ];

    const res = mockRes();
    await highHandIdHandler({ method: 'PUT', query: { id: 'hh-10' }, body: { action: 'pay' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.high_hand.is_paid).toBe(true);
    expect(res.body.award).toBeTruthy();
    expect(
      (state.tables.commander_promotion_awards || []).some(
        (a) => a.promotion_id === 'promo-hh' && a.metadata?.high_hand_id === 'hh-10'
      )
    ).toBe(true);
  });

  it('high-hands.js preserves allowlisted DB strings and uses venue businessDateKey for Previous Hands (HH-P0-1)', () => {
    const src = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/highHandsShared.js',
    ].map(readSource).join('\n');
    expect(src).toContain("'Four of a Kind'");
    expect(src).toContain("'Three of a Kind'");
    expect(src).not.toContain('.startsWith(today)');
    expect(src).not.toContain("confirm('");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. Promotions (PR-P0-1..PR-P0-10 + P1 BBJ & Awards Workflow)
// ═════════════════════════════════════════════════════════════════════════════
describe('Wave 4C — Promotions P0 Fixes & P1 Upgrades', () => {
  it('eliminates the infinite fetch loop and raw /api/promo fetch calls in promotions.js (PR-P0-1 / PR-P0-3)', () => {
    const src = readSource('pages/commander/promotions.js');
    // fetchHighHands must NOT depend on promotions array
    const hhMatch = src.match(/const fetchHighHands = useCallback\([\s\S]*?\}, \[([^\]]*)\]\);/);
    expect(hhMatch).toBeTruthy();
    expect(hhMatch[1]).not.toContain('promotions');
    // Must derive highHandPromo with useMemo
    expect(src).toContain('const highHandPromo = useMemo');
    // Must NOT use raw fetch('/api/promo/...)
    expect(src).not.toMatch(/\bfetch\s*\(\s*['"`]\/api\/promo\//);
    // Must NOT use native confirm()
    expect(src).not.toMatch(/\bconfirm\s*\(/);
  });

  it('allows PIN staff & venue owners (NO Bearer JWT) across all 4 promotion mutation routes (PR-P0-2)', async () => {
    // 1. POST /api/promotions
    const createRes = mockRes();
    await promotionsHandler({
      method: 'POST',
      headers: {}, // PIN terminal: NO Authorization Bearer header!
      body: { venue_id: '42', name: 'Hourly High Hand', promotion_type: 'high_hand', status: 'active', prize_value: 300 },
    }, createRes);
    expect(createRes.statusCode).toBe(201);
    expect(createRes.body.promotion.is_active).toBe(true);
    expect(createRes.body.promotion.status).toBe('active');
    expect(mockSupabase.auth.getUser).not.toHaveBeenCalled();

    const promoId = createRes.body.promotion.id;

    // 2. PATCH /api/promotions/[id]
    const patchRes = mockRes();
    await promotionIdHandler({
      method: 'PATCH',
      query: { id: promoId },
      headers: {},
      body: { is_active: false },
    }, patchRes);
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.body.promotion.status).toBe('paused');
    expect(patchRes.body.promotion.is_active).toBe(false);

    // 3. POST /api/promotions/[id]/awards
    const awardRes = mockRes();
    await awardsHandler({
      method: 'POST',
      query: { id: promoId },
      headers: {},
      body: { player_name: 'Jane Doe', prize_value: 300, auto_approve: false },
    }, awardRes);
    expect(awardRes.statusCode).toBe(201);
    expect(awardRes.body.award.status).toBe('pending');

    const awardId = awardRes.body.award.id;

    // 4. PUT /api/promotions/[id]/awards/[awardId] (approve -> pay)
    const approveRes = mockRes();
    await awardIdHandler({
      method: 'PUT',
      query: { id: promoId, awardId },
      headers: {},
      body: { action: 'approve' },
    }, approveRes);
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.body.award.status).toBe('approved');

    const payRes = mockRes();
    await awardIdHandler({
      method: 'PUT',
      query: { id: promoId, awardId },
      headers: {},
      body: { action: 'pay' },
    }, payRes);
    expect(payRes.statusCode).toBe(200);
    expect(payRes.body.award.status).toBe('paid');

    // 5. DELETE /api/promotions/[id]
    const delRes = mockRes();
    await promotionIdHandler({
      method: 'DELETE',
      query: { id: promoId },
      headers: {},
    }, delRes);
    expect(delRes.statusCode).toBe(200);
    expect(mockSupabase.auth.getUser).not.toHaveBeenCalled();
  });

  it('supports Progressive Bad Beat Jackpot create, drop, and split payout reset (PR-P1-1)', async () => {
    const createRes = mockRes();
    await promotionsHandler({
      method: 'POST',
      headers: {},
      body: { resource: 'jackpot', action: 'create_jackpot', venue_id: 42, name: 'NLH Bad Beat', current_amount: 20000, seed_amount: 5000 },
    }, createRes);
    expect(createRes.statusCode).toBe(201);
    const jpId = createRes.body.jackpot.id;

    const dropRes = mockRes();
    await promotionsHandler({
      method: 'POST',
      headers: {},
      body: { resource: 'jackpot', action: 'add_drop', venue_id: 42, jackpot_id: jpId, drop_amount: 1000 },
    }, dropRes);
    expect(dropRes.statusCode).toBe(200);
    expect(dropRes.body.jackpot.current_amount).toBe(21000);

    const payoutRes = mockRes();
    await promotionsHandler({
      method: 'POST',
      headers: {},
      body: { resource: 'jackpot', action: 'payout_jackpot', venue_id: 42, jackpot_id: jpId, table_seats: 5 },
    }, payoutRes);
    expect(payoutRes.statusCode).toBe(200);
    expect(payoutRes.body.jackpot.current_amount).toBe(5000);
    expect(payoutRes.body.split.loser_share).toBe(10500);
    expect(payoutRes.body.split.winner_share).toBe(5250);
    expect(payoutRes.body.split.table_share_total).toBe(5250);
    expect(payoutRes.body.split.per_seat_share).toBe(1050);
  });

  it('aligns isPromoActive & formatHandRankLabel across status/is_active and numeric string ranks (PR-P0-4 / PR-P0-5)', () => {
    expect(isPromoActive({ status: 'active', is_active: false })).toBe(true);
    expect(isPromoActive({ status: 'expired', is_active: true })).toBe(false);
    expect(isPromoActive({ status: null, is_active: true })).toBe(true);
    expect(formatHandRankLabel('8')).toBe('Four Of A Kind');
    expect(formatHandRankLabel(7141300)).toBe('Full House');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Leaderboard Builder (LB-P0-1..LB-P0-7 + P1 Upgrades)
// ═════════════════════════════════════════════════════════════════════════════
describe('Wave 4C — Leaderboards P0 Fixes & P1 Upgrades', () => {
  it('autoCalculate computes from commander_table_sessions even when commander_player_stats is EMPTY and respects qualification rules (LB-P0-1 / LB-P1-1)', async () => {
    state.tables.commander_player_stats = []; // EMPTY! Previously caused 0 entries!
    state.tables.commander_leaderboards = [
      {
        id: 'lb-1',
        venue_id: 42,
        leaderboard_type: 'hours_played',
        status: 'active',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        min_hours: 3,
        min_sessions: 2,
        eligible_games: ['NLH'],
        settings: {},
      },
    ];
    state.tables.commander_table_sessions = [
      { id: 's1', venue_id: 42, member_id: 'p1', duration_minutes: 120, started_at: '2026-12-05T18:00:00Z', status: 'ended', game_type: 'NLH' },
      { id: 's2', venue_id: 42, member_id: 'p1', duration_minutes: 150, started_at: '2026-12-06T18:00:00Z', status: 'ended', game_type: 'NLH' },
      // p2 only has 1 session / 1 hour -> should be filtered out by min_hours/min_sessions
      { id: 's3', venue_id: 42, member_id: 'p2', duration_minutes: 60, started_at: '2026-12-06T18:00:00Z', status: 'ended', game_type: 'NLH' },
      // p3 played PLO only -> should be filtered out by eligible_games: ['NLH']
      { id: 's4', venue_id: 42, member_id: 'p3', duration_minutes: 300, started_at: '2026-12-06T18:00:00Z', status: 'ended', game_type: 'PLO' },
      { id: 's5', venue_id: 42, member_id: 'p3', duration_minutes: 300, started_at: '2026-12-07T18:00:00Z', status: 'ended', game_type: 'PLO' },
    ];

    const res = mockRes();
    await entriesHandler({
      method: 'POST',
      query: { id: 'lb-1' },
      headers: {},
      body: { action: 'calculate' },
    }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.entries_updated).toBe(1);
    const upserted = state.upserts.find(u => u.table === 'commander_leaderboard_entries')?.payload;
    expect(upserted).toHaveLength(1);
    expect(upserted[0].player_id).toBe('p1');
    expect(upserted[0].hours_played).toBe(4.5);
    expect(upserted[0].sessions_count).toBe(2);
  });

  it('autoCalculate supports high_hand and tournament_points boards (LB-P1-2)', async () => {
    state.tables.commander_leaderboards = [
      {
        id: 'lb-tourn',
        venue_id: 42,
        leaderboard_type: 'tournament_points',
        status: 'active',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
        settings: {},
      },
    ];
    state.tables.commander_tournaments = [
      { id: 't-1', venue_id: 42, scheduled_start: '2026-12-05T19:00:00Z' },
    ];
    state.tables.commander_tournament_entries = [
      { id: 'te-1', tournament_id: 't-1', player_id: 'p-champ', finish_position: 1 },
      { id: 'te-2', tournament_id: 't-1', player_id: 'p-runner', finish_position: 2 },
    ];

    const res = mockRes();
    await entriesHandler({ method: 'POST', query: { id: 'lb-tourn' }, headers: {}, body: { action: 'calculate' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.entries_updated).toBe(2);
    const upserted = state.upserts.find(u => u.table === 'commander_leaderboard_entries')?.payload;
    const champ = upserted.find(e => e.player_id === 'p-champ');
    const runner = upserted.find(e => e.player_id === 'p-runner');
    expect(champ.score).toBe(110); // 10 participation + 100 1st place
    expect(runner.score).toBe(85); // 10 participation + 75 2nd place
  });

  it('supports DELETE on both leaderboards/[id] and leaderboards/[id]/entries with venue & role guards (LB-P0-2 / LB-P0-7)', async () => {
    state.tables.commander_leaderboards = [
      { id: 'lb-del', venue_id: '42', name: 'Test Board', status: 'active' },
    ];
    state.tables.commander_leaderboard_entries = [
      { id: 'ent-1', leaderboard_id: 'lb-del', player_id: 'p-1', score: 50 },
    ];

    // Delete entry
    const delEntryRes = mockRes();
    await entriesHandler({ method: 'DELETE', query: { id: 'lb-del', entry_id: 'ent-1' }, headers: {} }, delEntryRes);
    expect(delEntryRes.statusCode).toBe(200);
    expect(state.tables.commander_leaderboard_entries).toHaveLength(0);

    // Non-manager cannot delete whole leaderboard
    state.staff = { id: 'staff-floor', venue_id: 42, role: 'floor' };
    const floorDel = mockRes();
    await leaderboardIdHandler({ method: 'DELETE', query: { id: 'lb-del' }, headers: {} }, floorDel);
    expect(floorDel.statusCode).toBe(403);

    // Manager can delete leaderboard (with string/int venue_id match)
    state.staff = { id: 'staff-mgr', venue_id: 42, role: 'manager' };
    const mgrDel = mockRes();
    await leaderboardIdHandler({ method: 'DELETE', query: { id: 'lb-del' }, headers: {} }, mgrDel);
    expect(mgrDel.statusCode).toBe(200);
    expect(state.tables.commander_leaderboards).toHaveLength(0);
  });

  it('POST /api/leaderboards normalizes string vs integer venue_id cleanly (LB-P0-7)', async () => {
    state.staff = { id: 'pin-1', venue_id: 42, role: 'manager' };
    const res = mockRes();
    await leaderboardsHandler({
      method: 'POST',
      headers: {},
      body: {
        venue_id: '42',
        name: 'December Grind',
        leaderboard_type: 'hours_played',
        start_date: '2026-12-01',
        end_date: '2026-12-31',
      },
    }, res);
    expect(res.statusCode).toBe(201);
    expect(res.body.leaderboard.name).toBe('December Grind');
  });
});
