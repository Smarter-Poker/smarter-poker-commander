/**
 * Phase 4 Lane P4-5 Unit & Regression Tests:
 *  - Item #5: Slim lazy-loaded splits for comps.js, close-day.js, and high-hands.js
 *  - Item #6: CompRateSimulatorPanel math parity with compRateRules.js & compRateEarning.js
 *  - Item #14: PrintQueueAlertDrawer stuck/failed detection, reprint & dismiss/void wiring
 *  - Item #15: Explicit localStorage offlineActionQueue Idempotency-Key preservation + zero auto-retry timers
 *  - Item #17: PromoWeeklyCalendarPanel 7-day alignment, overlap/dead-hour detection & +7-day clone payload
 *  - Item #21: Seated-players API fail-closed self-exclusion + 1-tap eligibility chips in RecordHighHandModal
 *  - Clean Phase 4 UI mounts for Automation Pause (#23), W-2G Queue (#9), and Solvency Forecast (#19)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ---------------------------------------------------------------------------
// Mock harness for pages/api/high-hands/seated-players.js
// ---------------------------------------------------------------------------
const harness = vi.hoisted(() => ({
  staff: { id: 'staff-floor', venue_id: 42, role: 'floor', display_name: 'Floor Lead' },
  tables: {},
  failTable: null,
}));

function makeQuery(table) {
  const filters = [];
  let maxRows = null;
  const builder = {
    select() { return builder; },
    eq(col, val) { filters.push((r) => String(r[col]) === String(val)); return builder; },
    in(col, vals) {
      const set = new Set((vals || []).map((v) => String(v)));
      filters.push((r) => set.has(String(r[col])));
      return builder;
    },
    is(col, val) {
      filters.push((r) => (val === null ? (r[col] === null || r[col] === undefined) : r[col] === val));
      return builder;
    },
    order() { return builder; },
    limit(n) { maxRows = n; return builder; },
    then(resolve, reject) {
      if (harness.failTable === table) {
        return Promise.resolve({ data: null, error: { message: `forced failure on ${table}` } }).then(resolve, reject);
      }
      let rows = (harness.tables[table] || []).filter((r) => filters.every((fn) => fn(r)));
      if (Number.isInteger(maxRows)) rows = rows.slice(0, maxRows);
      return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
    },
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => makeQuery(table),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => harness.staff,
  guardManager: async () => harness.staff,
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: async () => true,
  LIMITS: { read: { max: 120, windowMs: 60000 } },
}));

vi.mock('../../src/lib/commander/serviceRoleKey', () => ({
  requireServiceRoleKey: () => 'test-service-role-key',
}));

import { hourlyRateComp, sessionRateComp } from '../../src/lib/commander/compRateRules';
import { chooseSeatAward } from '../../src/lib/commander/compRateEarning';
import { simulateCompPayout } from '../../src/components/commander/comps/CompRateSimulatorPanel';
import {
  PENDING_ACTIONS_PREFIX,
  isNetworkWriteError,
  listPendingActions,
  enqueuePendingAction,
  removePendingAction,
  clearPendingActions,
  retryPendingAction,
} from '../../src/lib/commander/offlineActionQueue';
import {
  STUCK_PRINT_MINUTES,
  isPrintJobStuckOrFailed,
  filterAlertPrintJobs,
} from '../../src/components/commander/shared/PrintQueueAlertDrawer';
import {
  buildWeeklyPromoCalendar,
  buildNextWeekClonePayload,
  normalizePromoCloneName,
  selectCloneableNextWeekPromos,
  parsePromoDays,
} from '../../src/components/commander/promotions/PromoWeeklyCalendarPanel';
import seatedPlayersHandler, { buildSeatedPlayersList } from '../../pages/api/high-hands/seated-players';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
  };
}

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headers,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

// ===========================================================================
// 1. Item #6 - CompRateSimulatorPanel Math Parity
// ===========================================================================
describe('Item #6 - CompRateSimulatorPanel math parity with compRateRules & compRateEarning', () => {
  const sampleRates = [
    {
      id: 'rate-nlh-12',
      name: 'NLH 1/2 Cash Rate',
      rate_type: 'hourly',
      comp_value: 2,
      min_stakes: '1/2',
      game_types: ['NLH'],
      weekday_multiplier: 1,
      weekend_multiplier: 1.5,
      happy_hour_multiplier: 2,
      vip_multiplier: 1.75,
      is_active: true,
      settings: {
        happy_hour_windows: [{ days: [1, 2, 3, 4], start_time: '14:00', end_time: '18:00' }],
      },
    },
    {
      id: 'rate-plo-session',
      name: 'PLO Session Bonus',
      rate_type: 'session',
      comp_value: 10,
      min_hours: 3,
      min_stakes: '2/5',
      game_types: ['PLO'],
      weekday_multiplier: 1,
      weekend_multiplier: 1,
      happy_hour_multiplier: 1,
      vip_multiplier: 1,
      is_active: true,
      settings: {},
    },
  ];

  it('matches hourlyRateComp and chooseSeatAward exactly on Weekday, Weekend, Happy Hour, and VIP', () => {
    const weekday = simulateCompPayout({
      rates: sampleRates,
      autoCompRate: 1,
      gameType: 'NLH',
      stakes: '1/2',
      hours: 4,
      dayType: 'weekday',
      vipTier: 'standard',
      timeZone: 'America/Chicago',
    });
    expect(weekday.totalEarned).toBe(8);
    expect(weekday.effectiveHourlyRate).toBe(2);
    expect(weekday.floorApplied).toBe(false);
    expect(weekday.matchedRate?.id).toBe('rate-nlh-12');
    expect(weekday.auditReason).toContain('NLH 1/2 Cash Rate');

    const weekendStandard = simulateCompPayout({
      rates: sampleRates,
      autoCompRate: 1,
      gameType: 'NLH',
      stakes: '1/2',
      hours: 4,
      dayType: 'weekend',
      vipTier: 'standard',
      timeZone: 'America/Chicago',
    });
    // 4h * $2/hr * 1.5 (weekend) = $12.00
    expect(weekendStandard.totalEarned).toBe(12);
    expect(weekendStandard.effectiveHourlyRate).toBe(3);

    const weekendVip = simulateCompPayout({
      rates: sampleRates,
      autoCompRate: 1,
      gameType: 'NLH',
      stakes: '1/2',
      hours: 4,
      dayType: 'weekend',
      vipTier: 'vip',
      timeZone: 'America/Chicago',
    });
    // Server compRateRules picks the highest applicable multiplier: VIP 1.75 > Weekend 1.5 => 4h * $2 * 1.75 = $14.00
    const serverVip = hourlyRateComp(sampleRates, {
      minutes: 240,
      gameType: 'NLH',
      stakes: '1/2',
      startedAt: '2026-12-12T18:00:00Z',
      endedAt: '2026-12-12T22:00:00Z',
      timeZone: 'America/Chicago',
      memberTier: 'vip',
    });
    expect(weekendVip.totalEarned).toBe(serverVip.amount);
    expect(weekendVip.totalEarned).toBe(14);
    expect(weekendVip.effectiveHourlyRate).toBe(3.5);
    expect(weekendVip.floorApplied).toBe(false);

    const happyHour = simulateCompPayout({
      rates: sampleRates,
      autoCompRate: 1,
      gameType: 'NLH',
      stakes: '1/2',
      hours: 2,
      dayType: 'happy_hour',
      vipTier: 'standard',
      timeZone: 'America/Chicago',
    });
    expect(happyHour.happyHourConfigured).toBe(true);
    // 2h * $2/hr * 2.0 (happy hour) = $8.00
    expect(happyHour.totalEarned).toBe(8);
    expect(happyHour.effectiveHourlyRate).toBe(4);
  });

  it('applies Auto Rake-Back floor exactly like chooseSeatAward when room floor exceeds or replaces rate table', () => {
    const sim = simulateCompPayout({
      rates: sampleRates,
      autoCompRate: 3.5,
      gameType: 'Stud',
      stakes: '1/2',
      hours: 3,
      dayType: 'weekday',
      vipTier: 'standard',
      timeZone: 'America/Chicago',
    });
    const serverAward = chooseSeatAward({ error: null, hourly: null }, 3.5, 180);
    expect(sim.floorApplied).toBe(true);
    expect(sim.totalEarned).toBe(serverAward.amount);
    expect(sim.effectiveHourlyRate).toBe(3.5);
    expect(sim.auditReason).toContain('Auto Rake-Back:');
  });

  it('matches sessionRateComp when a session bonus qualifies alongside no hourly rule', () => {
    const sim = simulateCompPayout({
      rates: sampleRates,
      autoCompRate: 0,
      gameType: 'PLO',
      stakes: '2/5',
      hours: 4,
      dayType: 'weekday',
      vipTier: 'standard',
      timeZone: 'America/Chicago',
    });
    const refSession = sessionRateComp(sampleRates, {
      minutes: 240,
      gameType: 'PLO',
      stakes: '2/5',
      startedAt: '2026-12-08T18:00:00Z',
      endedAt: '2026-12-08T22:00:00Z',
      timeZone: 'America/Chicago',
      memberTier: 'standard',
    });
    expect(refSession?.amount).toBe(10);
    expect(sim.sessionAmount).toBe(refSession.amount);
    expect(sim.totalEarned).toBe(10);
    expect(sim.effectiveHourlyRate).toBe(2.5);
  });

  it('imports authoritative compRateRules.js and compRateEarning.js directly (zero duplicated rate math)', () => {
    const src = read('src/components/commander/comps/CompRateSimulatorPanel.jsx');
    expect(src).toContain("from '../../../lib/commander/compRateRules'");
    expect(src).toContain("from '../../../lib/commander/compRateEarning'");
    expect(src).toContain('hourlyRateComp(');
    expect(src).toContain('sessionRateComp(');
    expect(src).toContain('chooseSeatAward(');
    expect(hourlyRateComp).toBeTypeOf('function');
  });
});

// ===========================================================================
// 2. Item #15 - Explicit Offline Action Queue & PendingSyncBanner
// ===========================================================================
describe('Item #15 - Explicit Weak-Wi-Fi Pending Action Queue (zero auto-retry loops)', () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });
  });

  afterEach(() => {
    try {
      clearPendingActions(42);
      clearPendingActions(99);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it('persists actions per venue, deduplicates by idempotencyKey, and supports explicit Discard', () => {
    const first = enqueuePendingAction(42, {
      url: '/api/commander/comps/award',
      method: 'POST',
      body: { member_id: 'm1', amount: 25 },
      idempotencyKey: 'award_m1_1700000001',
      label: 'Award $25 To Alice',
    });
    expect(first).not.toBeNull();
    expect(listPendingActions(42)).toHaveLength(1);
    expect(listPendingActions(99)).toHaveLength(0);

    // Duplicate idempotencyKey updates existing item instead of duplicating
    enqueuePendingAction(42, {
      url: '/api/commander/comps/award',
      method: 'POST',
      body: { member_id: 'm1', amount: 25 },
      idempotencyKey: 'award_m1_1700000001',
      label: 'Award $25 To Alice',
    });
    expect(listPendingActions(42)).toHaveLength(1);

    removePendingAction(42, first.id);
    expect(listPendingActions(42)).toHaveLength(0);
    clearPendingActions(42);
  });

  it('strips sensitive auth headers and PIN fields before localStorage persistence, flags requiresPinReauth, and replays exact Idempotency-Key with ephemeral re-auth', async () => {
    // Reproduce the CI UUID whose legitimate identifier contains the PIN digits.
    const queueId = 'd064792e-57e8-406c-8b90-688b9ba41234';
    const createdAt = 1700123499999;
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValueOnce(queueId);
    vi.spyOn(Date, 'now').mockReturnValue(createdAt);
    const entry = enqueuePendingAction(42, {
      url: '/api/commander/comps/redeem',
      method: 'POST',
      body: {
        member_id: 'm2',
        amount: 15,
        idempotency_key: 'redeem_m2_key99',
        override_staff_session: '{"sig":"secret-override"}',
        approver_pin: '1234',
        owner_pin: '9999',
      },
      headers: {
        authorization: 'Bearer secret-jwt',
        'x-staff-session': '{"sig":"session"}',
        'x-staff-override': '{"sig":"abc"}',
        cookie: 'sb=token',
        'x-csrf-token': 'csrf-123',
        'x-custom-safe': 'keep-me',
      },
      idempotencyKey: 'redeem_m2_key99',
      label: 'Redeem $15 For Bob',
    });

    // Inspect bytes before listPendingActions can scrub legacy records on read.
    // Exact fields reject leaked credentials without mistaking IDs or timestamps
    // containing 1234 / 9999 for a persisted PIN.
    expect(entry.requiresPinReauth).toBe(true);
    const storageKey = `${PENDING_ACTIONS_PREFIX}42`;
    const stored = JSON.parse(localStorage.getItem(storageKey));
    expect(stored).toEqual([{
      id: queueId,
      venueId: '42',
      url: '/api/commander/comps/redeem',
      method: 'POST',
      body: { member_id: 'm2', amount: 15, idempotency_key: 'redeem_m2_key99' },
      headers: { 'x-custom-safe': 'keep-me' },
      idempotencyKey: 'redeem_m2_key99',
      label: 'Redeem $15 For Bob',
      requiresPinReauth: true,
      createdAt,
      lastError: null,
    }]);
    expect(entry).toEqual(stored[0]);
    expect(listPendingActions(42)).toEqual(stored);
    expect(entry.headers['x-custom-safe']).toBe('keep-me');

    const calls = [];
    const mockFetch = async (url, opts) => {
      calls.push({ url, opts, persisted: JSON.parse(localStorage.getItem(storageKey)) });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { redeemed: true } }),
      };
    };

    const result = await retryPendingAction(42, entry.id, mockFetch, {
      extraHeaders: { 'x-staff-override': '{"sig":"fresh-pin"}' },
      extraBody: { override_staff_session: '{"sig":"fresh-pin"}' },
    });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/commander/comps/redeem');
    expect(calls[0].opts.method).toBe('POST');
    expect(calls[0].opts.headers['Idempotency-Key']).toBe('redeem_m2_key99');
    expect(calls[0].opts.headers['x-staff-override']).toBe('{"sig":"fresh-pin"}');
    expect(calls[0].opts.headers).toEqual({
      'Content-Type': 'application/json',
      'x-custom-safe': 'keep-me',
      'x-staff-override': '{"sig":"fresh-pin"}',
      'Idempotency-Key': 'redeem_m2_key99',
    });
    expect(JSON.parse(calls[0].opts.body)).toEqual({
      member_id: 'm2',
      amount: 15,
      idempotency_key: 'redeem_m2_key99',
      override_staff_session: '{"sig":"fresh-pin"}',
    });
    expect(calls[0].persisted).toEqual(stored);
    expect(listPendingActions(42)).toHaveLength(0);
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it('resolves 409 idempotent replays cleanly and classifies 401 authExpired, 403 forbidden, and 409 conflicts', async () => {
    const eReplay = enqueuePendingAction(42, {
      url: '/api/commander/comps/redeem',
      method: 'POST',
      body: { member_id: 'm3', amount: 10 },
      idempotencyKey: 'key-409-replay',
      label: 'Replay Item',
    });
    const replayRes = await retryPendingAction(42, eReplay.id, async () => ({
      ok: false,
      status: 409,
      json: async () => ({ success: false, code: 'ALREADY_PROCESSED', error: { code: 'ALREADY_PROCESSED', message: 'Already Processed' } }),
    }));
    expect(replayRes.ok).toBe(true);
    expect(replayRes.resolvedReplay).toBe(true);
    expect(listPendingActions(42)).toHaveLength(0);

    const eAuth = enqueuePendingAction(42, {
      url: '/api/commander/comps/redeem',
      method: 'POST',
      body: { member_id: 'm4', amount: 10 },
      idempotencyKey: 'key-401',
      label: 'Auth Expired Item',
    });
    const res401 = await retryPendingAction(42, eAuth.id, async () => ({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: 'Unauthorized' }),
    }));
    expect(res401.ok).toBe(false);
    expect(res401.authExpired).toBe(true);

    const res403 = await retryPendingAction(42, eAuth.id, async () => ({
      ok: false,
      status: 403,
      json: async () => ({ success: false, error: 'Forbidden' }),
    }));
    expect(res403.ok).toBe(false);
    expect(res403.forbidden).toBe(true);
    clearPendingActions(42);
  });

  it('retains queued item with lastError when retry still fails on network or server error', async () => {
    const entry = enqueuePendingAction(42, {
      url: '/api/commander/high-hands',
      method: 'POST',
      body: { player_name: 'Sam', hand_rank: 'Full House' },
      idempotencyKey: 'hh_retry_key_1',
      label: 'Record High Hand: Sam',
    });

    const failingFetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const res = await retryPendingAction(42, entry.id, failingFetch);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(0);
    expect(res.error).toContain('Still Offline');
    const remaining = listPendingActions(42);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].idempotencyKey).toBe('hh_retry_key_1');
    expect(remaining[0].lastError).toContain('Still Offline');
    expect(isNetworkWriteError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkWriteError(new Error('Validation failed'))).toBe(false);
  });

  it('contains ZERO automatic background polling, timers, or online-event auto-retry loops', () => {
    const queueSrc = read('src/lib/commander/offlineActionQueue.js');
    const bannerSrc = read('src/components/commander/shared/PendingSyncBanner.jsx');
    for (const src of [queueSrc, bannerSrc]) {
      expect(src).not.toMatch(/\bsetInterval\s*\(/);
      expect(src).not.toMatch(/\bsetTimeout\s*\(/);
      expect(src).not.toMatch(/addEventListener\(\s*['"]online['"]/);
    }
    expect(bannerSrc).toContain('Retry Now');
    expect(bannerSrc).toContain('Discard');
    expect(bannerSrc).toContain('data-testid="pending-sync-banner"');
  });
});

// ===========================================================================
// 3. Item #21 - Seated-Players API Fail-Closed Exclusion & Modal Picker
// ===========================================================================
describe('Item #21 - Seated-Players API fail-closed self-exclusion & 1-tap eligibility chips', () => {
  beforeEach(() => {
    harness.staff = { id: 'staff-floor', venue_id: 42, role: 'floor', display_name: 'Floor Lead' };
    harness.failTable = null;
    harness.tables = {
      commander_table_seats: [
        { table_number: 7, seat_number: 1, member_id: 'mem-1', player_name: 'Alice B.', status: 'occupied', venue_id: 42 },
        { table_number: 7, seat_number: 3, member_id: 'mem-2', player_name: 'Bob Excluded', status: 'occupied', venue_id: 42 },
        { table_number: 7, seat_number: 5, member_id: 'mem-3', player_name: 'Cara Walkin', status: 'occupied', venue_id: 42 },
      ],
      commander_table_sessions: [
        { table_number: 7, seat_number: 8, member_id: null, player_name: 'Dan Guest', status: 'active', venue_id: 42 },
      ],
      commander_members: [
        { id: 'mem-1', venue_id: 42, user_id: 'user-alice', first_name: 'Alice', last_name: 'Baker', membership_status: 'active', notes: null },
        { id: 'mem-2', venue_id: 42, user_id: 'user-bob', first_name: 'Bob', last_name: 'Excluded', membership_status: 'active', notes: null },
        { id: 'mem-3', venue_id: 42, user_id: null, first_name: 'Cara', last_name: 'Walkin', membership_status: 'active', notes: null },
      ],
      commander_self_exclusions: [
        {
          id: 'excl-1',
          venue_id: 42,
          player_id: 'user-bob',
          exclusion_type: 'permanent',
          exclusion_status: 'active',
          scope: 'venue',
          expires_at: null,
          lifted_at: null,
        },
      ],
    };
  });

  it('merges seats + sessions, annotates linked/unlinked and active self-exclusions accurately', async () => {
    const res = makeRes();
    await seatedPlayersHandler({ method: 'GET', query: { table_number: '7', venue_id: '42' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('cache-control')).toBe('private, no-store');
    const players = res.body.data.players;
    expect(players.map((p) => p.seat_number)).toEqual([1, 3, 5, 8]);

    expect(players[0]).toMatchObject({
      seat_number: 1,
      display_name: 'Alice Baker',
      member_id: 'mem-1',
      user_id: 'user-alice',
      linked: true,
      excluded: false,
    });
    expect(players[1]).toMatchObject({
      seat_number: 3,
      member_id: 'mem-2',
      linked: true,
      excluded: true,
    });
    expect(players[2]).toMatchObject({
      seat_number: 5,
      member_id: 'mem-3',
      user_id: null,
      linked: false,
      excluded: false,
    });
    expect(players[3]).toMatchObject({
      seat_number: 8,
      display_name: 'Dan Guest',
      member_id: null,
      user_id: null,
      linked: false,
      excluded: false,
    });
  });

  it('fails closed with HTTP 503 EXCLUSION_CHECK_UNAVAILABLE when commander_self_exclusions query errors', async () => {
    harness.failTable = 'commander_self_exclusions';
    const res = makeRes();
    await seatedPlayersHandler({ method: 'GET', query: { table_number: '7', venue_id: '42' }, headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
  });

  it('enforces method guard (405), invalid table validation (400), and cross-venue denial (403)', async () => {
    const res405 = makeRes();
    await seatedPlayersHandler({ method: 'POST', query: { table_number: '7' }, headers: {} }, res405);
    expect(res405.statusCode).toBe(405);

    const res400 = makeRes();
    await seatedPlayersHandler({ method: 'GET', query: { table_number: 'abc' }, headers: {} }, res400);
    expect(res400.statusCode).toBe(400);

    const res403 = makeRes();
    await seatedPlayersHandler({ method: 'GET', query: { table_number: '7', venue_id: '999' }, headers: {} }, res403);
    expect(res403.statusCode).toBe(403);
  });

  it('pure buildSeatedPlayersList flags member-level membership_status self_excluded and note tags even with empty exclusionRows', () => {
    const list = buildSeatedPlayersList({
      seats: [
        { seat_number: 2, member_id: 'm-flag', player_name: 'Pat' },
        { seat_number: 4, member_id: 'm-note', player_name: 'Quinn' },
      ],
      sessions: [],
      members: [
        { id: 'm-flag', first_name: 'Pat', last_name: 'Flag', user_id: null, membership_status: 'self_excluded', notes: null },
        { id: 'm-note', first_name: 'Quinn', last_name: 'Note', user_id: 'u-q', membership_status: 'active', notes: '[SELF_EXCLUSION:type=cooling_off;until=permanent]' },
      ],
      exclusionRows: [],
      venueId: 42,
    });
    expect(list).toHaveLength(2);
    expect(list[0].excluded).toBe(true);
    expect(list[0].linked).toBe(false);
    expect(list[1].excluded).toBe(true);
    expect(list[1].linked).toBe(true);
  });

  it('flags unlinked seated member excluded via commander_self_exclusions.player_id = member.id', async () => {
    harness.tables.commander_self_exclusions.push({
      id: 'excl-unlinked-mem3',
      venue_id: 42,
      player_id: 'mem-3',
      member_id: null,
      exclusion_type: 'permanent',
      exclusion_status: 'active',
      scope: 'venue',
      expires_at: null,
      lifted_at: null,
    });
    const res = makeRes();
    await seatedPlayersHandler({ method: 'GET', query: { table_number: '7', venue_id: '42' }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    const cara = res.body.data.players.find((p) => p.member_id === 'mem-3');
    expect(cara.linked).toBe(false);
    expect(cara.excluded).toBe(true);
  });

  it('wires SeatedPlayersPicker and eligibility badges into RecordHighHandModal and HighHandsPayoutModal', () => {
    const pickerSrc = read('src/components/commander/high-hands/SeatedPlayersPicker.jsx');
    expect(pickerSrc).toContain('/api/commander/high-hands/seated-players?table_number=');
    expect(pickerSrc).toContain('data-testid="seated-players-picker"');

    for (const file of [
      'src/components/commander/promotions/RecordHighHandModal.jsx',
      'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
    ]) {
      const src = read(file);
      expect(src).toContain('<SeatedPlayersPicker');
      expect(src).toContain('Self-Excluded - Ineligible');
      expect(src).toContain('Unlinked Member');
      expect(src).toContain('member_id');
      expect(src).toContain('player_id');
      expect(src).toContain('data-testid="seated-player-excluded-badge"');
      expect(src).toContain('data-testid="seated-player-unlinked-badge"');
    }
  });
});

// ===========================================================================
// 4. Item #17 - Unified Weekly Promotions & TV Schedule Calendar
// ===========================================================================
describe('Item #17 - PromoWeeklyCalendarPanel overlap, dead-hour, and +7 day clone math', () => {
  it('aligns 7 days with TV playlists, detects overlapping promos, and identifies peak dead-hour gaps', () => {
    const calendar = buildWeeklyPromoCalendar({
      promotions: [
        {
          id: 'p-hh',
          name: 'Hourly High Hand',
          promotion_type: 'high_hand',
          status: 'active',
          days_of_week: [1, 3, 5],
          start_time: '14:00',
          end_time: '20:00',
        },
        {
          id: 'p-happy',
          name: 'Happy Hour 2x Comps',
          promotion_type: 'happy_hour',
          status: 'active',
          days_of_week: [1, 5],
          start_time: '16:00',
          end_time: '19:00',
        },
        {
          id: 'p-paused',
          name: 'Paused Promo',
          promotion_type: 'splash_pot',
          status: 'paused',
          days_of_week: [0, 1, 2, 3, 4, 5, 6],
          start_time: '12:00',
          end_time: '24:00',
        },
      ],
      displays: [
        {
          id: 'tv-1',
          device_name: 'Main Wall TV',
          display_mode: 'rotation',
          config: {
            tv_schedule: {
              enabled: true,
              slots: [{ start: '14:00', end: '22:00', label: 'Evening Promo Rotation', rotation_screens: ['promotions', 'high_hand'] }],
            },
          },
        },
      ],
      peakStartHour: 12,
      peakEndHour: 24,
    });

    expect(calendar.days).toHaveLength(7);
    expect(calendar.totalScheduledPromos).toBe(2); // paused excluded
    // Monday (1) and Friday (5) have an overlap between 16:00 and 19:00
    expect(calendar.overlaps).toHaveLength(2);
    expect(calendar.overlaps.map((o) => o.day)).toEqual([1, 5]);
    expect(calendar.overlaps[0].overlapStart).toBe(16 * 60);
    expect(calendar.overlaps[0].overlapEnd).toBe(19 * 60);
    // Monday has dead hours 12:00-14:00 and 20:00-24:00
    const monday = calendar.days[1];
    expect(monday.deadHours.map((d) => ({ startMinutes: d.startMinutes, endMinutes: d.endMinutes }))).toEqual([
      { startMinutes: 12 * 60, endMinutes: 14 * 60 },
      { startMinutes: 20 * 60, endMinutes: 24 * 60 },
    ]);
    expect(monday.tvSlots).toHaveLength(1);
    expect(monday.tvSlots[0].label).toContain('Evening Promo Rotation');
    // Sunday (0) has full peak dead window 12:00-24:00
    expect(calendar.days[0].deadHours.map((d) => ({ startMinutes: d.startMinutes, endMinutes: d.endMinutes }))).toEqual([
      { startMinutes: 12 * 60, endMinutes: 24 * 60 },
    ]);
  });

  it('builds a clean +7 day recurring schedule clone payload with sanitized settings', () => {
    const payload = buildNextWeekClonePayload({
      id: 'p-1',
      name: 'Friday High Hand',
      promotion_type: 'high_hand',
      prize_type: 'cash',
      prize_value: 500,
      start_date: '2026-12-11',
      end_date: '2026-12-13',
      days_of_week: [5, 6],
      start_time: '18:00',
      end_time: '23:00',
      settings: {
        interval_minutes: 60,
        drawing: { entries: [{ player_name: 'Old' }], draws: [{ id: 1 }] },
        period_started_at: '2026-12-11T18:00:00Z',
      },
    }, 42);

    expect(payload.venue_id).toBe(42);
    expect(payload.name).toBe('Friday High Hand (Next Week)');
    expect(payload.start_date).toBe('2026-12-18');
    expect(payload.end_date).toBe('2026-12-20');
    expect(payload.is_recurring).toBe(true);
    expect(payload.status).toBe('scheduled');
    expect(payload.settings.interval_minutes).toBe(60);
    expect(payload.settings.period_started_at).toBeUndefined();
    expect(payload.settings.drawing?.draws).toBeUndefined();

    // Strips trailing (Next Week) suffixes, falls back to parsePromoDays, restricts to dated promos, and deduplicates
    expect(normalizePromoCloneName('Friday High Hand (Next Week) (Next Week)')).toBe('Friday High Hand');
    const repeatedPayload = buildNextWeekClonePayload({
      id: 'p-2',
      name: 'Friday High Hand (Next Week)',
      start_date: '2026-12-18',
      days_active: ['Fri', 'Sat'],
    }, 42);
    expect(repeatedPayload.name).toBe('Friday High Hand (Next Week)');
    expect(repeatedPayload.days_of_week).toEqual(parsePromoDays({ days_active: ['Fri', 'Sat'] }));

    const cloneList = selectCloneableNextWeekPromos([
      { id: 'undated', name: 'Always On', status: 'active', is_recurring: true, start_date: null },
      { id: 'dated-1', name: 'Friday High Hand', status: 'active', start_date: '2026-12-11' },
      { id: 'dated-2', name: 'Saturday Splash', status: 'active', start_date: '2026-12-12' },
      { id: 'already-cloned', name: 'Saturday Splash (Next Week)', status: 'scheduled', start_date: '2026-12-19' },
    ]);
    expect(cloneList.map((p) => p.id)).toEqual(['dated-1']);
  });
});

// ===========================================================================
// 5. Item #14 - Print-Station Failure Banner & 1-Tap Reprint Drawer
// ===========================================================================
describe('Item #14 - PrintQueueAlertDrawer stuck/failed filtering and reprint/void actions', () => {
  it('flags jobs with non-null error or queued/printing older than 5 minutes, ignoring healthy/finished jobs', () => {
    const nowMs = Date.parse('2026-12-12T20:00:00.000Z');
    const jobs = [
      { id: 'j-fresh', status: 'queued', error: null, created_at: '2026-12-12T19:57:00.000Z' },
      { id: 'j-stuck', status: 'queued', error: null, created_at: '2026-12-12T19:54:00.000Z' },
      { id: 'j-err', status: 'queued', error: 'Paper Out', created_at: '2026-12-12T19:59:30.000Z' },
      { id: 'j-printing-stuck', status: 'printing', error: null, claimed_at: '2026-12-12T19:50:00.000Z' },
      { id: 'j-printed', status: 'printed', error: 'Old Retry', created_at: '2026-12-12T18:00:00.000Z' },
      { id: 'j-voided', status: 'voided', error: 'Dismissed', created_at: '2026-12-12T18:00:00.000Z' },
    ];

    expect(STUCK_PRINT_MINUTES).toBe(5);
    expect(isPrintJobStuckOrFailed(jobs[0], nowMs)).toBe(false);
    expect(isPrintJobStuckOrFailed(jobs[1], nowMs)).toBe(true);
    expect(isPrintJobStuckOrFailed(jobs[2], nowMs)).toBe(true);
    expect(isPrintJobStuckOrFailed(jobs[3], nowMs)).toBe(true);
    expect(isPrintJobStuckOrFailed(jobs[4], nowMs)).toBe(false);
    expect(isPrintJobStuckOrFailed(jobs[5], nowMs)).toBe(false);

    const flagged = filterAlertPrintJobs(jobs, nowMs);
    expect(flagged.map((j) => j.id)).toEqual(['j-stuck', 'j-err', 'j-printing-stuck']);
  });

  it('uses SatinDialog with Print Station and Dismiss / Void Job controls and mounts on comps & promotions', () => {
    const drawerSrc = read('src/components/commander/shared/PrintQueueAlertDrawer.jsx');
    expect(drawerSrc).toContain('id="print-queue-alert-drawer"');
    expect(drawerSrc).toContain('href="/commander/print-station"');
    expect(drawerSrc).toContain("handleJobAction(job, 'void')");
    expect(drawerSrc).toContain('Open Print Station');
    expect(drawerSrc).toContain('Dismiss / Void Job');
    expect(drawerSrc).toContain('data-testid="print-queue-alert-pill"');

    expect(read('pages/commander/comps.js')).toContain('<PrintQueueAlertDrawer');
    expect(read('pages/commander/promotions.js')).toContain('<PrintQueueAlertDrawer');
    expect(drawerSrc).toContain("job.status === 'queued'");
    expect(drawerSrc).toContain('busyAction');
  });
});

// ===========================================================================
// 6. Item #5 Page Splits + #9 / #19 / #23 Integration & Hygiene Invariants
// ===========================================================================
describe('Item #5 Page Splits & Phase 4 Integration Slots (#9, #19, #23)', () => {
  it('keeps split page shells slim and uses next/dynamic with ssr: false for lazy-loaded modules', () => {
    const compsPage = read('pages/commander/comps.js');
    const closeDayPage = read('pages/commander/close-day.js');
    const highHandsPage = read('pages/commander/high-hands.js');
    const promoPage = read('pages/commander/promotions.js');

    expect(compsPage.split('\n').length).toBeLessThan(1000);
    expect(closeDayPage.split('\n').length).toBeLessThan(850);
    expect(highHandsPage.split('\n').length).toBeLessThan(760);

    for (const src of [compsPage, closeDayPage, highHandsPage, promoPage]) {
      expect(src).toContain("import dynamic from 'next/dynamic'");
      expect(src).toContain('ssr: false');
    }

    expect(compsPage).toContain("import('../../src/components/commander/comps/tabs/CompsDashboardTab')");
    expect(compsPage).toContain("import('../../src/components/commander/comps/tabs/CompsRatesTab')");
    expect(closeDayPage).toContain("import('../../src/components/commander/close-day/CloseDayStep1Tables')");
    expect(closeDayPage).toContain("import('../../src/components/commander/close-day/CloseDayStep2ZReport')");
    expect(closeDayPage).toContain("import('../../src/components/commander/close-day/CloseDayStep3BlindCount')");
    expect(highHandsPage).toContain("import('../../src/components/commander/high-hands/HighHandsLiveBoard')");
    expect(highHandsPage).toContain("import('../../src/components/commander/high-hands/HighHandsPayoutModal')");
  });

  it('preserves all critical data-testids across split pages and Phase 4 components', () => {
    const allComps = [
      'pages/commander/comps.js',
      'src/components/commander/comps/CompRateSimulatorPanel.jsx',
      'src/components/commander/comps/tabs/CompsDashboardTab.jsx',
      'src/components/commander/comps/tabs/CompsRatesTab.jsx',
      'src/components/commander/comps/tabs/CompsModals.jsx',
    ].map(read).join('\n');
    expect(allComps).toContain('data-testid="comp-liability-restricted"');
    expect(allComps).toContain('data-testid="comp-liability-error"');
    expect(allComps).toContain('data-testid="extra-happy-hour-windows-badge"');
    expect(allComps).toContain('data-testid="comp-rate-simulator"');

    const allCloseDay = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
    ].map(read).join('\n');
    expect(allCloseDay).toContain('data-testid="close-day-promotions-tie-out"');

    const allHighHands = [
      'pages/commander/high-hands.js',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/high-hands/HighHandsHistoryPanel.jsx',
    ].map(read).join('\n');
    expect(allHighHands).toContain('data-testid="hh-period-ended"');
    expect(allHighHands).toContain('data-testid="hh-row-photo-thumb"');
  });

  it('wires AutomationPauseBanner (#23) with PUT + 503 fail-safe and PromoPhase4FinancePanel (#9, #19) lazily mounting real panels', () => {
    const pauseSrc = read('src/components/commander/shared/AutomationPauseBanner.jsx');
    expect(pauseSrc).toContain('/api/commander/promotions/automation-pause');
    expect(pauseSrc).toContain("method: 'PUT'");
    expect(pauseSrc).not.toContain("method: 'POST'");
    expect(pauseSrc).toContain('AUTOMATION_PAUSE_UNAVAILABLE');
    expect(pauseSrc).toContain('data-testid="automation-status-pill"');
    expect(pauseSrc).toContain('data-testid="automation-pause-unavailable"');
    expect(pauseSrc).toContain('data-testid="automation-paused-readonly"');

    const finSrc = read('src/components/commander/promotions/PromoPhase4FinancePanel.jsx');
    expect(finSrc).toContain("import('./W2gFilingQueuePanel')");
    expect(finSrc).toContain("import('./JackpotSolvencyForecastPanel')");
    expect(finSrc).toContain('ssr: false');
    expect(finSrc).toContain('data-testid="promo-w2g-queue-panel"');
    expect(finSrc).toContain('data-testid="promo-solvency-forecast-panel"');

    const promoPage = read('pages/commander/promotions.js');
    expect(promoPage).toContain('<AutomationPauseBanner');
    expect(promoPage).toContain('<PromoWeeklyCalendarPanel');
    expect(promoPage).toContain('<PromoPhase4FinancePanel');
    expect(promoPage).toContain('<MilestoneRewardsPanel');
    expect(read('pages/commander/comps.js')).toContain('<AutomationPauseBanner');
    expect(read('pages/commander/comps.js')).toContain('<PendingSyncBanner');
    expect(read('pages/commander/high-hands.js')).toContain('<AutomationPauseBanner');
    expect(read('pages/commander/high-hands.js')).toContain('<PendingSyncBanner');
    expect(read('pages/commander/reports/tax-compliance.js')).toContain('<W2gFilingQueuePanel');
  });

  it('stacks Comps PIN authorization modal above Rate Editor, marks CompsModals successOverlay dark-surface, and keeps Comps Issue/Rates hardened', () => {
    const modalsSrc = read('src/components/commander/comps/tabs/CompsModals.jsx');
    const rateEditorPos = modalsSrc.indexOf('id="comps-rate-editor"');
    const pinAuthPos = modalsSrc.indexOf('id="comps-pin-authorize"');
    expect(rateEditorPos).toBeGreaterThan(0);
    expect(pinAuthPos).toBeGreaterThan(rateEditorPos);
    expect(modalsSrc).toContain('pauseFocusTrap={Boolean(pinContext && pinModalMeta)}');
    expect(modalsSrc).toContain('className="z-[100010]"');
    expect(modalsSrc).toContain('data-dark-surface=""');

    const issueTabSrc = read('src/components/commander/comps/tabs/CompsIssueTab.jsx');
    expect(issueTabSrc).not.toContain('setRedeemedVoucher');

    const compsSrc = read('pages/commander/comps.js');
    expect(compsSrc).toContain('Failed To Load Comp Rates');
    expect(compsSrc).toContain('handlePendingActionSynced');
    expect(compsSrc).toContain('onReauthorizeRetry');

    const hhSrc = read('pages/commander/high-hands.js');
    expect(hhSrc).toContain('Connection Failed. Saved Offline. Tap Retry Now Or Try Again.');
    expect(hhSrc).toContain('existingPending?.idempotencyKey');
    expect(hhSrc).toContain('removePendingAction(venueId, existingPending.id)');
    expect(hhSrc).toContain('player_id: member.user_id || null');
  });

  it('contains zero em-dashes, en-dashes, or emojis across all newly created Phase 4 files', () => {
    const newFiles = [
      'pages/api/high-hands/seated-players.js',
      'src/lib/commander/offlineActionQueue.js',
      'src/components/commander/shared/PendingSyncBanner.jsx',
      'src/components/commander/shared/PrintQueueAlertDrawer.jsx',
      'src/components/commander/shared/AutomationPauseBanner.jsx',
      'src/components/commander/comps/CompRateSimulatorPanel.jsx',
      'src/components/commander/comps/tabs/compsShared.js',
      'src/components/commander/comps/tabs/compsPrint.js',
      'src/components/commander/comps/tabs/CompsSharedWidgets.jsx',
      'src/components/commander/comps/tabs/CompsDashboardTab.jsx',
      'src/components/commander/comps/tabs/CompsIssueTab.jsx',
      'src/components/commander/comps/tabs/CompsRedeemTab.jsx',
      'src/components/commander/comps/tabs/CompsLogTab.jsx',
      'src/components/commander/comps/tabs/CompsRatesTab.jsx',
      'src/components/commander/comps/tabs/CompsModals.jsx',
      'src/components/commander/close-day/closeDayShared.js',
      'src/components/commander/close-day/CloseDayWidgets.jsx',
      'src/components/commander/close-day/CloseDayStep1Tables.jsx',
      'src/components/commander/close-day/CloseDayStep2ZReport.jsx',
      'src/components/commander/close-day/CloseDayStep3BlindCount.jsx',
      'src/components/commander/close-day/CloseDayHistoryModal.jsx',
      'src/components/commander/high-hands/SeatedPlayersPicker.jsx',
      'src/components/commander/high-hands/highHandsShared.js',
      'src/components/commander/high-hands/HighHandsCardPill.jsx',
      'src/components/commander/high-hands/HighHandsLiveBoard.jsx',
      'src/components/commander/high-hands/HighHandsHistoryPanel.jsx',
      'src/components/commander/high-hands/HighHandsPayoutModal.jsx',
      'src/components/commander/promotions/PromoWeeklyCalendarPanel.jsx',
      'src/components/commander/promotions/PromoPhase4FinancePanel.jsx',
    ];
    for (const file of newFiles) {
      const src = read(file);
      expect(src, `${file} must not contain em-dash or en-dash`).not.toMatch(/[\u2014\u2013]/);
      expect(src, `${file} must not contain emojis`).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
