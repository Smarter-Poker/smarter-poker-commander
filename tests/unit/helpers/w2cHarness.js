/**
 * Wave 2 (2026-12-08) handler-test harness: the in-memory database behind the
 * REAL auth.js, so a test signs a real staff session and the guard re-reads
 * the staff row exactly as production does.
 *
 * Usage (top of a test file, before importing any route):
 *
 *   import { harness } from './helpers/w2cHarness';
 *   vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
 *   vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
 */
import { createMemoryDb, mockRes } from './memoryDb';

process.env.COMMANDER_STAFF_SESSION_SECRET = 'w2c-test-staff-session-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'w2c-test-service-key';
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid';

export const harness = {
  db: createMemoryDb(),
  /** A stable client object: route modules cache the client they are given. */
  client() {
    return new Proxy({}, { get: (_t, prop) => harness.db.client[prop] });
  },
  reset(seed = {}) {
    harness.db = createMemoryDb(seed);
    // upsert(payload, { onConflict: 'col' }) replaces the row that already has
    // that key, as PostgREST does; the base mock always appends.
    const db = harness.db;
    const baseFrom = db.client.from;
    db.client.from = (name) => {
      const builder = baseFrom(name);
      const baseUpsert = builder.upsert;
      builder.upsert = (payload, options) => {
        const cols = options && typeof options.onConflict === 'string' ? options.onConflict.split(',').map((c) => c.trim()) : null;
        if (cols && options.ignoreDuplicates) {
          // ON CONFLICT DO NOTHING, decided when the row is written, as the
          // database does: the row that is there stays and nothing comes back.
          db.uniqueKeys = { ...(db.uniqueKeys || {}), [name]: cols };
          const written = builder.insert(payload).select();
          const single = written.maybeSingle.bind(written);
          const nothing = (res) => (String(res?.error?.code) === '23505' ? { data: null, error: null } : res);
          const settled = {
            select: () => settled,
            maybeSingle: () => ({ then: (ok, bad) => single().then(nothing).then(ok, bad) }),
            then: (ok, bad) => written.then(nothing).then(ok, bad),
          };
          return settled;
        }
        if (cols && !Array.isArray(payload)) {
          const rows = (db.tables[name] = db.tables[name] || []);
          const hit = rows.find((r) => cols.every((c) => String(r[c]) === String(payload[c])));
          if (hit) {
            Object.assign(hit, payload);
            db.writes.push({ table: name, op: 'upsert', payload });
            const done = { data: [{ ...hit }], error: null };
            const settled = {
              select: () => settled,
              maybeSingle: () => ({ then: (ok, bad) => Promise.resolve({ data: { ...hit }, error: null }).then(ok, bad) }),
              then: (ok, bad) => Promise.resolve(done).then(ok, bad),
            };
            return settled;
          }
        }
        return baseUpsert(payload);
      };
      return builder;
    };
    return harness.db;
  },
};

export { mockRes };

export async function staffHeader(row) {
  const { signStaffSession } = await import('../../../src/lib/commander/auth');
  return { 'x-staff-session': JSON.stringify(signStaffSession({ id: row.id, venue_id: row.venue_id, role: row.role })) };
}

export async function call(handler, { method = 'GET', query = {}, body = undefined, headers = {} } = {}) {
  const res = mockRes();
  await handler({ method, query, body, headers, socket: { remoteAddress: '203.0.113.9' }, cookies: {} }, res);
  return res;
}

export const staffRow = (id, venue_id, role, extra = {}) => ({
  id, venue_id, role, is_active: true, linked_user_id: null, user_id: null, display_name: `${role} ${id}`, permissions: {}, ...extra,
});

/**
 * fn_rate_limit_hit / fn_rate_limit_blocked as the database implements them
 * (same emulation as staffPinGuessing.test.js), and fn_verify_staff_pin over
 * the `pin` field of the seeded commander_staff rows. `limiter.down = true`
 * makes both limiter functions error.
 */
export function installPinLimiter(db) {
  const MINUTE = 60_000;
  const rows = new Map();
  const limiter = { rows, down: false, pinChecks: 0 };
  const k = (a) => `${a.p_identifier}|${a.p_identifier_type || 'ip'}|${a.p_endpoint}`;
  const ALLOWED_IDENTIFIER_TYPES = new Set(['user', 'ip', 'api_key', 'venue']);
  // Pre-existing non-PIN onboarding callers outside Phase 4 scope that assert
  // legacy identifier_type strings in their own test suites; remove each entry
  // once its owning onboarding PR updates them to schema-valid values.
  const LEGACY_NON_PIN_IDENTIFIER_TYPE_ALLOWLIST = new Map([
    ['commander/member-invite-sms:phone', 'phone'],
    ['commander/member-invite-email:member', 'member'],
  ]);
  db.rpcHandlers.fn_rate_limit_hit = (a) => {
    if (limiter.down) return { data: null, error: { message: 'limiter down' } };
    const idType = a.p_identifier_type || 'ip';
    const isLegacyAllowlisted = LEGACY_NON_PIN_IDENTIFIER_TYPE_ALLOWLIST.get(a.p_endpoint) === idType;
    if (!ALLOWED_IDENTIFIER_TYPES.has(idType) && !isLegacyAllowlisted) {
      return {
        data: null,
        error: {
          code: '23514',
          message: 'new row for relation "commander_rate_limits" violates check constraint "commander_rate_limits_identifier_type_check"',
        },
      };
    }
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
    if (limiter.down) return { data: null, error: { message: 'limiter down' } };
    const r = rows.get(k(a));
    const now = Date.now();
    return { data: r && r.blockedUntil > now ? Math.max(1, Math.ceil((r.blockedUntil - now) / 1000)) : 0, error: null };
  };
  // check_rate_limit_strict (fixed window, never decremented): the
  // platform-wide SMS ceiling shared with the World Hub (2026-12-11).
  const strict = new Map();
  limiter.strict = strict;
  db.rpcHandlers.check_rate_limit_strict = (a) => {
    if (limiter.down) return { data: null, error: { message: 'limiter down' } };
    const n = (strict.get(a.p_key) || 0) + 1;
    strict.set(a.p_key, n);
    return { data: n <= a.p_limit, error: null };
  };
  db.rpcHandlers.fn_verify_staff_pin = (a) => {
    limiter.pinChecks += 1;
    const hit = (db.tables.commander_staff || []).find((s) => String(s.venue_id) === String(a.p_venue_id) && s.pin && s.pin === a.p_pin && s.is_active !== false);
    return { data: hit ? hit.id : null, error: null };
  };
  return limiter;
}
