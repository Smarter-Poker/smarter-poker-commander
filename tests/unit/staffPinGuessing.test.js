/**
 * F2.2 (2026-12-08): an anonymous remote caller cannot brute-force a room's
 * staff PINs. The handler runs against a faithful in-memory copy of the
 * Postgres limiter (fn_rate_limit_hit / fn_rate_limit_blocked) on a fake clock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMemoryDb, mockRes } from './helpers/memoryDb';

const state = { db: null, limiterDown: false, pinChecks: 0 };
const proxy = () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] });

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => proxy() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => proxy() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {}, AuditActions: { AUTH_PIN_VERIFY: 'auth_pin_verify' } }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));

const VENUE = '42';
const GOOD_PIN = '4821';
const MINUTE = 60_000;

/** fn_rate_limit_hit / fn_rate_limit_blocked, as migration 20260807211132 wrote them. */
function installLimiter(db) {
  const rows = new Map();
  const k = (a) => `${a.p_identifier}|${a.p_identifier_type || 'ip'}|${a.p_endpoint}`;
  db.limiterRows = rows;
  db.rpcHandlers.fn_rate_limit_hit = (a) => {
    if (state.limiterDown) return { data: null, error: { message: 'limiter down' } };
    const now = Date.now();
    const r = rows.get(k(a)) || { count: 0, windowStart: now, windowMinutes: a.p_window_minutes, blockedUntil: 0 };
    rows.set(k(a), r);
    if (r.blockedUntil > now) return { data: { allowed: false, reason: 'LOCKED_OUT', retry_after: Math.ceil((r.blockedUntil - now) / 1000) }, error: null };
    if (r.windowStart + r.windowMinutes * MINUTE <= now) { r.count = 1; r.windowStart = now; } else { r.count += 1; }
    r.windowMinutes = a.p_window_minutes;
    if (r.count > a.p_max_requests) {
      r.blockedUntil = now + a.p_lockout_minutes * MINUTE;
      return { data: { allowed: false, reason: 'RATE_LIMITED', retry_after: a.p_lockout_minutes * 60 }, error: null };
    }
    r.blockedUntil = 0;
    return { data: { allowed: true, reason: null, retry_after: 0 }, error: null };
  };
  db.rpcHandlers.fn_rate_limit_blocked = (a) => {
    if (state.limiterDown) return { data: null, error: { message: 'limiter down' } };
    const r = rows.get(k(a));
    const now = Date.now();
    return { data: r && r.blockedUntil > now ? Math.max(1, Math.ceil((r.blockedUntil - now) / 1000)) : 0, error: null };
  };
  db.rpcHandlers.fn_verify_staff_pin = (a) => {
    state.pinChecks += 1;
    return { data: a.p_venue_id === VENUE && a.p_pin === GOOD_PIN ? 500 : null, error: null };
  };
}

let ipCounter = 0;
function attempt({ pin, venue = VENUE, cookie = null, staffSession = null, ip = null, purpose } = {}) {
  ipCounter += 1;
  return {
    method: 'POST',
    headers: {
      'x-forwarded-for': ip || `198.51.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`,
      ...(cookie ? { cookie } : {}),
      ...(staffSession ? { 'x-staff-session': JSON.stringify(staffSession) } : {}),
    },
    socket: {},
    body: { venue_id: venue, pin_code: pin, ...(purpose ? { purpose } : {}) },
  };
}

async function send(req) {
  const { default: handler } = await import('../../pages/api/staff/verify-pin.js');
  const res = mockRes();
  await handler(req, res);
  return res;
}
const cookieOf = (res) => String(res.headers['set-cookie'] || '').split(';')[0] || null;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T12:00:00Z'));
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-test-staff-session-secret';
  state.limiterDown = false;
  state.pinChecks = 0;
  state.db = createMemoryDb({
    commander_staff: [{ id: 500, venue_id: 42, role: 'dealer', is_active: true, display_name: 'Dana Dealer', permissions: {} }],
    poker_venues: [{ id: 42, name: 'Lucky River', commander_tier: 'club' }],
    commander_subscriptions: [],
  });
  installLimiter(state.db);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('legitimate: a room keeps signing staff in', () => {
  it('a terminal that has never signed anyone in gets a session on the first correct PIN, and is enrolled', async () => {
    const res = await send(attempt({ pin: GOOD_PIN }));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.staff).toMatchObject({ id: 500, venue_id: 42, role: 'dealer' });
    expect(typeof res.body.data.staff.sig).toBe('string');
    expect(String(res.headers['set-cookie'])).toMatch(/^cmd_pin_dev_42=[^;]+; Path=\/; Max-Age=7776000; HttpOnly; SameSite=Lax/);
  });

  it('an enrolled terminal is not locked out while outsiders have the venue locked, and its typos do not touch the venue budget', async () => {
    const enrol = await send(attempt({ pin: GOOD_PIN }));
    const cookie = cookieOf(enrol);
    for (let i = 0; i < 30; i++) await send(attempt({ pin: '0000' }));
    expect((await send(attempt({ pin: GOOD_PIN }))).statusCode).toBe(429); // outsiders: locked

    const typo = await send(attempt({ pin: '1111', cookie }));
    expect(typo.statusCode).toBe(200);
    expect(typo.body.data.valid).toBe(false);
    const ok = await send(attempt({ pin: GOOD_PIN, cookie }));
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.valid).toBe(true);
  });

  it('five typos on an enrolled terminal leave an unknown terminal able to sign in', async () => {
    const cookie = cookieOf(await send(attempt({ pin: GOOD_PIN })));
    for (let i = 0; i < 5; i++) await send(attempt({ pin: '2222', cookie, ip: `10.0.0.${i}` }));
    const venueRows = [...state.db.limiterRows.keys()].filter((key) => key.startsWith(`venue:${VENUE}|`));
    expect(venueRows).toHaveLength(0);
    expect((await send(attempt({ pin: GOOD_PIN }))).body.data.valid).toBe(true);
  });

  it('an override prompt inside a signed-in page still works during a venue lock', async () => {
    const { signStaffSession } = await import('../../src/lib/commander/auth.js');
    const session = signStaffSession({ id: 500, role: 'dealer', venue_id: 42 });
    for (let i = 0; i < 30; i++) await send(attempt({ pin: '0000' }));
    const res = await send(attempt({ pin: GOOD_PIN, staffSession: session, purpose: 'override' }));
    expect(res.statusCode).toBe(200);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.staff.override).toBe(true);
  });
});

describe('restricted: an anonymous caller cannot guess a PIN', () => {
  it('30 wrong PINs from 30 addresses produce no session and a lock; the correct PIN is then refused', async () => {
    const answers = [];
    for (let i = 0; i < 30; i++) answers.push(await send(attempt({ pin: String(1000 + i) })));
    expect(answers.some((r) => r.body?.data?.valid)).toBe(false);
    const checked = state.pinChecks;
    expect(checked).toBeLessThanOrEqual(7);
    expect(answers[29].statusCode).toBe(429);
    expect(answers[29].body.error.code).toBe('VENUE_LOCKED_OUT');

    const right = await send(attempt({ pin: GOOD_PIN }));
    expect(right.statusCode).toBe(429);
    expect(right.body.data).toBeUndefined();
    expect(state.pinChecks).toBe(checked); // never reached the PIN check
  });

  it('the lock escalates: two days of guessing as fast as allowed tests at most 70 PINs', async () => {
    // One attempt every 20 seconds for 48 hours, each from a new address.
    for (let i = 0; i < (48 * 3600) / 20; i++) {
      await send(attempt({ pin: String(1000 + (i % 3000)) }));
      vi.advanceTimersByTime(20_000);
    }
    expect(state.pinChecks).toBeGreaterThan(0);
    expect(state.pinChecks).toBeLessThanOrEqual(70);
  });

  it('a limiter that cannot answer refuses the attempt (503) without checking the PIN', async () => {
    state.limiterDown = true;
    const res = await send(attempt({ pin: GOOD_PIN }));
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('LIMITER_UNAVAILABLE');
    expect(state.pinChecks).toBe(0);

    // The same holds for an enrolled terminal: a cookie is not a session.
    state.limiterDown = false;
    const cookie = cookieOf(await send(attempt({ pin: GOOD_PIN })));
    state.limiterDown = true;
    state.pinChecks = 0;
    expect((await send(attempt({ pin: GOOD_PIN, cookie }))).statusCode).toBe(503);
    expect(state.pinChecks).toBe(0);
  });

  it('a wrong PIN and an unknown venue get the identical answer', async () => {
    const wrongPin = await send(attempt({ pin: '0000' }));
    const noVenue = await send(attempt({ pin: GOOD_PIN, venue: '999999' }));
    const junkVenue = await send(attempt({ pin: GOOD_PIN, venue: 'x'.repeat(200) }));
    expect(noVenue.statusCode).toBe(wrongPin.statusCode);
    expect(noVenue.body).toEqual(wrongPin.body);
    expect(junkVenue.statusCode).toBe(wrongPin.statusCode);
    expect(junkVenue.body).toEqual(wrongPin.body);
    expect(wrongPin.headers['set-cookie']).toBeUndefined();
  });

  it('a forged or foreign device cookie is an unknown caller', async () => {
    const { signPinDeviceToken } = await import('../../src/lib/commander/auth.js');
    const otherVenue = signPinDeviceToken('7');
    for (let i = 0; i < 30; i++) await send(attempt({ pin: '0000' }));
    for (const cookie of [`cmd_pin_dev_42=${otherVenue}`, 'cmd_pin_dev_42=AAAAAAAAAAAAAAAA.1765195200000.forged', 'cmd_pin_dev_42=']) {
      const res = await send(attempt({ pin: GOOD_PIN, cookie }));
      expect(res.statusCode).toBe(429);
    }
  });

  it('a device token is bound to its venue and expires', async () => {
    const { signPinDeviceToken, verifyPinDeviceToken } = await import('../../src/lib/commander/auth.js');
    const token = signPinDeviceToken('42');
    expect(verifyPinDeviceToken('42', token)).toMatch(/^[A-Za-z0-9_-]{8,40}$/);
    expect(verifyPinDeviceToken('43', token)).toBe(null);
    expect(verifyPinDeviceToken('42', token, Date.now() + 91 * 24 * 3600 * 1000)).toBe(null);
    expect(verifyPinDeviceToken('42', `${token}x`)).toBe(null);
  });
});
