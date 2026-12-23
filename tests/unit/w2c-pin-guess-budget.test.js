/**
 * Wave 2 (2026-12-08): six routes besides /api/staff/verify-pin check a staff
 * PIN, each behind a staff session and none with a failure count, so a
 * signed-in cashier or dealer could walk all 10,000 PINs to find a manager's
 * or owner's. They now draw on the session's guess budget
 * (src/lib/commander/pinGuessBudget.js). Real handlers, real auth.js,
 * in-memory database with the database limiter emulated.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), logAudit: vi.fn(async () => {}), AuditActions: {} }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { openPinGate, KNOWN_CALLER_TIERS } = await import('../../src/lib/commander/pinGuessBudget');
const { default: fills } = await import(process.env.W2C_FILLS || '../../pages/api/cashier/fills.js');
const { default: vault } = await import(process.env.W2C_VAULT || '../../pages/api/cashier/vault-markers.js');
const { default: timeClock } = await import(process.env.W2C_TIMECLOCK || '../../pages/api/time-clock.js');
const { default: kiosk } = await import(process.env.W2C_KIOSK || '../../pages/api/kiosk/buy-time.js');
const { default: closeDay } = await import(process.env.W2C_CLOSEDAY || '../../pages/api/close-day.js');
const { default: handoff } = await import(process.env.W2C_HANDOFF || '../../pages/api/shift-handoff.js');

const CASHIER = staffRow('cashier-1', 12, 'cashier', { pin: '1111' });
const MANAGER = staffRow('manager-1', 12, 'manager', { pin: '7392' });
const OWNER = staffRow('owner-1', 12, 'owner', { pin: '9051' });
const FLOOR = staffRow('floor-1', 12, 'floor', { pin: '2222' });
const TEN_MINUTE_MAX = KNOWN_CALLER_TIERS[0].max; // 8 failures, the 9th locks

let limiter;
beforeEach(() => {
  harness.reset({
    commander_staff: [CASHIER, MANAGER, OWNER, FLOOR],
    poker_venues: [{ id: 12, name: 'Test Room' }],
    commander_venue_settings: [{
      venue_id: 12,
      desk_customization: { tc_config: { chip_fills: [
        { id: 'fill-1', status: 'in_transit', amount: 5000, ticket_type: 'fill', history: [] },
      ] } },
    }],
    commander_members: [{ id: 'mem-1', venue_id: 12, time_balance_minutes: 0, first_name: 'Pat', last_name: 'P', membership_status: 'active' }],
    commander_shift_handoffs: [{ id: 'ho-1', venue_id: 12, status: 'pending' }],
    commander_time_clock: [],
    commander_day_closes: [],
  });
  limiter = installPinLimiter(harness.db);
});

/** Every route below, as "send one wrong guess / one right answer" for a given signed-in row. */
const ROUTES = {
  'cashier/fills co-sign': {
    by: CASHIER,
    send: (pin, h) => call(fills, { method: 'POST', headers: h, body: { venue_id: 12, action: 'advance', ticket_id: 'fill-1', next_status: 'verified_signed', co_sign_pin: pin } }),
    wrongStatus: 403, rightPin: MANAGER.pin,
  },
  'cashier/vault-markers drop sign-off': {
    by: CASHIER,
    send: (pin, h) => call(vault, { method: 'POST', headers: h, body: { venue_id: 12, idempotency_key: randomUUID(), action: 'reconcile_drop', expected_table_drop_usd: 5000, counted_drop_usd: 1000, manager_pin: pin } }),
    wrongStatus: 403, rightPin: MANAGER.pin,
  },
  'time-clock punch': {
    by: FLOOR,
    send: (pin, h) => call(timeClock, { method: 'POST', headers: h, body: { venue_id: 12, pin_code: pin } }),
    wrongStatus: 401, rightPin: MANAGER.pin,
  },
  'kiosk/buy-time approval': {
    by: FLOOR,
    send: (pin, h) => call(kiosk, { method: 'POST', headers: h, body: { member_id: 'mem-1', minutes: 60, amount: 12, payment_method: 'cash', staff_pin: pin, idempotency_key: `k-${pin}` } }),
    wrongStatus: 403, rightPin: MANAGER.pin,
  },
  'close-day reopen owner PIN': {
    by: MANAGER,
    send: (pin, h) => call(closeDay, { method: 'POST', headers: h, body: { venue_id: 12, action: 'reopen_day', owner_pin: pin } }),
    wrongStatus: 403, rightPin: OWNER.pin,
  },
  'shift-handoff counter-sign': {
    by: FLOOR,
    send: (pin, h) => call(handoff, { method: 'PATCH', headers: h, body: { handoff_id: 'ho-1', pin_code: pin } }),
    wrongStatus: 401, rightPin: MANAGER.pin,
  },
};

describe.each(Object.entries(ROUTES))('%s', (_name, route) => {
  it('restricted: wrong PINs are counted and the session is locked out before it can walk the PIN space', async () => {
    const h = await staffHeader(route.by);
    for (let i = 0; i < TEN_MINUTE_MAX; i += 1) {
      const res = await route.send(String(3000 + i), h);
      expect(res.statusCode).toBe(route.wrongStatus);
    }
    // The ninth failure crosses the line; from then on the PIN is not even checked.
    await route.send('3999', h);
    const checksBefore = limiter.pinChecks;
    const locked = await route.send(route.rightPin, h);
    expect(locked.statusCode).toBe(429);
    expect(limiter.pinChecks).toBe(checksBefore);
  });

  it('restricted: when the guess budget cannot be read the PIN is not checked', async () => {
    limiter.down = true;
    const res = await route.send(route.rightPin, await staffHeader(route.by));
    expect(res.statusCode).toBe(503);
    expect(limiter.pinChecks).toBe(0);
  });

  it('legitimate: a correct PIN after a few typos is accepted', async () => {
    const h = await staffHeader(route.by);
    await route.send('3001', h);
    await route.send('3002', h);
    const res = await route.send(route.rightPin, h);
    expect([429, 503, route.wrongStatus]).not.toContain(res.statusCode);
    expect(res.statusCode).toBeLessThan(500);
  });
});

describe('the budget is per signed-in staff member and per room', () => {
  it('one member\'s lock does not lock a colleague, and a valid PIN of the wrong role still counts', async () => {
    const cashier = await staffHeader(CASHIER);
    // The floor PIN is valid but may not co-sign: each try is a counted failure.
    for (let i = 0; i <= TEN_MINUTE_MAX; i += 1) await ROUTES['cashier/fills co-sign'].send(FLOOR.pin, cashier);
    expect((await ROUTES['cashier/fills co-sign'].send(MANAGER.pin, cashier)).statusCode).toBe(429);
    const colleague = await openPinGate(harness.db.client, { staff: MANAGER, venueId: 12 });
    expect(colleague.refusal).toBeNull();
  });

  it('a session with no identity or no room is refused, never waved through', async () => {
    expect((await openPinGate(harness.db.client, { staff: {}, venueId: 12 })).refusal.status).toBe(403);
    expect((await openPinGate(harness.db.client, { staff: CASHIER, venueId: null })).refusal.status).toBe(403);
  });
});
