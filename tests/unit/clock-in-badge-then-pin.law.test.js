/**
 * Owner rule 2026-12-22: clocking in takes the badge and then that person's
 * PIN. A PIN alone no longer opens a shift, a badge alone no longer opens a
 * shift, and somebody else's PIN does not open it either. Clocking out still
 * takes a PIN alone. Real handler, real auth.js, in-memory database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), logAudit: vi.fn(async () => {}), AuditActions: {} }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: timeClock } = await import('../../pages/api/time-clock.js');

const DEALER = staffRow('dealer-1', 12, 'dealer', { pin: '4821', qr_code: 'STAFF-12-DEALERONE' });
const OTHER = staffRow('dealer-2', 12, 'dealer', { pin: '7392', qr_code: 'STAFF-12-DEALERTWO' });
const FLOOR = staffRow('floor-1', 12, 'floor', { pin: '2222', qr_code: 'STAFF-12-FLOORONE' });

let limiter;
let headers;
beforeEach(async () => {
  harness.reset({
    commander_staff: [DEALER, OTHER, FLOOR],
    poker_venues: [{ id: 12, name: 'Test Room' }],
    commander_time_clock: [],
    commander_members: [],
  });
  limiter = installPinLimiter(harness.db);
  headers = await staffHeader(FLOOR);
});

const punch = (body) => call(timeClock, { method: 'POST', headers, body: { venue_id: 12, ...body } });
const shifts = () => harness.db.tables.commander_time_clock || [];
const openShiftFor = (id, minutesAgo = 60) => {
  harness.db.tables.commander_time_clock.push({
    id: `shift-${id}`, venue_id: 12, staff_id: id, clock_in: new Date(Date.now() - minutesAgo * 60000).toISOString(),
    clock_out: null, break_minutes: 0, break_start: null, notes: null,
  });
};

describe('clocking in takes the badge and then the PIN', () => {
  it('a PIN alone does not open a shift and says to scan the badge first', async () => {
    const res = await punch({ pin_code: DEALER.pin });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('BADGE_REQUIRED');
    expect(res.body.error).toBe('Scan Your Badge First, Then Enter Your PIN To Clock In');
    expect(shifts()).toHaveLength(0);
  });

  it('a PIN alone does not open a shift when clock_in is asked for by name', async () => {
    const res = await punch({ pin_code: DEALER.pin, action: 'clock_in' });
    expect(res.body.code).toBe('BADGE_REQUIRED');
    expect(shifts()).toHaveLength(0);
  });

  it('a badge alone does not open a shift: it names the person and asks for their PIN', async () => {
    const res = await punch({ qr_code: DEALER.qr_code });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('PIN_REQUIRED');
    expect(res.body.data.staff_name).toBe(DEALER.display_name);
    expect(shifts()).toHaveLength(0);
    expect(limiter.pinChecks).toBe(0);
  });

  it('the badge and then that person\'s PIN clock them in', async () => {
    const res = await punch({ qr_code: DEALER.qr_code, pin_code: DEALER.pin });
    expect(res.statusCode).toBe(201);
    expect(res.body.data.action).toBe('clock_in');
    expect(shifts()).toHaveLength(1);
    expect(shifts()[0].staff_id).toBe(DEALER.id);
  });

  it('a badge with somebody else\'s real PIN is refused, opens nothing and spends a guess', async () => {
    const res = await punch({ qr_code: DEALER.qr_code, pin_code: OTHER.pin });
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('PIN_BADGE_MISMATCH');
    expect(shifts()).toHaveLength(0);
    // Eight more and the session is locked out, exactly as for unknown PINs.
    for (let i = 0; i < 8; i += 1) await punch({ qr_code: DEALER.qr_code, pin_code: OTHER.pin });
    const locked = await punch({ qr_code: DEALER.qr_code, pin_code: DEALER.pin });
    expect(locked.statusCode).toBe(429);
    expect(shifts()).toHaveLength(0);
  });

  it('a badge with a PIN that belongs to nobody is refused in the same words', async () => {
    const res = await punch({ qr_code: DEALER.qr_code, pin_code: '6604' });
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('PIN_BADGE_MISMATCH');
    expect(shifts()).toHaveLength(0);
  });

  it('an unknown badge is refused before any PIN is checked', async () => {
    const res = await punch({ qr_code: 'STAFF-12-NOBODY', pin_code: DEALER.pin });
    expect(res.statusCode).toBe(404);
    expect(limiter.pinChecks).toBe(0);
    expect(shifts()).toHaveLength(0);
  });
});

describe('clocking out still takes a PIN alone', () => {
  it('a PIN alone clocks out a person who is on shift', async () => {
    openShiftFor(DEALER.id);
    const res = await punch({ pin_code: DEALER.pin });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.action).toBe('clock_out');
    expect(shifts()[0].clock_out).toBeTruthy();
  });

  it('a badge alone still clocks out a person who is on shift', async () => {
    openShiftFor(DEALER.id);
    const res = await punch({ qr_code: DEALER.qr_code });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.action).toBe('clock_out');
  });

  it('badge and PIN together also clock out, and a second scan then needs the PIN again to clock in', async () => {
    openShiftFor(DEALER.id);
    const out = await punch({ qr_code: DEALER.qr_code, pin_code: DEALER.pin });
    expect(out.body.data.action).toBe('clock_out');
    const again = await punch({ qr_code: DEALER.qr_code });
    expect(again.body.code).toBe('PIN_REQUIRED');
  });
});

describe('the screens follow the same rule', () => {
  const page = readFileSync(new URL('../../pages/commander/time-clock.js', import.meta.url), 'utf8');
  const tablets = readFileSync(new URL('../../pages/commander/table-tablets.js', import.meta.url), 'utf8');

  it('the Time Clock holds a scanned badge for its PIN and sends the two together', () => {
    expect(page).toMatch(/data\?\.code === 'PIN_REQUIRED' && scannedCode/);
    expect(page).toMatch(/holdBadgeForPin\(scannedCode/);
    expect(page).toMatch(/const qr_code = scannedCode \|\| heldBadge\?\.code \|\| null/);
    expect(page).toMatch(/BADGE_HOLD_MS/);
    expect(page).toMatch(/Clocking In\? Scan Your Badge First/);
    expect(page).not.toMatch(/Automatically Clocks You In Or Out/);
  });

  it('a table tablet never opens a shift by itself', () => {
    expect(tablets).not.toMatch(/api\/commander\/time-clock/);
    expect(tablets).toMatch(/Clock In At The Time Clock: Scan Badge, Then Enter PIN/);
  });
});
