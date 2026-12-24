/**
 * Club Commander Free Rolls Phase 4 Law & Unit Suite
 *
 * Covers:
 *  1. Open-session live accrual & strict [qualification_start, qualification_end] window clamping
 *  2. Exact off-peak interval intersection (weekday, late-night, custom HH:MM-HH:MM, midnight wrap)
 *  3. Anti-stalling meal-break grace & excess pause deduction math
 *  4. Ghost-clock session integrity cross-check against occupied table tablets & auto-closed timeouts
 *  5. Database-backed runFreerollQualificationSync (RPC primary + paginated fallback, approved hour disputes,
 *     fail-closed self-exclusion & sister-venue checks, excluded row cleanup, schema fallback)
 *  6. Idempotent spawnNextRecurringFreeroll across daily/weekly/biweekly/monthly/quarterly cadences
 *  7. Single-use jti signed dual Confirm/Decline RSVP links, replay protection nonces, and
 *     multi-channel SMS (TCPA quiet hours, destination guard, suppression, opt-out) + Email delivery
 *  8. POST /api/freerolls/[id]/sync and GET/POST /api/cron/freeroll-automation route execution
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const routeMockState = vi.hoisted(() => ({
  staff: { id: 'staff-mgr-1', venue_id: 11, role: 'manager' },
  supabaseClient: null,
  excludedByVenue: new Map(),
  exclusionThrows: false,
  sisterAuthResult: { authorized: [12], rejected: [] },
  sisterThrows: false,
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!routeMockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Auth Required' } });
      return null;
    }
    return routeMockState.staff;
  },
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  LIMITS: { write: {}, read: {} },
  applyRateLimit: () => true,
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: () => {},
}));

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (...args) => routeMockState.supabaseClient.from(...args),
    rpc: (...args) =>
      typeof routeMockState.supabaseClient?.rpc === 'function'
        ? routeMockState.supabaseClient.rpc(...args)
        : Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'RPC not mocked' } }),
  }),
}));

vi.mock('../../src/lib/commander/selfExclusionGuard', async () => {
  const actual = await vi.importActual('../../src/lib/commander/selfExclusionGuard');
  return {
    ...actual,
    getExcludedPlayerIdsForVenue: async (_sb, venueId) => {
      if (routeMockState.exclusionThrows) {
        throw new Error('self-exclusion table unreachable');
      }
      return routeMockState.excludedByVenue.get(Number(venueId)) || [];
    },
  };
});

vi.mock('../../src/lib/commander/freerollSecurity', async () => {
  const actual = await vi.importActual('../../src/lib/commander/freerollSecurity');
  return {
    ...actual,
    verifySameOperatorSisterVenues: async () => {
      if (routeMockState.sisterThrows) {
        throw new Error('operator check unreachable');
      }
      return routeMockState.sisterAuthResult;
    },
  };
});

import {
  clampSessionInterval,
  computeOffPeakOverlapMinutes,
  computeNetQualifyingMinutes,
  computeSessionIntegrity,
  shiftTimestampByCadence,
  runFreerollQualificationSync,
  spawnNextRecurringFreeroll,
} from '../../src/lib/commander/freerollSyncEngine';
import {
  createSignedRsvpToken,
  verifySignedRsvpToken,
  createDualSignedRsvpLinks,
  consumeSignedRsvpNonce,
  isWithinSmsQuietHours,
  deliverFreerollNotifications,
} from '../../src/lib/commander/freerollDelivery';
import syncHandler from '../../pages/api/freerolls/[id]/sync';
import cronHandler from '../../pages/api/cron/freeroll-automation';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      this.headersSent = true;
      return this;
    },
  };
}

/**
 * Lightweight in-memory table store supporting select/eq/in/gte/lte/or/range/order/limit/insert/upsert/update/delete.
 */
function createInMemorySupabase(initialTables = {}, rpcHandlers = {}) {
  const tables = {};
  for (const [name, rows] of Object.entries(initialTables)) {
    tables[name] = rows.map((r) => ({ ...r }));
  }

  let autoIdCounter = 1;

  function applyFilters(rows, filters) {
    return rows.filter((row) =>
      filters.every((fn) => fn(row))
    );
  }

  return {
    tables,
    // A function call is a query builder too: rows can be ordered, cut and paged.
    rpc(fnName, params) {
      const known = Object.prototype.hasOwnProperty.call(rpcHandlers, fnName);
      const result = known
        ? rpcHandlers[fnName](params, tables)
        : { data: null, error: { code: 'PGRST202', message: `Function ${fnName} not found` } };
      let rows = Array.isArray(result.data) ? [...result.data] : result.data;
      const call = {
        gt(col, val) { rows = rows.filter((r) => String(r[col]) > String(val)); return call; },
        order(col) { if (Array.isArray(rows)) rows.sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1)); return call; },
        limit(n) { if (Array.isArray(rows)) rows = rows.slice(0, n); return call; },
        then(ok, bad) { return Promise.resolve({ ...result, data: rows }).then(ok, bad); },
      };
      return call;
    },
    from(tableName) {
      if (!tables[tableName]) tables[tableName] = [];
      let op = 'select';
      let payload = null;
      let upsertOpts = null;
      const filters = [];
      let rangeBounds = null;
      let limitCount = null;

      const execute = () => {
        const store = tables[tableName];

        if (op === 'insert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = items.map((item) => {
            if (tableName === 'commander_freeroll_rsvp_nonces') {
              const dup = store.find((r) => r.jti === item.jti);
              if (dup) {
                return { __dupError: true };
              }
            }
            const next = {
              id: item.id || `${tableName}-id-${autoIdCounter++}`,
              ...item,
            };
            store.push(next);
            return next;
          });
          if (inserted.some((r) => r.__dupError)) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            };
          }
          return { data: Array.isArray(payload) ? inserted : inserted, error: null };
        }

        if (op === 'upsert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const conflictCols = String(upsertOpts?.onConflict || 'id')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const upserted = items.map((item) => {
            const idx = store.findIndex((existing) =>
              conflictCols.every((col) => existing[col] !== undefined && existing[col] === item[col])
            );
            if (idx >= 0) {
              store[idx] = { ...store[idx], ...item };
              return store[idx];
            }
            const created = { id: item.id || `${tableName}-id-${autoIdCounter++}`, ...item };
            store.push(created);
            return created;
          });
          return { data: upserted, error: null };
        }

        if (op === 'update') {
          const matched = applyFilters(store, filters);
          for (const row of matched) {
            Object.assign(row, payload);
          }
          return { data: matched, error: null };
        }

        if (op === 'delete') {
          const matched = new Set(applyFilters(store, filters));
          tables[tableName] = store.filter((r) => !matched.has(r));
          return { data: Array.from(matched), error: null };
        }

        let result = applyFilters(store, filters);
        if (rangeBounds) {
          result = result.slice(rangeBounds[0], rangeBounds[1] + 1);
        } else if (limitCount !== null) {
          result = result.slice(0, limitCount);
        }
        return { data: result.map((r) => ({ ...r })), error: null };
      };

      const chain = {
        select() {
          return chain;
        },
        eq(col, val) {
          filters.push((r) => r[col] === val);
          return chain;
        },
        in(col, vals) {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return chain;
        },
        gte(col, val) {
          filters.push((r) => r[col] !== null && r[col] !== undefined && String(r[col]) >= String(val));
          return chain;
        },
        lte(col, val) {
          filters.push((r) => r[col] !== null && r[col] !== undefined && String(r[col]) <= String(val));
          return chain;
        },
        or() {
          // Clamping in JS performs exact interval filtering; keep all candidate venue rows for mock.
          return chain;
        },
        order() {
          return chain;
        },
        range(from, to) {
          rangeBounds = [from, to];
          return chain;
        },
        limit(n) {
          limitCount = n;
          return chain;
        },
        insert(v) {
          op = 'insert';
          payload = v;
          return chain;
        },
        upsert(v, opts) {
          op = 'upsert';
          payload = v;
          upsertOpts = opts;
          return chain;
        },
        update(v) {
          op = 'update';
          payload = v;
          return chain;
        },
        delete() {
          op = 'delete';
          return chain;
        },
        async maybeSingle() {
          const res = execute();
          if (res.error) return res;
          const arr = Array.isArray(res.data) ? res.data : [res.data].filter(Boolean);
          return { data: arr[0] || null, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve(execute()).then(resolve, reject);
        },
      };

      return chain;
    },
  };
}

describe('Phase 4 Sync Math, Ghost-Clock Integrity & Recurring Cadence Helpers', () => {
  it('clamps closed and currently seated open sessions strictly to [qualification_start, qualification_end]', () => {
    // 1. Open seated session accrues up to min(asOfMs, windowEndMs)
    const openActive = clampSessionInterval(
      {
        check_in_at: '2026-12-14T14:00:00Z',
        check_out_at: null,
        status: 'active',
      },
      {
        windowStartIso: '2026-12-14T12:00:00Z',
        windowEndIso: '2026-12-14T20:00:00Z',
        asOfIso: '2026-12-14T17:30:00Z',
      }
    );
    expect(openActive.isOpenSession).toBe(true);
    expect(openActive.clampedMinutes).toBe(210); // 3.5 hours

    // Open session still open past qualification_end stops accruing at qualification_end
    const openPastCutoff = clampSessionInterval(
      {
        check_in_at: '2026-12-14T19:50:00Z',
        check_out_at: null,
        status: 'seated',
      },
      {
        windowStartIso: '2026-12-14T12:00:00Z',
        windowEndIso: '2026-12-14T20:00:00Z',
        asOfIso: '2026-12-15T02:00:00Z',
      }
    );
    expect(openPastCutoff.clampedMinutes).toBe(10);

    // 2. Closed session checking in 10m before cutoff and playing 6h past cutoff earns only 10m
    const straddleEnd = clampSessionInterval(
      {
        check_in_at: '2026-12-14T19:50:00Z',
        check_out_at: '2026-12-15T01:50:00Z',
      },
      {
        windowStartIso: '2026-12-14T00:00:00Z',
        windowEndIso: '2026-12-14T20:00:00Z',
      }
    );
    expect(straddleEnd.isOpenSession).toBe(false);
    expect(straddleEnd.clampedMinutes).toBe(10);

    // 3. Closed session checking in 30m before qualification_start and playing 6h inside earns 360m
    const straddleStart = clampSessionInterval(
      {
        check_in_at: '2026-12-14T09:30:00Z',
        check_out_at: '2026-12-14T16:00:00Z',
      },
      {
        windowStartIso: '2026-12-14T10:00:00Z',
        windowEndIso: '2026-12-14T22:00:00Z',
      }
    );
    expect(straddleStart.clampedMinutes).toBe(360);

    // 4. Proportional scaling when explicit total_time_minutes < rawSpanMinutes on closed session
    const scaled = clampSessionInterval(
      {
        check_in_at: '2026-12-14T10:00:00Z',
        check_out_at: '2026-12-14T14:00:00Z', // 240m raw span
        total_time_minutes: 180, // 0.75 active ratio
        metadata: { total_paused_minutes: 60 },
      },
      {
        windowStartIso: '2026-12-14T12:00:00Z',
        windowEndIso: '2026-12-14T16:00:00Z', // 120m inside window
      }
    );
    expect(scaled.clampedMinutes).toBe(90); // 120 * 0.75
    expect(scaled.pausedMinutes).toBe(30); // 60 * 0.5

    // 5. Cancelled / void / rejected sessions earn 0 minutes
    expect(
      clampSessionInterval(
        { check_in_at: '2026-12-14T10:00:00Z', check_out_at: null, status: 'cancelled' },
        { asOfIso: '2026-12-14T14:00:00Z' }
      ).clampedMinutes
    ).toBe(0);
  });

  it('computes exact off-peak interval intersection instead of point-in-time check_in_at', () => {
    // Monday 2026-12-14 09:00-12:00 in New York against Mon-Thu 10:00 AM - 4:00 PM -> 120m overlap
    expect(
      computeOffPeakOverlapMinutes(
        '2026-12-14T14:00:00Z',
        '2026-12-14T17:00:00Z',
        'Mon-Thu 10:00 AM - 4:00 PM',
        'America/New_York'
      )
    ).toBe(120);

    // Monday 15:55-22:00 -> only 5m inside off-peak
    expect(
      computeOffPeakOverlapMinutes(
        '2026-12-14T20:55:00Z',
        '2026-12-15T03:00:00Z',
        'Mon-Thu 10AM-4PM',
        'America/New_York'
      )
    ).toBe(5);

    // Custom 24h HH:MM-HH:MM schedule on Friday (2026-12-18)
    expect(
      computeOffPeakOverlapMinutes(
        '2026-12-18T13:00:00Z',
        '2026-12-18T17:00:00Z',
        'Mon-Fri 08:30-11:15',
        'America/New_York'
      )
    ).toBe(165);

    // Late night & overnight wraparound custom schedule
    expect(
      computeOffPeakOverlapMinutes(
        '2026-12-14T05:30:00Z',
        '2026-12-14T08:00:00Z',
        'Late Night 1AM-6AM',
        'America/New_York'
      )
    ).toBe(120);

    expect(
      computeOffPeakOverlapMinutes(
        '2026-12-15T04:00:00Z',
        '2026-12-15T06:30:00Z',
        'Daily 22:00-02:00',
        'America/New_York'
      )
    ).toBe(150);
  });

  it('grants meal_break_grace_minutes and deducts only excess paused time', () => {
    const withinGrace = computeNetQualifyingMinutes({
      clampedMinutes: 240,
      pausedMinutes: 25,
      antiStallingConfig: { meal_break_grace_minutes: 30, deduct_excess_pause: true },
    });
    expect(withinGrace.netMinutes).toBe(240);
    expect(withinGrace.deductedPauseMinutes).toBe(0);

    const excessPause = computeNetQualifyingMinutes({
      clampedMinutes: 240,
      pausedMinutes: 75,
      antiStallingConfig: { meal_break_grace_minutes: 30, deduct_excess_pause: true },
    });
    expect(excessPause.deductedPauseMinutes).toBe(45);
    expect(excessPause.netMinutes).toBe(195);

    const disabled = computeNetQualifyingMinutes({
      clampedMinutes: 240,
      pausedMinutes: 90,
      antiStallingConfig: { deduct_excess_pause: false },
    });
    expect(disabled.netMinutes).toBe(240);
    expect(disabled.deductedPauseMinutes).toBe(0);
  });

  it('scores ghost-clock session integrity across tablet heartbeats, auto-timeouts, away ratio & micro-sessions', () => {
    const clean = computeSessionIntegrity({
      sessions: [{ player_id: 'p-1', is_open_session: true, clamped_minutes: 180, paused_minutes: 15 }],
      activeTabletPlayerIds: new Set(['p-1']),
    });
    expect(clean.integrityScore).toBe(100);
    expect(clean.integrityFlags).toEqual([]);

    const flagged = computeSessionIntegrity({
      sessions: [
        { player_id: 'p-ghost', is_open_session: true, clamped_minutes: 120, paused_minutes: 80 },
        { player_id: 'p-ghost', is_open_session: false, auto_closed: true, clamped_minutes: 60, paused_minutes: 20 },
        { player_id: 'p-ghost', clamped_minutes: 5 },
        { player_id: 'p-ghost', clamped_minutes: 6 },
        { player_id: 'p-ghost', clamped_minutes: 7 },
        { player_id: 'p-ghost', clamped_minutes: 8 },
      ],
      activeTabletPlayerIds: new Set(['p-other']),
    });
    expect(flagged.integrityScore).toBeLessThan(40);
    expect(flagged.integrityFlags).toEqual(
      expect.arrayContaining([
        'auto_timeout_checkout',
        'open_session_missing_tablet_heartbeat',
        'excess_away_pause',
        'micro_session_pattern',
      ])
    );
  });

  it('shifts qualification windows accurately across daily, weekly, biweekly, monthly, and quarterly cadences', () => {
    expect(shiftTimestampByCadence('2026-12-14T18:00:00.000Z', 'daily')).toBe('2026-12-15T18:00:00.000Z');
    expect(shiftTimestampByCadence('2026-12-14T18:00:00.000Z', 'weekly')).toBe('2026-12-21T18:00:00.000Z');
    expect(shiftTimestampByCadence('2026-12-14T18:00:00.000Z', 'biweekly')).toBe('2026-12-28T18:00:00.000Z');
    // End-of-month clamping: Jan 31 + 1 month -> Feb 28 (2027 non-leap)
    expect(shiftTimestampByCadence('2027-01-31T18:00:00.000Z', 'monthly')).toBe('2027-02-28T18:00:00.000Z');
    // Quarterly: Nov 30 + 3 months -> Feb 28
    expect(shiftTimestampByCadence('2026-11-30T18:00:00.000Z', 'quarterly')).toBe('2027-02-28T18:00:00.000Z');
  });
});

describe('Phase 4 Database Sync Engine, Sync API Route & Recurring Auto-Rollover', () => {
  const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevCronSecret = process.env.CRON_SECRET;
  const prevRsvpSecret = process.env.FREEROLL_RSVP_SIGNING_SECRET;

  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.CRON_SECRET = 'test-phase4-cron-secret';
    process.env.FREEROLL_RSVP_SIGNING_SECRET = 'test-phase4-rsvp-hmac-secret';
    routeMockState.staff = { id: 'staff-mgr-1', venue_id: 11, role: 'manager' };
    routeMockState.excludedByVenue = new Map();
    routeMockState.exclusionThrows = false;
    routeMockState.sisterAuthResult = { authorized: [12], rejected: [] };
    routeMockState.sisterThrows = false;
  });

  afterEach(() => {
    if (prevServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    if (prevRsvpSecret === undefined) delete process.env.FREEROLL_RSVP_SIGNING_SECRET;
    else process.env.FREEROLL_RSVP_SIGNING_SECRET = prevRsvpSecret;
  });

  it('syncs open + clamped sessions via fallback, credits approved hour disputes, flags ghost clocks, removes excluded rows, and stamps last_full_sync_at', async () => {
    const freeroll = {
      id: '11111111-1111-4111-8111-111111111111',
      venue_id: 11,
      name: 'Sunday $5,000 Grinder Freeroll',
      qualification_type: 'cash_hours',
      qualification_threshold: 10,
      qualification_start: '2026-12-14T10:00:00Z',
      qualification_end: '2026-12-14T22:00:00Z',
      prize_pool: 5000,
      max_qualifiers: 50,
      status: 'qualifying',
      settings: {
        off_peak_multiplier: 1.5,
        off_peak_schedule: 'Mon-Thu 10:00 AM - 4:00 PM',
        progressive_pool: { enabled: true, rate_per_hour: 5, cap: 2000 },
        anti_stalling: {
          meal_break_grace_minutes: 30,
          deduct_excess_pause: true,
          ghost_clock_tablet_crosscheck: true,
        },
      },
    };

    // Mark p-excluded as self-excluded to verify both candidate blocking AND existing row deletion
    routeMockState.excludedByVenue.set(11, ['p-excluded']);

    const sb = createInMemorySupabase({
      commander_freerolls: [freeroll],
      commander_freeroll_qualifications: [
        {
          id: 'qual-old-ex',
          freeroll_id: freeroll.id,
          player_id: 'p-excluded',
          player_name: 'Banned Player',
          is_qualified: true,
        },
      ],
      commander_player_sessions: [
        // p-1: checked in 30m before window (09:30), still open at asOf (18:30) -> 8.5h clamped, 75m paused -> 45m deducted -> 7.75h net + 180m approved dispute (+3.0h) = 10.8h -> QUALIFIED!
        {
          id: 's-1',
          venue_id: 11,
          player_id: 'p-1',
          player_name: 'Alice Grinder',
          status: 'active',
          check_in_at: '2026-12-14T09:30:00Z',
          check_out_at: null,
          metadata: { stakes: '2/5', total_paused_minutes: 75, table_number: 4 },
        },
        // p-2: open session NOT present in commander_table_seats -> ghost-clock flag
        {
          id: 's-2',
          venue_id: 11,
          player_id: 'p-2',
          player_name: 'Bob Ghost',
          status: 'active',
          check_in_at: '2026-12-14T14:00:00Z',
          check_out_at: null,
          metadata: { stakes: '1/2', total_paused_minutes: 0, table_number: 2 },
        },
        // p-excluded: blocked by self-exclusion
        {
          id: 's-ex',
          venue_id: 11,
          player_id: 'p-excluded',
          player_name: 'Banned Player',
          status: 'completed',
          check_in_at: '2026-12-14T10:00:00Z',
          check_out_at: '2026-12-14T21:00:00Z',
        },
      ],
      commander_table_seats: [
        { venue_id: 11, table_number: 4, seat_number: 1, status: 'occupied', player_id: 'p-1', player_name: 'Alice Grinder' },
      ],
      commander_freeroll_hour_disputes: [
        {
          id: 'disp-1',
          venue_id: 11,
          freeroll_id: freeroll.id,
          player_id: 'p-1',
          player_name: 'Alice Grinder',
          status: 'approved',
          claimed_minutes: 180,
          approved_minutes: 180,
        },
      ],
      profiles: [],
      commander_notifications: [],
    });

    const summary = await runFreerollQualificationSync(sb, freeroll, {
      asOfIso: '2026-12-14T18:30:00Z',
    });

    expect(summary.synced_count).toBe(2);
    expect(summary.qualified_count).toBe(1);
    expect(summary.excluded_blocked_count).toBe(1);
    expect(summary.removed_excluded_count).toBe(1);
    expect(summary.progressive_pool_accrued).toBeGreaterThan(0);

    const quals = sb.tables.commander_freeroll_qualifications;
    expect(quals.find((q) => q.player_id === 'p-excluded')).toBeUndefined();

    const alice = quals.find((q) => q.player_id === 'p-1');
    expect(alice).toBeTruthy();
    expect(alice.is_qualified).toBe(true);
    expect(alice.dispute_adjusted_minutes).toBe(180);
    // 510m clamped (10:00..18:30) - (75 * (510/540) - 30 = 40.83m deducted) = 469.17m + 180m dispute = 649.17m -> 10.8h
    expect(alice.hours_logged).toBe(10.8);
    expect(alice.integrity_flags).not.toContain('open_session_missing_tablet_heartbeat');
    expect(alice.session_breakdown[0]).toMatchObject({
      is_open_session: true,
      clamped_minutes: 510,
      off_peak_minutes: 150, // on the room's clock (Chicago): 4:00 AM..12:30 PM, off-peak from 10:00
    });

    const bob = quals.find((q) => q.player_id === 'p-2');
    expect(bob).toBeTruthy();
    expect(bob.is_qualified).toBe(false);
    expect(bob.integrity_flags).toContain('open_session_missing_tablet_heartbeat');
    expect(bob.integrity_score).toBe(75);

    expect(sb.tables.commander_freerolls[0].last_full_sync_at).toBe('2026-12-14T18:30:00Z');
  });

  it('prefers commander_freeroll_aggregate_sessions RPC when available and enforces 503 fail-closed on POST /api/freerolls/[id]/sync', async () => {
    const freeroll = {
      id: '22222222-2222-4222-8222-222222222222',
      venue_id: 11,
      name: 'RPC Powered Freeroll',
      qualification_type: 'cash_hours',
      qualification_threshold: 5,
      qualification_start: '2026-12-14T10:00:00Z',
      qualification_end: '2026-12-14T22:00:00Z',
      prize_pool: 2000,
      status: 'qualifying',
      settings: { sister_venues: { enabled: true, venue_ids: [12] } },
    };

    let rpcCalled = false;
    const sb = createInMemorySupabase(
      {
        commander_freerolls: [freeroll],
        commander_freeroll_qualifications: [],
        profiles: [],
      },
      {
        commander_freeroll_aggregate_sessions: (params) => {
          rpcCalled = true;
          expect(params.p_venue_ids).toEqual([11, 12]);
          return {
            data: [
              {
                session_id: 'rpc-s1',
                venue_id: 12,
                player_id: 'p-rpc-1',
                player_name: 'Sister Venue Grinder',
                check_in_at: '2026-12-14T11:00:00Z',
                check_out_at: '2026-12-14T17:00:00Z',
                effective_start: '2026-12-14T11:00:00Z',
                effective_end: '2026-12-14T17:00:00Z',
                clamped_minutes: 360,
                paused_minutes: 10,
                is_open_session: false,
                auto_closed: false,
                table_number: 1,
                is_private: false,
                stakes: '1/3',
              },
            ],
            error: null,
          };
        },
      }
    );
    routeMockState.supabaseClient = sb;

    const okRes = createMockRes();
    await syncHandler({ method: 'POST', query: { id: freeroll.id } }, okRes);
    expect(okRes.statusCode).toBe(200);
    expect(rpcCalled).toBe(true);
    expect(okRes.body.data.qualified_count).toBe(1);

    // Fail-closed 503 when self-exclusion check fails
    routeMockState.exclusionThrows = true;
    const exFailRes = createMockRes();
    await syncHandler({ method: 'POST', query: { id: freeroll.id } }, exFailRes);
    expect(exFailRes.statusCode).toBe(503);
    expect(exFailRes.body.error.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');

    // Fail-closed 503 when sister-venue operator ownership check fails
    routeMockState.exclusionThrows = false;
    routeMockState.sisterThrows = true;
    const sisFailRes = createMockRes();
    await syncHandler({ method: 'POST', query: { id: freeroll.id } }, sisFailRes);
    expect(sisFailRes.statusCode).toBe(503);
    expect(sisFailRes.body.error.code).toBe('OPERATOR_CHECK_UNAVAILABLE');
  });

  it('spawns next recurring freeroll idempotently with shifted windows, progressive pool carryover, and excess hour rollover', async () => {
    const completedParent = {
      id: '33333333-3333-4333-8333-333333333333',
      venue_id: 11,
      name: 'Weekly $2,500 Cash Grinder',
      qualification_type: 'cash_hours',
      qualification_threshold: 20,
      qualification_period: 'weekly',
      qualification_start: '2026-12-07T10:00:00.000Z',
      qualification_end: '2026-12-13T23:59:00.000Z',
      scheduled_date: '2026-12-14T19:00:00.000Z',
      prize_pool: 2500,
      progressive_pool_accrued: 600,
      completed_payout_total: 2750, // $350 unspent progressive pool should carry forward
      status: 'completed',
      is_public: true,
      settings: {
        recurring: {
          auto_rollover: true,
          cadence: 'weekly',
          carry_progressive_pool: true,
          next_spawned_freeroll_id: null,
        },
        hour_rollover: {
          enabled: true,
          percent: 50,
          max_hours_cap: 10,
        },
      },
    };

    const sb = createInMemorySupabase({
      commander_freerolls: [completedParent],
      commander_freeroll_qualifications: [
        {
          id: 'q-1',
          freeroll_id: completedParent.id,
          player_id: 'p-grinder',
          player_name: 'Volume King',
          hours_logged: 36, // 16 excess hrs * 50% = 8.0 rolled hours
          is_qualified: true,
        },
      ],
    });

    const firstSpawn = await spawnNextRecurringFreeroll(sb, completedParent, {
      nowIso: '2026-12-14T22:00:00.000Z',
    });

    expect(firstSpawn.spawned).toBe(true);
    expect(firstSpawn.carried_progressive_pool).toBe(350);
    expect(firstSpawn.rollover_seeded_count).toBe(1);
    expect(sb.tables.commander_freerolls).toHaveLength(2);

    const child = sb.tables.commander_freerolls[1];
    expect(child.qualification_start).toBe('2026-12-14T10:00:00.000Z');
    expect(child.qualification_end).toBe('2026-12-20T23:59:00.000Z');
    expect(child.scheduled_date).toBe('2026-12-21T19:00:00.000Z');
    expect(child.progressive_pool_accrued).toBe(350);
    expect(child.parent_series_id).toBe(completedParent.id);

    const updatedParent = sb.tables.commander_freerolls[0];
    expect(updatedParent.recurrence_rule.next_spawned_freeroll_id).toBe(child.id);
    expect(updatedParent.settings.recurring.next_spawned_freeroll_id).toBe(child.id);

    // Second invocation must NEVER double-spawn (both via parent pointer and DB series query)
    const secondSpawn = await spawnNextRecurringFreeroll(sb, updatedParent, {
      nowIso: '2026-12-14T23:00:00.000Z',
    });
    expect(secondSpawn.spawned).toBe(false);
    expect(secondSpawn.alreadySpawned).toBe(true);
    expect(sb.tables.commander_freerolls).toHaveLength(2);
  });
});

describe('Phase 4 Signed Dual RSVP Nonces, Multi-Channel SMS/Email Delivery & Automation Cron', () => {
  const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevCronSecret = process.env.CRON_SECRET;
  const prevRsvpSecret = process.env.FREEROLL_RSVP_SIGNING_SECRET;

  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.CRON_SECRET = 'test-phase4-cron-secret';
    process.env.FREEROLL_RSVP_SIGNING_SECRET = 'test-phase4-rsvp-hmac-secret';
    routeMockState.excludedByVenue = new Map();
    routeMockState.exclusionThrows = false;
  });

  afterEach(() => {
    if (prevServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    if (prevRsvpSecret === undefined) delete process.env.FREEROLL_RSVP_SIGNING_SECRET;
    else process.env.FREEROLL_RSVP_SIGNING_SECRET = prevRsvpSecret;
  });

  it('mints distinct Confirm/Decline single-use jti tokens capped at scheduledDate and blocks replay nonces', async () => {
    const scheduledIso = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
    const dual = createDualSignedRsvpLinks({
      freerollId: 'fr-rsvp-1',
      qualificationId: 'qual-rsvp-1',
      playerId: 'player-rsvp-1',
      venueId: 11,
      scheduledDate: scheduledIso,
    });

    expect(dual.confirmUrl).toContain('rsvp_token=');
    expect(dual.declineUrl).toContain('rsvp_token=');
    expect(dual.confirmToken).not.toBe(dual.declineToken);

    const verifiedConfirm = verifySignedRsvpToken(dual.confirmToken);
    const verifiedDecline = verifySignedRsvpToken(dual.declineToken);

    expect(verifiedConfirm.status).toBe('confirmed');
    expect(verifiedDecline.status).toBe('declined');
    expect(verifiedConfirm.jti).toBeTruthy();
    expect(verifiedDecline.jti).toBeTruthy();
    expect(verifiedConfirm.jti).not.toBe(verifiedDecline.jti);
    expect(verifiedConfirm.exp).toBe(Math.trunc(new Date(scheduledIso).getTime()));

    // Expired token is rejected
    const expired = createSignedRsvpToken({
      freerollId: 'fr-rsvp-1',
      qualificationId: 'qual-rsvp-1',
      playerId: 'player-rsvp-1',
      venueId: 11,
      expiresAtMs: Date.now() - 5000,
    });
    expect(verifySignedRsvpToken(expired)).toBeNull();

    // Nonce consumption: first tap succeeds, replay returns TOKEN_ALREADY_USED
    const sb = createInMemorySupabase({ commander_freeroll_rsvp_nonces: [] });
    const firstTap = await consumeSignedRsvpNonce(sb, verifiedConfirm);
    expect(firstTap.ok).toBe(true);

    const replayTap = await consumeSignedRsvpNonce(sb, verifiedConfirm);
    expect(replayTap).toEqual({
      ok: false,
      code: 'TOKEN_ALREADY_USED',
      message: 'This One-Tap RSVP Link Was Already Used',
    });

    // Legacy Phase 3 token without jti is handled gracefully
    const legacyOk = await consumeSignedRsvpNonce(sb, {
      freerollId: 'fr-rsvp-1',
      qualificationId: 'qual-rsvp-1',
      playerId: 'player-rsvp-1',
      venueId: 11,
      status: 'confirmed',
      jti: null,
    });
    expect(legacyOk.ok).toBe(true);
  });

  it('delivers In-App, Twilio SMS (respecting TCPA quiet hours, opt-outs & suppression), and HTML-escaped Email safely', async () => {
    expect(isWithinSmsQuietHours(new Date('2026-12-14T18:00:00Z'), 'America/Chicago')).toBe(false); // 12:00 PM CST
    expect(isWithinSmsQuietHours(new Date('2026-12-14T09:00:00Z'), 'America/Chicago')).toBe(true); // 03:00 AM CST

    const sb = createInMemorySupabase(
      {
        commander_notifications: [],
        profiles: [
          { id: 'p-ok', phone: '+15125550199', email: 'alice@example.com', display_name: 'Alice' },
          { id: 'p-optout', phone: '+15125550188', email: 'bob@example.com', display_name: 'Bob' },
        ],
        commander_members: [
          { user_id: 'p-ok', venue_id: 11, phone: '+15125550199', email: 'alice@example.com', sms_opt_in: true },
          { user_id: 'p-optout', venue_id: 11, phone: '+15125550188', email: 'bob@example.com', sms_opt_in: false },
        ],
        commander_player_preferences: [
          {
            player_id: 'p-optout',
            venue_id: 11,
            notification_preferences: { sms_enabled: false, email_enabled: false },
          },
        ],
        commander_venue_settings: [
          { venue_id: 11, sms_notifications_enabled: true, timezone: 'America/Chicago' },
        ],
        newsletter_subscribers: [],
      },
      {
        fn_sms_number_is_suppressed: () => ({ data: false, error: null }),
        check_rate_limit_strict: () => ({ data: true, error: null }),
      }
    );

    const fetchCalls = [];
    const mockFetch = async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      if (String(url).includes('api.twilio.com')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({ sid: 'SM_TEST_123' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'EMAIL_TEST_123' }),
      };
    };

    const env = {
      TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000001',
      TWILIO_AUTH_TOKEN: 'twilio-secret',
      TWILIO_PHONE_NUMBER: '+15125550100',
      RESEND_API_KEY: 're_test_key',
      NEXT_PUBLIC_SITE_URL: 'https://smarter.poker',
    };

    const notifications = [
      {
        venue_id: 11,
        player_id: 'p-ok',
        notification_type: 'promotion',
        channel: 'in_app',
        title: 'RSVP Required: <Sunday> $5K',
        message: 'Confirm your seat!',
        status: 'sent',
        metadata: {
          freeroll_id: 'fr-1',
          freeroll_name: 'Sunday $5K',
          confirm_url: '/commander/my-promos?rsvp_token=tok_yes',
          decline_url: '/commander/my-promos?rsvp_token=tok_no',
        },
      },
      {
        venue_id: 11,
        player_id: 'p-optout',
        notification_type: 'promotion',
        channel: 'in_app',
        title: 'RSVP Required: Sunday $5K',
        message: 'Confirm your seat!',
        status: 'sent',
        metadata: {
          freeroll_id: 'fr-1',
          confirm_url: '/commander/my-promos?rsvp_token=tok_yes2',
          decline_url: '/commander/my-promos?rsvp_token=tok_no2',
        },
      },
    ];

    // Daytime send: p-ok receives SMS + Email, p-optout is skipped on both SMS and Email
    const daytimeResult = await deliverFreerollNotifications(sb, notifications, {
      smsEnabled: true,
      emailEnabled: true,
      nowDate: new Date('2026-12-14T18:00:00Z'), // 12:00 PM Chicago
      env,
      fetchImpl: mockFetch,
    });
    expect(daytimeResult.inAppCount).toBe(2);
    expect(daytimeResult.smsSentCount).toBe(1);
    expect(daytimeResult.emailSentCount).toBe(1);

    const emailCall = fetchCalls.find((c) => c.url.includes('api.resend.com'));
    expect(emailCall).toBeTruthy();
    const emailPayload = JSON.parse(emailCall.init.body);
    expect(emailPayload.html).toContain('&lt;Sunday&gt;');
    expect(emailPayload.html).toContain('Confirm My Seat');
    expect(emailPayload.html).toContain('Can&#39;t Make It');

    // Quiet-hours send (03:00 AM Chicago): SMS suppressed, Email still sends
    const quietResult = await deliverFreerollNotifications(sb, [notifications[0]], {
      smsEnabled: true,
      emailEnabled: true,
      nowDate: new Date('2026-12-14T09:00:00Z'),
      env,
      fetchImpl: mockFetch,
    });
    expect(quietResult.smsSentCount).toBe(0);
    expect(quietResult.emailSentCount).toBe(1);

    // Unconfigured env never throws
    const unconfiguredResult = await deliverFreerollNotifications(sb, [notifications[0]], {
      smsEnabled: true,
      emailEnabled: true,
      env: {},
      fetchImpl: mockFetch,
    });
    expect(unconfiguredResult.inAppCount).toBe(1);
    expect(unconfiguredResult.smsSentCount).toBe(0);
    expect(unconfiguredResult.emailSentCount).toBe(0);
  });

  it('executes /api/cron/freeroll-automation real auto-sync (with 55m throttle), dual-link 24h RSVP blast, and recurring rollover', async () => {
    const nowMs = Date.now();
    const scheduledIn12h = new Date(nowMs + 12 * 3600 * 1000).toISOString();
    const qualStart = new Date(nowMs - 48 * 3600 * 1000).toISOString();
    const qualEnd = new Date(nowMs + 6 * 3600 * 1000).toISOString();

    const activeFreeroll = {
      id: '44444444-4444-4444-8444-444444444444',
      venue_id: 11,
      name: 'Nightly Synced $3K Freeroll',
      qualification_type: 'cash_hours',
      qualification_threshold: 4,
      qualification_start: qualStart,
      qualification_end: qualEnd,
      scheduled_date: scheduledIn12h,
      prize_pool: 3000,
      status: 'qualifying',
      frozen_at: null,
      rsvp_sent_at: null,
      last_auto_sync_at: null,
      settings: {
        automation: {
          auto_sync_nightly: true,
          auto_rsvp_24h: true,
        },
        messaging: {
          sms_enabled: true,
          email_enabled: false,
        },
      },
    };

    const completedRecurring = {
      id: '55555555-5555-4555-8555-555555555555',
      venue_id: 11,
      name: 'Completed Weekly Series',
      qualification_type: 'cash_hours',
      qualification_threshold: 10,
      qualification_period: 'weekly',
      qualification_start: '2026-12-01T10:00:00.000Z',
      qualification_end: '2026-12-07T22:00:00.000Z',
      scheduled_date: '2026-12-08T18:00:00.000Z',
      prize_pool: 2000,
      status: 'completed',
      settings: {
        recurring: {
          auto_rollover: true,
          cadence: 'weekly',
        },
      },
    };

    const sb = createInMemorySupabase({
      commander_freerolls: [activeFreeroll, completedRecurring],
      commander_freeroll_qualifications: [],
      commander_player_sessions: [
        {
          id: 'cron-sess-1',
          venue_id: 11,
          player_id: 'p-cron-1',
          player_name: 'Cron Qualifier',
          status: 'completed',
          check_in_at: new Date(nowMs - 10 * 3600 * 1000).toISOString(),
          check_out_at: new Date(nowMs - 4 * 3600 * 1000).toISOString(), // 6 hours -> qualifies (>= 4h)!
          metadata: { stakes: '1/3' },
        },
      ],
      profiles: [],
      commander_notifications: [],
    });
    routeMockState.supabaseClient = sb;

    // Unauthorized request is rejected with 401
    const unauthRes = createMockRes();
    await cronHandler({ method: 'GET', headers: {}, query: {} }, unauthRes);
    expect(unauthRes.statusCode).toBe(401);

    // Authorized cron tick syncs p-cron-1, blasts dual Confirm/Decline RSVP links, and spawns recurring child
    const cronRes = createMockRes();
    await cronHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer test-phase4-cron-secret' },
        query: {},
      },
      cronRes
    );
    expect(cronRes.statusCode).toBe(200);
    expect(cronRes.body.data.autoSynced).toBe(1);
    expect(cronRes.body.data.auto_synced).toBe(1);
    expect(cronRes.body.data.rsvp_blasted).toBe(1);
    expect(cronRes.body.data.rolled_over).toBe(1);

    const rsvpNotif = sb.tables.commander_notifications.find(
      (n) => n.metadata?.kind === 'freeroll_rsvp'
    );
    expect(rsvpNotif).toBeTruthy();
    expect(rsvpNotif.metadata.confirm_url).toContain('rsvp_token=');
    expect(rsvpNotif.metadata.decline_url).toContain('rsvp_token=');
    expect(rsvpNotif.metadata.confirm_url).not.toBe(rsvpNotif.metadata.decline_url);
    expect(rsvpNotif.message).toContain(rsvpNotif.metadata.confirm_url);
    expect(rsvpNotif.message).toContain(rsvpNotif.metadata.decline_url);

    // Immediate second cron tick within 55m throttles auto-sync and never double-spawns or double-blasts
    const secondRes = createMockRes();
    await cronHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer test-phase4-cron-secret' },
        query: {},
      },
      secondRes
    );
    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.body.data.autoSynced).toBe(0);
    expect(secondRes.body.data.rsvp_blasted).toBe(0);
    expect(secondRes.body.data.rolled_over).toBe(0);

    // force_sync=1 bypasses the 55-minute throttle cleanly
    const forcedRes = createMockRes();
    await cronHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer test-phase4-cron-secret' },
        query: { force_sync: '1' },
      },
      forcedRes
    );
    expect(forcedRes.statusCode).toBe(200);
    expect(forcedRes.body.data.autoSynced).toBe(1);
  });

  it('enforces role/venue guards on sync route, preserves manual/redemption/bonus state, credits dispute-only players, and retries legacy schemas', async () => {
    const freeroll = {
      id: '66666666-6666-4666-8666-666666666666',
      venue_id: 11,
      name: 'Hybrid Points & Disputes Freeroll',
      qualification_type: 'cash_hours',
      qualification_threshold: 4,
      qualification_start: '2026-12-14T10:00:00Z',
      qualification_end: '2026-12-14T22:00:00Z',
      prize_pool: 2000,
      status: 'qualifying',
      settings: {},
    };

    // Method & role & cross-venue guards on POST /api/freerolls/[id]/sync
    const sb = createInMemorySupabase({
      commander_freerolls: [freeroll],
      commander_freeroll_qualifications: [
        {
          id: 'q-redeemed',
          freeroll_id: freeroll.id,
          player_id: 'p-redeem',
          player_name: 'Redeemed Player',
          manually_added: false,
          is_qualified: true,
          qualified_at: '2026-12-13T10:00:00Z',
          bonus_chips: 7500,
          points_redeemed: 40,
          points_refunded: false,
        },
      ],
      commander_player_sessions: [
        {
          id: 's-redeem',
          venue_id: 11,
          player_id: 'p-redeem',
          player_name: 'Redeemed Player',
          status: 'completed',
          check_in_at: '2026-12-14T11:00:00Z',
          check_out_at: '2026-12-14T13:00:00Z', // 2h (<4h threshold, 20 pts earned - 40 redeemed -> 0 net pts, stays qualified via active redemption)
        },
      ],
      commander_freeroll_hour_disputes: [
        {
          id: 'disp-only',
          venue_id: 11,
          freeroll_id: freeroll.id,
          player_id: 'p-dispute-only',
          player_name: 'Missing Swipe Player',
          status: 'approved',
          claimed_minutes: 300,
          approved_minutes: 270, // 4.5 hours -> qualifies even with 0 scanned sessions
        },
      ],
      profiles: [],
    });
    routeMockState.supabaseClient = sb;

    const getRes = createMockRes();
    await syncHandler({ method: 'GET', query: { id: freeroll.id } }, getRes);
    expect(getRes.statusCode).toBe(405);

    routeMockState.staff = { id: 'dealer-1', venue_id: 11, role: 'dealer' };
    const dealerRes = createMockRes();
    await syncHandler({ method: 'POST', query: { id: freeroll.id } }, dealerRes);
    expect(dealerRes.statusCode).toBe(403);

    routeMockState.staff = { id: 'mgr-other', venue_id: 99, role: 'manager' };
    const crossRes = createMockRes();
    await syncHandler({ method: 'POST', query: { id: freeroll.id } }, crossRes);
    expect(crossRes.statusCode).toBe(403);

    routeMockState.staff = { id: 'mgr-11', venue_id: 11, role: 'manager' };
    const syncRes = createMockRes();
    await syncHandler({ method: 'POST', query: { id: freeroll.id } }, syncRes);
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.body.data.qualified_count).toBe(2);

    const redeemedRow = sb.tables.commander_freeroll_qualifications.find((q) => q.player_id === 'p-redeem');
    expect(redeemedRow.is_qualified).toBe(true);
    expect(redeemedRow.bonus_chips).toBe(7500);
    expect(redeemedRow.points_earned).toBe(0);

    const disputeOnlyRow = sb.tables.commander_freeroll_qualifications.find((q) => q.player_id === 'p-dispute-only');
    expect(disputeOnlyRow).toBeTruthy();
    expect(disputeOnlyRow.hours_logged).toBe(4.5);
    expect(disputeOnlyRow.is_qualified).toBe(true);
  });

  it('blocks SMS on carrier suppression, inbound STOP rows, disallowed destinations, and global rate-limit exhaustion', async () => {
    const fetchCalls = [];
    const mockFetch = async (url) => {
      fetchCalls.push(String(url));
      return { ok: true, status: 201, json: async () => ({ sid: 'SM_SHOULD_NOT_FIRE' }) };
    };
    const env = {
      TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000001',
      TWILIO_AUTH_TOKEN: 'twilio-secret',
      TWILIO_PHONE_NUMBER: '+15125550100',
    };

    const notif = {
      venue_id: 11,
      player_id: 'p-blocked',
      notification_type: 'promotion',
      channel: 'in_app',
      title: 'RSVP Required',
      message: 'Tap to confirm',
      status: 'sent',
      metadata: { freeroll_id: 'fr-1' },
    };

    // 1. Carrier-suppressed phone -> 0 SMS sent
    const sbSuppressed = createInMemorySupabase(
      {
        commander_notifications: [],
        profiles: [{ id: 'p-blocked', phone: '+15125550199' }],
      },
      {
        fn_sms_number_is_suppressed: () => ({ data: true, error: null }),
        check_rate_limit_strict: () => ({ data: true, error: null }),
      }
    );
    const r1 = await deliverFreerollNotifications(sbSuppressed, [notif], {
      smsEnabled: true,
      nowDate: new Date('2026-12-14T18:00:00Z'),
      env,
      fetchImpl: mockFetch,
    });
    expect(r1.smsSentCount).toBe(0);

    // 2. Inbound STOP record in newsletter_subscribers -> 0 SMS sent
    const sbStopped = createInMemorySupabase(
      {
        commander_notifications: [],
        profiles: [{ id: 'p-blocked', phone: '+15125550199' }],
        newsletter_subscribers: [{ id: 'stop-1', email: 'sms:+15125550199', is_active: false }],
      },
      {
        fn_sms_number_is_suppressed: () => ({ data: false, error: null }),
        check_rate_limit_strict: () => ({ data: true, error: null }),
      }
    );
    const r2 = await deliverFreerollNotifications(sbStopped, [notif], {
      smsEnabled: true,
      nowDate: new Date('2026-12-14T18:00:00Z'),
      env,
      fetchImpl: mockFetch,
    });
    expect(r2.smsSentCount).toBe(0);

    // 3. Global platform rate-limit ceiling exhausted -> 0 SMS sent
    const sbRateLimited = createInMemorySupabase(
      {
        commander_notifications: [],
        profiles: [{ id: 'p-blocked', phone: '+15125550199' }],
      },
      {
        fn_sms_number_is_suppressed: () => ({ data: false, error: null }),
        check_rate_limit_strict: () => ({ data: false, error: null }),
      }
    );
    const r3 = await deliverFreerollNotifications(sbRateLimited, [notif], {
      smsEnabled: true,
      nowDate: new Date('2026-12-14T18:00:00Z'),
      env,
      fetchImpl: mockFetch,
    });
    expect(r3.smsSentCount).toBe(0);
    expect(fetchCalls).toHaveLength(0);
  });

  it('supports multi-generation recurring series chains (Week 1 -> Week 2 -> Week 3) and fails closed on rollover exclusion errors', async () => {
    const week1 = {
      id: 'w1-id',
      venue_id: 11,
      name: 'Series Grinder',
      qualification_type: 'cash_hours',
      qualification_threshold: 10,
      qualification_period: 'weekly',
      qualification_start: '2026-12-01T10:00:00.000Z',
      qualification_end: '2026-12-07T22:00:00.000Z',
      scheduled_date: '2026-12-08T18:00:00.000Z',
      prize_pool: 2000,
      status: 'completed',
      settings: {
        recurring: { auto_rollover: true, cadence: 'weekly' },
        hour_rollover: { enabled: true, percent: 25, max_hours_cap: 10 },
      },
    };

    const sb = createInMemorySupabase({
      commander_freerolls: [week1],
      commander_freeroll_qualifications: [],
    });

    // Fail-closed when hour_rollover is enabled and exclusion lookup throws
    routeMockState.exclusionThrows = true;
    await expect(
      spawnNextRecurringFreeroll(sb, week1, { nowIso: '2026-12-08T22:00:00.000Z' })
    ).rejects.toMatchObject({ code: 'EXCLUSION_CHECK_UNAVAILABLE', statusCode: 503 });
    expect(sb.tables.commander_freerolls).toHaveLength(1);

    // Succeeds once exclusion lookup recovers: Week 1 -> Week 2
    routeMockState.exclusionThrows = false;
    const spawnW2 = await spawnNextRecurringFreeroll(sb, week1, { nowIso: '2026-12-08T22:00:00.000Z' });
    expect(spawnW2.spawned).toBe(true);
    const week2 = sb.tables.commander_freerolls[1];
    expect(week2.scheduled_date).toBe('2026-12-15T18:00:00.000Z');
    expect(week2.parent_series_id).toBe('w1-id');

    // Mark Week 2 completed -> spawns Week 3 cleanly under root parent_series_id
    week2.status = 'completed';
    const spawnW3 = await spawnNextRecurringFreeroll(sb, week2, { nowIso: '2026-12-15T22:00:00.000Z' });
    expect(spawnW3.spawned).toBe(true);
    expect(sb.tables.commander_freerolls).toHaveLength(3);
    expect(sb.tables.commander_freerolls[2].scheduled_date).toBe('2026-12-22T18:00:00.000Z');
    expect(sb.tables.commander_freerolls[2].parent_series_id).toBe('w1-id');
  });

  it('maintains zero em-dashes and zero retired telemetry across all Phase 4 sync and delivery files', () => {
    const ownedFiles = [
      'src/lib/commander/freerollSyncEngine.js',
      'pages/api/freerolls/[id]/sync.js',
      'pages/api/cron/freeroll-automation.js',
      'src/lib/commander/freerollDelivery.js',
      'tests/unit/freerollsPhase4SyncAndDelivery.law.test.js',
    ];
    const retiredPkgPrefix = ['@', 'sen', 'try', '/'].join('');
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(src.includes('\u2014'), `${rel} must contain zero em-dashes`).toBe(false);
      expect(src.toLowerCase().includes(retiredPkgPrefix), `${rel} must not reference retired telemetry`).toBe(false);
    }
  });
});
