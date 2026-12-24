/**
 * A shift nobody clocked out of (2026-12-22). Eleven Club JAQK shifts had been
 * open for ten days: a badge scan could not clock those people in, and a PIN
 * punch or Close Day would have recorded about 250 paid hours each.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const HOUR = 3600000;
const VENUE = 77;
const state = vi.hoisted(() => ({ rows: [], writes: [] }));

function client() {
  return {
    rpc: async (name) => ({ data: name === 'fn_verify_staff_pin' ? 's1' : { allowed: true }, error: null }),
    from: (table) => {
      const tests = [];
      let op = null;
      const rows = () => {
        if (table === 'commander_staff') return [{ id: 's1', display_name: 'Lisa Chen', role: 'floor', venue_id: VENUE, is_active: true }];
        if (table !== 'commander_time_clock') return [];
        return state.rows.filter((r) => tests.every((t) => t(r)));
      };
      const run = () => {
        if (op?.type === 'insert') {
          const row = { id: `new-${state.rows.length}`, clock_out: null, ...op.value };
          state.rows.push(row); state.writes.push(op);
          return [row];
        }
        const hit = rows();
        if (op?.type === 'update') { hit.forEach((r) => Object.assign(r, op.value)); state.writes.push({ ...op, ids: hit.map((r) => r.id) }); }
        return hit;
      };
      const q = {
        select: () => q, order: () => q, limit: () => q, in: () => q, ilike: () => q, gte: () => q, lte: () => q, range: () => q,
        eq: (c, v) => { tests.push((r) => String(r[c]) === String(v)); return q; },
        is: (c, v) => { tests.push((r) => (r[c] ?? null) === v); return q; },
        insert: (value) => { op = { type: 'insert', value }; return q; },
        update: (value) => { op = { type: 'update', value }; return q; },
        maybeSingle: async () => ({ data: run()[0] || null, error: null }),
        then: (ok, bad) => Promise.resolve({ data: run(), error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => client() }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {}, read: {} } }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(), logAudit: vi.fn(), AuditActions: { STAFF_UPDATE: {} } }));
vi.mock('../../src/lib/commander/pinGuessBudget', () => ({ openPinGate: async () => ({ refusal: null, fail: async () => null }) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({ fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }) }));
vi.mock('../../src/lib/commander/auth', () => {
  const staff = { id: 'mgr', venue_id: 77, role: 'manager' };
  return { guardStaff: async () => staff, verifyManagerSession: async () => ({ staff }) };
});

const { default: timeClock } = await import('../../pages/api/time-clock.js');
const { ensureOpenShift, isForgottenShift, FORGOTTEN_SHIFT_MS } = await import('../../src/lib/commander/staffShift.js');
const shift = (hoursAgo, extra = {}) => ({ id: `t-${hoursAgo}`, venue_id: VENUE, staff_id: 's1', clock_in: new Date(Date.now() - hoursAgo * HOUR).toISOString(), clock_out: null, ...extra });

async function call(method, { body, query } = {}) {
  const res = { statusCode: 200, headers: {}, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await timeClock({ method, body, query: query || {}, headers: {} }, res);
  return res;
}
const punch = (action = 'auto') => call('POST', { body: { venue_id: VENUE, pin_code: '4821', action } });

beforeEach(() => { state.rows = []; state.writes = []; });

describe('forgotten shifts', () => {
  it('are open shifts older than any double shift, and nothing else', () => {
    expect(FORGOTTEN_SHIFT_MS).toBe(20 * HOUR);
    expect(isForgottenShift(shift(16))).toBe(false);
    expect(isForgottenShift(shift(21))).toBe(true);
    expect(isForgottenShift(shift(250, { clock_out: new Date().toISOString() }))).toBe(false);
    expect(isForgottenShift({ clock_in: 'nonsense', clock_out: null })).toBe(false);
  });

  it('a badge scan starts a new shift and leaves the old one alone', async () => {
    state.rows = [shift(250)];
    const res = await ensureOpenShift(client(), { venueId: VENUE, staffId: 's1' });
    expect(res).toEqual({ clockedIn: true, autoClockedIn: true });
    expect(state.rows).toHaveLength(2);
    expect(state.rows[0].clock_out).toBeNull();
  });

  it('a badge and PIN punch clocks the person in instead of paying ten days', async () => {
    state.rows = [shift(250)];
    // 2026-12-22: a PIN alone no longer opens a shift, forgotten shift or not.
    const pinOnly = await punch();
    expect(pinOnly.statusCode).toBe(409);
    expect(pinOnly.body.code).toBe('BADGE_REQUIRED');
    expect(state.rows).toHaveLength(1);
    const res = await call('POST', { body: { venue_id: VENUE, qr_code: 'STAFF-77-LISACHEN', pin_code: '4821', action: 'auto' } });
    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({ action: 'clock_in', forgotten_shift: true });
    expect(state.rows[0].hours_worked).toBeUndefined();
    const out = await call('POST', { body: { venue_id: VENUE, pin_code: '4821', action: 'clock_out', force: true } });
    expect(out.body.data.action).toBe('clock_out');
    expect(out.body.data.hours_worked).toBeLessThan(1);
    expect(state.rows[0].clock_out).toBeNull();
  });

  it('an explicit clock-out with only a forgotten shift asks for a manager', async () => {
    state.rows = [shift(250)];
    const res = await punch('clock_out');
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('FORGOTTEN_SHIFT');
    expect(state.writes).toEqual([]);
  });

  it('a normal shift still clocks out on the next punch', async () => {
    state.rows = [shift(9)];
    const res = await punch();
    expect(res.body.data.action).toBe('clock_out');
    expect(res.body.data.hours_worked).toBeCloseTo(9, 1);
  });

  it('Force Out cannot stamp now on one, and a manager can enter the real time', async () => {
    const row = shift(30);
    state.rows = [row];
    const forced = await call('PATCH', { body: { id: row.id, venue_id: VENUE, action: 'force_clock_out' } });
    expect(forced.statusCode).toBe(409);
    expect(state.writes).toEqual([]);
    const left = new Date(Date.parse(row.clock_in) + 8 * HOUR).toISOString();
    const fixed = await call('PATCH', { body: { id: row.id, venue_id: VENUE, clock_in: row.clock_in, clock_out: left, break_minutes: 0, notes: '' } });
    expect(fixed.statusCode).toBe(200);
    expect(state.rows[0].hours_worked).toBe(8);
  });

  it('are listed for a manager and not counted as on shift', async () => {
    state.rows = [shift(250), shift(2)];
    const res = await call('GET', { query: { venue_id: String(VENUE) } });
    expect(res.body.data.summary).toMatchObject({ on_shift: 1, forgotten: 1 });
    expect(res.body.data.entries.map((e) => e.is_forgotten).sort()).toEqual([false, true]);
  });

  it('every reader of open shifts applies the same rule', () => {
    for (const file of ['pages/api/close-day.js', 'pages/api/open-day.js', 'pages/api/floor/call-fill-status.js', 'src/lib/commander/floorCallAlerts.js']) {
      expect(readFileSync(path.resolve(__dirname, '../..', file), 'utf8'), file).toContain('isForgottenShift(');
    }
  });
});
