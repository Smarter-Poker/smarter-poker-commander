/**
 * Wave A Unit & Structural Regression Suite: Floor, Desk, Dealer & Cage Superpowers
 *
 * Covers:
 *   1. Room PA Announcer (`src/lib/commander/paAnnouncer.js`) — enable/disable persistence,
 *      chime + Web Speech TTS invocation, overlap cancellation, and safe fallback.
 *   2. Floor Heatmap (`src/components/commander/floor/FloorHeatmapBar.jsx`) —
 *      `getTableHeatmapStyle` across all 5 modes (`normal`, `open_seats`, `low_time`,
 *      `floor_calls`, `utilization`).
 *   3. Cage Compliance Drawer (`src/components/commander/cashier/CageComplianceDrawer.jsx`) —
 *      `calculateDenominationTotal` and `classifyTitle31Tier` boundaries.
 *   4. Behavioral API tests for Title 31 (`pages/api/cashier/title31.js`),
 *      Player Chip Vault (`pages/api/cashier/player-boxes.js`), and
 *      Auto-Comp Accrual on seat-time stop (`pages/api/time-billing/sessions/[id]/stop.js`).
 *   5. API Security & Contract assertions (`guardStaff`/`guardWriteStaff`, `denyCrossVenue`,
 *      `Cache-Control: private, no-store`, rate-limiting) across all Wave A endpoints.
 *   6. Bundle & Lazy-Loading assertions (`next/dynamic(..., { ssr: false })`) on
 *      `waitlist/desk.js`, `cashier.js`, `floor.js`, and `dealer-rotation.js`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isPaEnabled,
  setPaEnabled,
  togglePaEnabled,
  announceSeatReady,
  announceCustom,
} from '../../src/lib/commander/paAnnouncer.js';
import {
  HEATMAP_MODES,
  getTableHeatmapStyle,
} from '../../src/components/commander/floor/FloorHeatmapBar.jsx';
import {
  calculateDenominationTotal,
  classifyTitle31Tier,
} from '../../src/components/commander/cashier/cageComplianceRules.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ─── Configurable Mocks for Behavioral API Handler Tests ───
const mockState = {
  staff: { id: 'staff-1', venue_id: 77, role: 'cashier', display_name: 'Morgan Cage' },
  fromImpl: null,
  rpcImpl: null,
};

function makeQueryChain(resultOrFn) {
  const calls = [];
  const chain = {
    _calls: calls,
    select: (...a) => { calls.push(['select', ...a]); return chain; },
    insert: (...a) => { calls.push(['insert', ...a]); return chain; },
    update: (...a) => { calls.push(['update', ...a]); return chain; },
    upsert: (...a) => { calls.push(['upsert', ...a]); return chain; },
    eq: (...a) => { calls.push(['eq', ...a]); return chain; },
    in: (...a) => { calls.push(['in', ...a]); return chain; },
    is: (...a) => { calls.push(['is', ...a]); return chain; },
    gte: (...a) => { calls.push(['gte', ...a]); return chain; },
    lt: (...a) => { calls.push(['lt', ...a]); return chain; },
    ilike: (...a) => { calls.push(['ilike', ...a]); return chain; },
    order: (...a) => { calls.push(['order', ...a]); return chain; },
    range: vi.fn(() => chain),
    limit: (...a) => { calls.push(['limit', ...a]); return chain; },
    maybeSingle: (...a) => { calls.push(['maybeSingle', ...a]); return chain; },
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => (typeof resultOrFn === 'function' ? resultOrFn(calls) : resultOrFn))
        .then(onFulfilled, onRejected);
    },
  };
  return chain;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => {
      if (mockState.fromImpl) return mockState.fromImpl(table);
      return makeQueryChain({ data: [], error: null });
    },
    rpc: async (name, args) => (mockState.rpcImpl ? mockState.rpcImpl(name, args) : { data: null, error: null }),
  }),
}));

vi.mock('../../src/lib/commander/auth', () => ({
  // Cage second factor (lane X3): every Commander policy row is OFF here.
  guardCageSecondFactor: vi.fn(async () => true),
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return null;
    }
    return mockState.staff;
  }),
  guardWriteStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return null;
    }
    return mockState.staff;
  }),
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: vi.fn(() => true),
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

function makeReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return { req: { method, query, body, headers }, res };
}

// ─── 1. Room PA Announcer (paAnnouncer.js) ───

describe('Wave A — Room PA Voice Announcer (paAnnouncer.js)', () => {
  let store;
  let spoken;
  let cancelCalls;
  let audioStarts;

  beforeEach(() => {
    store = new Map();
    spoken = [];
    cancelCalls = 0;
    audioStarts = 0;

    class FakeAudioContext {
      constructor() {
        this.state = 'running';
        this.currentTime = 0;
        this.destination = {};
      }
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: () => { audioStarts += 1; },
          stop: vi.fn(),
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    }

    class FakeUtterance {
      constructor(text) {
        this.text = text;
      }
    }

    globalThis.window = {
      AudioContext: FakeAudioContext,
      SpeechSynthesisUtterance: FakeUtterance,
      speechSynthesis: {
        cancel: () => { cancelCalls += 1; },
        speak: (utt) => { spoken.push(utt); },
      },
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
      },
      dispatchEvent: vi.fn(),
    };
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
  });

  it('persists enable/disable toggle in localStorage and defaults to disabled', () => {
    expect(isPaEnabled()).toBe(false);
    expect(announceSeatReady({ playerName: 'Phil Ivey', tableNumber: 4, gameLabel: 'NLH', stakes: '2/5' })).toBe(false);
    expect(spoken).toHaveLength(0);

    expect(setPaEnabled(true)).toBe(true);
    expect(isPaEnabled()).toBe(true);
    expect(togglePaEnabled()).toBe(false);
    expect(isPaEnabled()).toBe(false);
    expect(togglePaEnabled()).toBe(true);
    expect(isPaEnabled()).toBe(true);
  });

  it('plays seat-call chime and invokes Web Speech TTS when enabled (or forced)', () => {
    setPaEnabled(true);
    const ok = announceSeatReady({
      playerName: 'Daniel Negreanu',
      tableNumber: 7,
      gameLabel: 'NLH',
      stakes: '5/10',
    });
    expect(ok).toBe(true);
    expect(audioStarts).toBeGreaterThan(0);
    expect(cancelCalls).toBe(1);
    expect(spoken).toHaveLength(1);
    expect(spoken[0].text).toContain('Daniel Negreanu');
    expect(spoken[0].text).toContain('Table 7');
    expect(spoken[0].text).toContain('NLH 5/10');

    expect(announceCustom('Floor To Table 3', { force: true })).toBe(true);
    expect(spoken).toHaveLength(2);
    expect(spoken[1].text).toBe('Floor To Table 3');
  });

  it('falls back safely without throwing when speechSynthesis is unavailable', () => {
    setPaEnabled(true);
    delete globalThis.window.speechSynthesis;
    expect(announceSeatReady({ playerName: 'Alex', tableNumber: 1 })).toBe(false);
    expect(announceCustom('')).toBe(false);
  });
});

// ─── 2. Floor Heatmap Bar (FloorHeatmapBar.jsx) ───

describe('Wave A — Floor Map Heatmap Helper (getTableHeatmapStyle)', () => {
  it('defines all 5 heatmap modes in HEATMAP_MODES', () => {
    expect(HEATMAP_MODES.map((m) => m.id)).toEqual([
      'normal',
      'open_seats',
      'low_time',
      'floor_calls',
      'utilization',
    ]);
  });

  it('normal mode returns inactive neutral style', () => {
    const s = getTableHeatmapStyle('normal', { status: 'in_use', occupiedSeats: 5, maxSeats: 9 });
    expect(s.active).toBe(false);
    expect(s.tier).toBe('normal');
    expect(s.borderColor).toBeNull();
  });

  it('open_seats mode highlights open tables in emerald and dims full/maintenance tables', () => {
    const open = getTableHeatmapStyle('open_seats', { status: 'in_use', occupiedSeats: 6, maxSeats: 9 });
    expect(open.active).toBe(true);
    expect(open.borderColor).toBe('#1054AE');
    expect(open.badgeText).toBe('3 Open');
    expect(open.opacity).toBe(1);

    const full = getTableHeatmapStyle('open_seats', { status: 'in_use', occupiedSeats: 9, maxSeats: 9 });
    expect(full.tier).toBe('full');
    expect(full.opacity).toBeLessThan(1);

    const maint = getTableHeatmapStyle('open_seats', { status: 'maintenance', occupiedSeats: 0, maxSeats: 9 });
    expect(maint.tier).toBe('maintenance');
    expect(maint.badgeText).toBe('Maintenance');
  });

  it('low_time mode flags tables with seated low-time players in red and dims clear tables', () => {
    const alert = getTableHeatmapStyle('low_time', { lowTimeCount: 2 });
    expect(alert.borderColor).toBe('#EF4444');
    expect(alert.tier).toBe('low_time');
    expect(alert.badgeText).toBe('2 Low Time');

    const clear = getTableHeatmapStyle('low_time', { lowTimeCount: 0 });
    expect(clear.tier).toBe('clear');
    expect(clear.opacity).toBeLessThan(1);
  });

  it('floor_calls mode flags active pending floor calls in red with singular/plural badge', () => {
    const one = getTableHeatmapStyle('floor_calls', { floorCallCount: 1 });
    expect(one.borderColor).toBe('#EF4444');
    expect(one.badgeText).toBe('1 Floor Call');

    const many = getTableHeatmapStyle('floor_calls', { floorCallCount: 3 });
    expect(many.badgeText).toBe('3 Floor Calls');

    const clear = getTableHeatmapStyle('floor_calls', { floorCallCount: 0 });
    expect(clear.tier).toBe('clear');
    expect(clear.opacity).toBeLessThan(1);
  });

  it('utilization mode classifies Full, Active, Short-Handed, and Idle accurately', () => {
    expect(getTableHeatmapStyle('utilization', { status: 'in_use', occupiedSeats: 9, maxSeats: 9 }).tier).toBe('full');
    expect(getTableHeatmapStyle('utilization', { status: 'in_use', occupiedSeats: 7, maxSeats: 9 }).tier).toBe('active');
    expect(getTableHeatmapStyle('utilization', { status: 'in_use', occupiedSeats: 3, maxSeats: 9 }).tier).toBe('short_handed');
    expect(getTableHeatmapStyle('utilization', { status: 'available', occupiedSeats: 0, maxSeats: 9 }).tier).toBe('idle');
  });
});

// ─── 3. Cage Compliance Drawer Helpers (CageComplianceDrawer.jsx) ───

describe('Wave A — Cage Compliance & Denomination Helpers', () => {
  it('calculateDenominationTotal sums chips and cash bills accurately and ignores invalid counts', () => {
    expect(calculateDenominationTotal({
      chip_1: 10,
      chip_5: 20,
      chip_25: 4,
      chip_100: 5,
      chip_500: 1,
      chip_1000: 2,
      chip_5000: 1,
    })).toBe(8210);

    expect(calculateDenominationTotal({
      bill_1: 5,
      bill_20: 10,
      bill_100: 3,
      chip_25: -4,
      chip_100: 'bad',
    })).toBe(505);

    expect(calculateDenominationTotal({ 1: 4, 5: 2, 25: 3 })).toBe(89);
    expect(calculateDenominationTotal(null)).toBe(0);
  });

  it('classifyTitle31Tier enforces exact Watch ($2,000), MTL ($3,000), and CTR (over $10,000) boundaries per side', () => {
    // 31 CFR 1021.311 / 1021.313: cash in and cash out are judged separately,
    // and a CTR is MORE than $10,000 (corrected 2026-12-11).
    expect(classifyTitle31Tier(1000, 999.99)).toBe('none');
    expect(classifyTitle31Tier(1500, 500)).toBe('none');
    expect(classifyTitle31Tier(2000, 0)).toBe('watch');
    expect(classifyTitle31Tier(2999, 0)).toBe('watch');
    expect(classifyTitle31Tier(3000, 0)).toBe('mtl');
    expect(classifyTitle31Tier(1500, 1500)).toBe('none');
    expect(classifyTitle31Tier(9999, 0)).toBe('mtl');
    expect(classifyTitle31Tier(10000, 0)).toBe('mtl');
    expect(classifyTitle31Tier(10000.01, 0)).toBe('ctr');
    expect(classifyTitle31Tier(0, 10000.01)).toBe('ctr');
    expect(classifyTitle31Tier(6000, 4000)).toBe('mtl');
  });
});

// ─── 4. Behavioral API Tests (Title 31, Player Boxes, Auto-Comp on Stop) ───

describe('Wave A — Behavioral API Handlers (Title 31, Player Vault, Auto-Comp Stop)', () => {
  beforeEach(() => {
    mockState.staff = { id: 'staff-1', venue_id: 77, role: 'cashier', display_name: 'Morgan Cage' };
    mockState.fromImpl = null;
  });

  it('GET /api/cashier/title31 aggregates cash-in/cash-out per player, excludes non-cash/voids, and blocks cross-venue', async () => {
    const { default: handler } = await import('../../pages/api/cashier/title31.js');

    // Cross-venue blocked with 403
    const cross = makeReqRes({ method: 'GET', query: { venue_id: '999' } });
    await handler(cross.req, cross.res);
    expect(cross.res.statusCode).toBe(403);
    expect(cross.res.headers['cache-control']).toBe('private, no-store');

    mockState.fromImpl = (table) => {
      if (table === 'commander_cash_transactions') {
        return makeQueryChain({
          data: [
            { id: '1', player_id: 'p1', player_name: 'High Roller', type: 'buy_in', amount: 10500, payment_method: 'cash', voided_at: null, created_at: '2026-12-02T19:00:00Z' },
            { id: '2', player_id: 'p1', player_name: 'High Roller', type: 'cash_out', amount: 4000, payment_method: 'cash', voided_at: null, created_at: '2026-12-02T20:00:00Z' },
            { id: '3', player_id: 'p2', player_name: 'Mid Stakes', type: 'buy_in', amount: 3200, payment_method: 'cash', voided_at: null, created_at: '2026-12-02T19:30:00Z' },
            { id: '4', player_id: 'p3', player_name: 'Card Buyer', type: 'buy_in', amount: 15000, payment_method: 'card', voided_at: null, created_at: '2026-12-02T19:45:00Z' },
            { id: '5', player_id: 'p4', player_name: 'Watch Player', type: 'buy_in', amount: 2200, payment_method: 'cash', voided_at: null, created_at: '2026-12-02T18:00:00Z' },
          ],
          error: null,
        });
      }
      return makeQueryChain({ data: [], error: null });
    };

    const ok = makeReqRes({ method: 'GET', query: { venue_id: '77', date: '2026-12-02' } });
    await handler(ok.req, ok.res);
    expect(ok.res.statusCode).toBe(200);
    expect(ok.res.body.success).toBe(true);
    expect(ok.res.body.data.business_date).toBe('2026-12-02');
    expect(ok.res.body.data.ctr_count).toBe(1);
    expect(ok.res.body.data.mtl_count).toBe(1);
    expect(ok.res.body.data.watch_count).toBe(1);
    expect(ok.res.body.data.players).toHaveLength(3);
    expect(ok.res.body.data.players[0]).toMatchObject({
      player_name: 'High Roller',
      cash_in: 10500,
      cash_out: 4000,
      total_cash: 14500,
      tier: 'ctr',
    });
  });

  it('POST /api/cashier/player-boxes enforces deposit, overdraft guard, immutable history, and activity log', async () => {
    const { default: handler } = await import('../../pages/api/cashier/player-boxes.js');
    let storedBoxes = [];
    let activityLogs = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_venue_settings') {
        return makeQueryChain(() => ({ data: { desk_customization: { tc_config: { player_boxes: storedBoxes } } }, error: null }));
      }
      if (table === 'commander_staff') {
        return makeQueryChain({
          data: { id: 'mgr-2', venue_id: 77, role: 'manager', is_active: true, display_name: 'Floor Boss' },
          error: null,
        });
      }
      if (table === 'commander_activity_log') {
        return makeQueryChain((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) activityLogs.push(ins[1]);
          return { data: { id: 'log-1' }, error: null };
        });
      }
      return makeQueryChain({ data: null, error: null });
    };
    // The boxes are written through fn_commander_desk_patch (2026-12-10, lane
    // CMD-RPC): only tc_config.player_boxes, under the row lock.
    mockState.rpcImpl = (name, args) => {
      if (name === 'fn_verify_staff_pin') {
        return { data: args?.p_pin === '2222' ? 'mgr-2' : null, error: null };
      }
      if (name !== 'fn_commander_desk_patch') return { data: null, error: null };
      expect(args.p_path).toEqual(['tc_config', 'player_boxes']);
      storedBoxes = args.p_value;
      return { data: { ok: true, updated_at: new Date().toISOString() }, error: null };
    };

    // Deposit $5,000 into Box #12 (two-person dual custody: cashier + distinct manager PIN)
    const dep = makeReqRes({
      method: 'POST',
      body: { venue_id: 77, action: 'deposit', box_number: '12', player_name: 'Doyle Brunson', amount: 5000, note: '5x $1000', manager_pin: '2222' },
    });
    await handler(dep.req, dep.res);
    expect(dep.res.statusCode).toBe(200);
    expect(dep.res.body.data.total_vault_balance).toBe(5000);
    expect(dep.res.body.data.box.history).toHaveLength(1);
    expect(activityLogs).toHaveLength(1);

    // Overdraft attempt ($6,000 > $5,000) returns 400 Insufficient Box Balance
    const overdraft = makeReqRes({
      method: 'POST',
      body: { venue_id: 77, action: 'withdraw', identity_confirmed: true, box_number: '12', amount: 6000, manager_pin: '2222' },
    });
    await handler(overdraft.req, overdraft.res);
    expect(overdraft.res.statusCode).toBe(400);
    expect(overdraft.res.body.error).toBe('Insufficient Box Balance');

    // Valid withdrawal ($2,000) updates balance to $3,000 and appends history
    const wd = makeReqRes({
      method: 'POST',
      body: { venue_id: 77, action: 'withdraw', identity_confirmed: true, box_number: '12', amount: 2000, note: 'Cash Game Buy-In', manager_pin: '2222' },
    });
    await handler(wd.req, wd.res);
    expect(wd.res.statusCode).toBe(200);
    expect(wd.res.body.data.box.balance).toBe(3000);
    expect(wd.res.body.data.box.history).toHaveLength(2);
    expect(wd.res.body.data.total_vault_balance).toBe(3000);
    mockState.rpcImpl = null;
  });

  it('POST /api/time-billing/sessions/[id]/stop awards idempotent auto-comps when auto_comp_rate > 0', async () => {
    // A member's comps live on commander_members / commander_member_comp_log.
    // The old path upserted the member id into commander_comp_balances, whose
    // player_id is a profiles foreign key, so every member award was dropped
    // (QA sweep C-2, 2026-12-07). The award now goes through
    // commander_txn_award_comp with an idempotency key per session.
    const { default: handler } = await import('../../pages/api/time-billing/sessions/[id]/stop.js');
    const twoHoursAgo = new Date(Date.now() - 120 * 60000).toISOString();
    const rpcCalls = [];
    const seenKeys = new Set();
    let profileTableWrites = 0;

    mockState.rpcImpl = (name, args) => {
      rpcCalls.push({ name, args });
      const replayed = seenKeys.has(args.p_idempotency_key);
      seenKeys.add(args.p_idempotency_key);
      return { data: { replayed, member: { comp_balance: replayed ? 15 : 15 } }, error: null };
    };
    mockState.fromImpl = (table) => {
      if (table === 'commander_table_sessions') {
        return makeQueryChain((calls) => {
          const upd = calls.find((c) => c[0] === 'update');
          if (upd) {
            return { data: { id: 'sess-comp-1', venue_id: 77, member_id: 'mem-7', ...upd[1] }, error: null };
          }
          return {
            data: {
              id: 'sess-comp-1',
              venue_id: 77,
              member_id: 'mem-7',
              player_name: 'Auto Comp Player',
              status: 'active',
              started_at: twoHoursAgo,
              total_paused_minutes: 0,
              paused_at: null,
              rate_per_hour: 12,
            },
            error: null,
          };
        });
      }
      if (table === 'commander_venue_settings') {
        return makeQueryChain({ data: { time_billing_rate: 12, auto_comp_rate: 2.5 }, error: null });
      }
      if (table === 'commander_comp_balances' || table === 'commander_comp_transactions') {
        profileTableWrites += 1;
      }
      return makeQueryChain({ data: null, error: null });
    };

    const call1 = makeReqRes({ method: 'POST', query: { id: 'sess-comp-1' } });
    await handler(call1.req, call1.res);
    expect(call1.res.statusCode).toBe(200);
    expect(call1.res.body.data.auto_comp_awarded).toBe(5);
    // The stop also asks for the loyalty session bonus (2026-12-14); exactly one comp award.
    const compCalls = rpcCalls.filter((c) => c.name === 'commander_txn_award_comp');
    expect(compCalls).toHaveLength(1);
    expect(rpcCalls.filter((c) => c.name === 'commander_reward_session_bonus')).toHaveLength(1);
    expect(compCalls[0].args).toMatchObject({
      p_member_id: 'mem-7', p_venue_id: 77, p_comp_delta: 5, p_earned_delta: 5,
      p_type: 'auto_hourly', p_idempotency_key: 'auto-comp:sess-comp-1',
    });
    expect(profileTableWrites).toBe(0);

    // Second invocation replays the same key -> never double-awards
    const call2 = makeReqRes({ method: 'POST', query: { id: 'sess-comp-1' } });
    await handler(call2.req, call2.res);
    expect(call2.res.statusCode).toBe(200);
    expect(call2.res.body.data.auto_comp_awarded).toBe(0);
    mockState.rpcImpl = null;
  }, 15000);
});

// ─── 5. API Security & Contract Structural Assertions ───

describe('Wave A — API Security & Contract Laws', () => {
  const routes = [
    { file: 'pages/api/waitlist/reorder.js', guard: /\bguardStaff\b/, rateLimit: /LIMITS\.write/ },
    { file: 'pages/api/dealers/push-string.js', guard: /\bguardStaff\b/, rateLimit: /LIMITS\.write/ },
    { file: 'pages/api/cashier/title31.js', guard: /\bguardStaff\b/, rateLimit: /LIMITS\.read/ },
    { file: 'pages/api/cashier/player-boxes.js', guard: /\bguardStaff\b/, rateLimit: /LIMITS\.write/ },
    { file: 'pages/api/time-billing/sessions/[id]/stop.js', guard: /\bguardWriteStaff\b/, rateLimit: /LIMITS\.write/ },
    { file: 'pages/api/waitlist/seat.js', guard: /\bguardWriteStaff\b/, rateLimit: /LIMITS\.write/ },
  ];

  for (const { file, guard, rateLimit } of routes) {
    it(`${file} enforces auth guard, denyCrossVenue, Cache-Control: private, no-store, and rate limiting`, () => {
      const src = read(file);
      expect(src, `${file} missing auth guard`).toMatch(guard);
      expect(src, `${file} missing denyCrossVenue`).toMatch(/\bdenyCrossVenue\s*\(/);
      expect(src, `${file} missing Cache-Control private, no-store`).toMatch(/Cache-Control['"]\s*,\s*['"]private, no-store['"]/);
      expect(src, `${file} missing applyRateLimit`).toMatch(/\bapplyRateLimit\s*\(/);
      expect(src, `${file} missing rate limit bucket`).toMatch(rateLimit);
    });
  }

  it('pages/api/settings.js registers dual_custody_threshold and player_boxes in EXTENDED_CONFIG_KEYS', () => {
    const src = read('pages/api/settings.js');
    expect(src).toMatch(/'dual_custody_threshold'/);
    expect(src).toMatch(/'player_boxes'/);
    expect(src).toMatch(/threshold < 0 \|\| threshold > 100000/);
  });
});

// ─── 6. Lazy-Loading & First-Load JS Budget Assertions ───

describe('Wave A — Heavy Panel Lazy-Loading via next/dynamic({ ssr: false })', () => {
  it('pages/commander/waitlist/desk.js lazy-loads DeskPowerPanel with ssr: false', () => {
    const src = read('pages/commander/waitlist/desk.js');
    expect(src).toMatch(/const DeskPowerPanel = dynamic\([\s\S]*?ssr:\s*false/);
  });

  it('pages/commander/cashier.js lazy-loads CageComplianceDrawer with ssr: false and enforces Dual-Custody', () => {
    const src = read('pages/commander/cashier.js');
    expect(src).toMatch(/const CageComplianceDrawer = dynamic\([\s\S]*?ssr:\s*false/);
    expect(read('src/components/commander/cashier/CashierToolsPanel.jsx')).toContain('Cage Tools & Title 31');
    expect(read('src/components/commander/cashier/useCashierPricing.js')).toMatch(/dual_custody_threshold/);
    expect(src).toMatch(/requiresManagerDualCustody/);
  });

  it('pages/commander/floor.js uses compact view filters backed by getTableHeatmapStyle', () => {
    const src = read('pages/commander/floor.js');
    expect(src).toContain('getTableHeatmapStyle');
    expect(src).toContain("label: 'Open Seats'");
    expect(src).toContain('Floor Calls');
  });

  it('pages/commander/dealer-rotation.js lazy-loads PushStringPanel with ssr: false', () => {
    const src = read('pages/commander/dealer-rotation.js');
    expect(src).toMatch(/const PushStringPanel = dynamic\([\s\S]*?ssr:\s*false/);
  });
});
