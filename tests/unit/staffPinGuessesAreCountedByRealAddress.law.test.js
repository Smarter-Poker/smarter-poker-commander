/**
 * STAFF-PIN-GUESSES-ARE-COUNTED-BY-REAL-ADDRESS (2026-12-20) - law test.
 *
 * WHAT WAS WRONG: /api/staff/verify-pin counts attempts per network address
 * (5 a minute for a browser it cannot place) before it checks a PIN. It took
 * the address from the LEFTMOST X-Forwarded-For value, which is whatever the
 * caller typed, so a different header on every request was a new counter on
 * every request and that count never refused anybody. Fifteen other routes
 * (leads, subscription checks, the kiosk routes, self check-in, the time clock
 * PIN burst, member prefill, TV pairing's same-network match, ...) carried the
 * same private one-liner.
 *
 * HOW IT GOT IN: each route wrote its own `x-forwarded-for.split(',')[0]`
 * before the limiter had a rule for the address. PR #790 fixed the rule
 * inside src/lib/apiRateLimit.js only, as a private function, so no route
 * could use it and the copies stayed.
 *
 * THE FIX: the rule lives in src/lib/trustedClientAddress.js (x-real-ip, else
 * the RIGHTMOST forwarded hop, else the socket). The limiter and every route
 * that counts or matches by address import it.
 *
 * Red on the old code: restore the old pages/api/staff/verify-pin.js (and the
 * other routes) and run this file.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createMemoryDb, mockRes } from './helpers/memoryDb';
import { trustedClientAddress } from '../../src/lib/trustedClientAddress';

const ROOT = resolve(__dirname, '../..');
const state = { db: null, pinChecks: 0 };
const proxy = () => new Proxy({}, { get: (_t, prop) => state.db.client[prop] });

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => proxy() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => proxy() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {}, AuditActions: { AUTH_PIN_VERIFY: 'auth_pin_verify' } }));
// The same two-key fake several hundred route tests use for the limiter. The
// address rule must reach the route anyway, which is why it is its own module.
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { write: {} } }));

const VENUE = '42';
const GOOD_PIN = '4821';
const MINUTE = 60_000;
const REAL_ADDRESS = '203.0.113.50';
const BURST_ENDPOINT = 'staff/verify-pin';

/** fn_rate_limit_hit / fn_rate_limit_blocked, as migration 20260807211132 wrote them. */
function installLimiter(db) {
  const rows = new Map();
  const k = (a) => `${a.p_identifier}|${a.p_identifier_type || 'ip'}|${a.p_endpoint}`;
  db.limiterRows = rows;
  db.rpcHandlers.fn_rate_limit_hit = (a) => {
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
    const r = rows.get(k(a));
    const now = Date.now();
    return { data: r && r.blockedUntil > now ? Math.max(1, Math.ceil((r.blockedUntil - now) / 1000)) : 0, error: null };
  };
  db.rpcHandlers.fn_verify_staff_pin = (a) => {
    state.pinChecks += 1;
    return { data: a.p_venue_id === VENUE && a.p_pin === GOOD_PIN ? 500 : null, error: null };
  };
}

function guess(pin, headers) {
  return { method: 'POST', headers, socket: {}, body: { venue_id: VENUE, pin_code: pin } };
}

async function send(req) {
  const { default: handler } = await import('../../pages/api/staff/verify-pin.js');
  const res = mockRes();
  await handler(req, res);
  return res;
}

const burstRows = () => [...state.db.limiterRows.keys()].filter((key) => key.endsWith(`|${BURST_ENDPOINT}`));

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-test-staff-session-secret';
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

describe('a staff PIN guess is counted against the address the platform saw', () => {
  it('guesses that each carry a different spoofed leftmost X-Forwarded-For are refused after the per-address cap', async () => {
    // The cap for a browser the route cannot place is 5 attempts a minute.
    const answers = [];
    for (let i = 0; i < 8; i++) {
      answers.push(await send(guess(`10${String(i).padStart(2, '0')}`, { 'x-forwarded-for': `10.9.${i}.${i + 1}, ${REAL_ADDRESS}` })));
    }
    expect(answers.slice(0, 5).map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    for (const refused of answers.slice(5)) {
      expect(refused.statusCode).toBe(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    }
    // The sixth is refused by the per-address count, before any PIN is checked.
    expect(answers[5].body.error.code).toBe('RATE_LIMITED');
    expect(state.pinChecks).toBe(5);
    // One counter for the one real address, not one per typed header.
    expect(burstRows()).toEqual([`${REAL_ADDRESS}:${VENUE}|ip|${BURST_ENDPOINT}`]);
  });

  it('x-real-ip is the counted address whatever X-Forwarded-For says', async () => {
    const answers = [];
    for (let i = 0; i < 6; i++) {
      answers.push(await send(guess(`20${String(i).padStart(2, '0')}`, {
        'x-real-ip': REAL_ADDRESS,
        'x-forwarded-for': `10.8.${i}.1, 198.51.100.${i + 1}`,
      })));
    }
    expect(answers[4].statusCode).toBe(200);
    expect(answers[5].statusCode).toBe(429);
    expect(burstRows()).toEqual([`${REAL_ADDRESS}:${VENUE}|ip|${BURST_ENDPOINT}`]);
  });

  it('two real addresses still have a count each', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await send(guess('3001', { 'x-forwarded-for': '10.1.1.1, 203.0.113.60' }))).statusCode).toBe(200);
      expect((await send(guess('3002', { 'x-forwarded-for': '10.1.1.1, 203.0.113.61' }))).statusCode).toBe(200);
    }
    expect(burstRows().sort()).toEqual([
      `203.0.113.60:${VENUE}|ip|${BURST_ENDPOINT}`,
      `203.0.113.61:${VENUE}|ip|${BURST_ENDPOINT}`,
    ]);
  });
});

describe('the one address rule', () => {
  it('x-real-ip, else the rightmost forwarded hop, else the socket; never the leftmost value', () => {
    expect(trustedClientAddress({ headers: { 'x-real-ip': ' 203.0.113.9 ', 'x-forwarded-for': '10.0.0.1, 198.51.100.2' } })).toBe('203.0.113.9');
    expect(trustedClientAddress({ headers: { 'x-forwarded-for': '10.0.0.1, 198.51.100.2' } })).toBe('198.51.100.2');
    expect(trustedClientAddress({ headers: { 'x-forwarded-for': ['10.0.0.1', '10.0.0.2, 198.51.100.3'] } })).toBe('198.51.100.3');
    expect(trustedClientAddress({ headers: { 'x-forwarded-for': '198.51.100.4' } })).toBe('198.51.100.4');
    expect(trustedClientAddress({ headers: {}, socket: { remoteAddress: '192.0.2.7' } })).toBe('192.0.2.7');
    expect(trustedClientAddress({ headers: {} })).toBe('unknown');
    expect(trustedClientAddress(undefined)).toBe('unknown');
  });

  it('the limiter uses this function and keeps no copy of its own', () => {
    const limiter = readFileSync(join(ROOT, 'src/lib/apiRateLimit.js'), 'utf8');
    expect(limiter).toMatch(/import \{ trustedClientAddress \} from '\.\/trustedClientAddress';/);
    expect(limiter).not.toMatch(/headers\??\.?\[['"]x-forwarded-for['"]\]/);
    expect(limiter).not.toMatch(/headers\??\.?\[['"]x-real-ip['"]\]/);
  });

  // Files that read the raw header to RECORD an address on an audit row. They
  // refuse, count and match nothing by it. A new route that needs the caller's
  // address imports trustedClientAddress; it is never added here.
  const RECORD_ONLY = new Set([
    'pages/api/qr-scan.js',
    'pages/api/analytics/churn-outreach.js',
    'pages/api/compliance/lawful-erasure.js',
    'pages/api/admin/owner-staff-pin.js',
    'src/lib/commander/exportPermissions.js',
  ]);

  it('no route or library reads X-Forwarded-For for itself', () => {
    const offenders = [];
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { walk(full); continue; }
        if (!/\.(?:js|jsx|ts|tsx|mjs)$/.test(entry.name)) continue;
        const rel = relative(ROOT, full).split('\\').join('/');
        if (rel === 'src/lib/trustedClientAddress.js' || RECORD_ONLY.has(rel)) continue;
        if (/\[\s*['"]x-forwarded-for['"]\s*\]|\.get\(\s*['"]x-forwarded-for['"]\s*\)/i.test(readFileSync(full, 'utf8'))) offenders.push(rel);
      }
    };
    walk(join(ROOT, 'pages'));
    walk(join(ROOT, 'src'));
    expect(offenders).toEqual([]);
  });
});
