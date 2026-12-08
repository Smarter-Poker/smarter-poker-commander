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
