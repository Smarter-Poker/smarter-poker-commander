/**
 * F2.8 (2026-12-08, wave 2): a staff session minted from a Smarter.Poker
 * sign-in must end when that sign-in ends. Before this a copied
 * `commander_staff` value kept working for up to a day after sign-out,
 * password change or force-logout.
 *
 * Real auth.js, real issuer routes, in-memory database. The liveness function
 * (public.fn_ca_player_session_live) is emulated: a session id is live until
 * the test revokes it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), logAudit: vi.fn(async () => {}), AuditActions: {} }));
vi.mock('../../src/lib/serverAuth', () => ({
  verifySupabaseJwt: async (token) => {
    try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')); } catch { return null; }
  },
}));
// The pre-fix comparison runs the same cases against origin/main's auth.js.
if (process.env.W2C_AUTH) {
  vi.doMock('../../src/lib/commander/auth', async () => import(/* @vite-ignore */ process.env.W2C_AUTH));
}

const auth = await import(process.env.W2C_AUTH || '../../src/lib/commander/auth');
const { default: verifyRoute } = await import('../../pages/api/staff-session/verify.js');
const { default: checkSubscription } = await import(process.env.W2C_CHECKSUB || '../../pages/api/check-subscription.js');
const { default: renewRoute } = await import(process.env.W2C_RENEW || '../../pages/api/staff-session/renew.js');

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const SID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const jwt = (sub, session_id) => `h.${Buffer.from(JSON.stringify({ sub, session_id })).toString('base64url')}.s`;
const header = (session) => ({ 'x-staff-session': JSON.stringify(session) });

let revoked;
let livenessDown;
let livenessCalls;
beforeEach(() => {
  revoked = new Set();
  livenessDown = false;
  livenessCalls = 0;
  harness.reset({
    commander_staff: [
      staffRow('owner-row', 12, 'owner', { user_id: OWNER_ID, linked_user_id: OWNER_ID }),
      staffRow('pin-floor', 12, 'floor'),
    ],
    commander_subscriptions: [{ id: 'sub-1', venue_id: 12, owner_id: OWNER_ID, status: 'active', created_at: '2026-01-01' }],
    poker_venues: [{ id: 12, name: 'Test Room' }],
  });
  harness.db.users[jwt(OWNER_ID, SID_A)] = { id: OWNER_ID, email: 'owner@example.invalid', user_metadata: {} };
  harness.db.users[jwt(OWNER_ID, SID_B)] = { id: OWNER_ID, email: 'owner@example.invalid', user_metadata: {} };
  harness.db.rpcHandlers.fn_ca_player_session_live = (a) => {
    livenessCalls += 1;
    if (livenessDown) return { data: null, error: { message: 'function unavailable' } };
    return { data: !revoked.has(a.p_session_id), error: null };
  };
});

async function mintOwnerSession(sid) {
  const res = await call(checkSubscription, { method: 'POST', body: {}, headers: { authorization: `Bearer ${jwt(OWNER_ID, sid)}` } });
  expect(res.statusCode).toBe(200);
  return res.body.staff_session;
}
const use = (session) => call(verifyRoute, { method: 'GET', headers: header(session) });

describe('restricted: the staff session ends with the sign-in that minted it', () => {
  it('after the sign-in is revoked, the old staff session is refused with 401', async () => {
    const session = await mintOwnerSession(SID_A);
    expect((await use(session)).statusCode).toBe(200);
    revoked.add(SID_A);
    vi.setSystemTime(Date.now() + 31_000); // past the short "alive" memory
    try {
      const res = await use(session);
      expect(res.statusCode).toBe(401);
      expect(res.body.error.code).toBe('SESSION_EXPIRED');
    } finally { vi.useRealTimers(); }
  });

  it('a session whose sign-in was already gone when first seen is refused at once', async () => {
    const session = await mintOwnerSession(SID_A);
    revoked.add(SID_A);
    expect((await use(session)).statusCode).toBe(401);
  });

  it('when liveness cannot be read the answer is 503, never "allowed"', async () => {
    const session = await mintOwnerSession(SID_A);
    livenessDown = true;
    const res = await use(session);
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('SESSION_CHECK_UNAVAILABLE');
  });

  it('the binding cannot be stripped from, swapped in, or added to a signed session', async () => {
    const session = await mintOwnerSession(SID_A);
    expect(session.sid).toBe(SID_A);
    revoked.add(SID_A);
    const { sid: _gone, ...stripped } = session;
    expect((await use(stripped)).statusCode).toBe(401);
    expect((await use({ ...session, sid: SID_B })).statusCode).toBe(401);
    const unbound = auth.signStaffSession({ user_id: OWNER_ID, venue_id: 12, role: 'owner' });
    expect((await use({ ...unbound, sid: SID_B })).statusCode).toBe(401);
  });

  it('renewing with a revoked sign-in yields a session that is still refused', async () => {
    const session = await mintOwnerSession(SID_A);
    revoked.add(SID_A);
    const renewed = await call(renewRoute, { method: 'POST', body: { session }, headers: { authorization: `Bearer ${jwt(OWNER_ID, SID_A)}` } });
    expect(renewed.statusCode).toBe(200);
    expect((await use(renewed.body.staff_session)).statusCode).toBe(401);
  });
});

describe('legitimate', () => {
  it('an owner works on a live sign-in, and polling does not ask the database every time', async () => {
    const session = await mintOwnerSession(SID_A);
    for (let i = 0; i < 5; i += 1) expect((await use(session)).statusCode).toBe(200);
    expect(livenessCalls).toBe(1);
  });

  it('silent re-mint: after signing in again, renewal binds the session to the new sign-in', async () => {
    const session = await mintOwnerSession(SID_A);
    revoked.add(SID_A);
    const renewed = await call(renewRoute, { method: 'POST', body: { session }, headers: { authorization: `Bearer ${jwt(OWNER_ID, SID_B)}` } });
    expect(renewed.statusCode).toBe(200);
    expect(renewed.body.staff_session.sid).toBe(SID_B);
    expect((await use(renewed.body.staff_session)).statusCode).toBe(200);
  });

  it('a session issued before binding existed keeps working until its own expiry, and is bound on renewal', async () => {
    const old = auth.signStaffSession({ user_id: OWNER_ID, venue_id: 12, role: 'owner' });
    expect(old.sid).toBeUndefined();
    expect((await use(old)).statusCode).toBe(200);
    expect(livenessCalls).toBe(0);
    const renewed = await call(renewRoute, { method: 'POST', body: { session: old }, headers: { authorization: `Bearer ${jwt(OWNER_ID, SID_A)}` } });
    expect(renewed.body.staff_session.sid).toBe(SID_A);
  });

  it('a PIN terminal session has no parent sign-in and is never asked about one', async () => {
    const pin = auth.signStaffSession({ id: 'pin-floor', venue_id: 12, role: 'floor' });
    livenessDown = true;
    expect((await use(pin)).statusCode).toBe(200);
    expect(livenessCalls).toBe(0);
  });
});
