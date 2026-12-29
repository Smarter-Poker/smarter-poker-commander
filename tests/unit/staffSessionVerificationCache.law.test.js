/**
 * Staff session verification coalescing, bounded short-TTL cache, defensive
 * immutability, and immediate mutation invalidation law suite.
 *
 * Root-cause provenance:
 *  - e8ddb801ef (2026-07-26) and 20d32ec6ea (2026-08-19) moved verifyStaffSession
 *    and requireStaff into local src/lib/commander/auth.js with synchronous HMAC
 *    verification + per-request commander_staff / commander_subscriptions queries,
 *    with zero in-flight coalescing and zero short-TTL caching.
 *  - Dashboard loads and polling endpoints fired 6-12 concurrent requests carrying
 *    identical signed x-staff-session headers (~69,920 redundant DB calls/day).
 *
 * Security invariants pinned here:
 *  1. HMAC signature and session_ts TTL checks execute synchronously BEFORE any
 *     cache read, coalescer attachment, or database/RPC call.
 *  2. Concurrent identical lookups coalesce into 1 in-flight query and cache
 *     positive verifications for 15s (bounded at MAX_CACHE_ENTRIES = 512 LRU).
 *  3. Returned staff objects and nested permissions are defensively cloned so
 *     caller mutations never poison concurrent or subsequent reads.
 *  4. Transient DB errors and negative (INVALID_STAFF) results are never cached.
 *  5. Every commander_staff (and subscription status) mutation route invokes
 *     invalidateCommanderStaffCache so role changes, PIN rotations, and
 *     deactivations take effect <1ms later in-process.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { harness, call, staffHeader, staffRow, installPinLimiter } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { read: {}, write: {}, auth: {} },
}));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => {}),
  logAudit: vi.fn(async () => {}),
  AuditActions: { STAFF_ADD: 'staff_add', STAFF_UPDATE: 'staff_update', STAFF_REMOVE: 'staff_remove' },
}));

const auth = await import('../../src/lib/commander/auth.js');
const { default: staffIdHandler } = await import('../../pages/api/staff/[id].js');
const { default: staffIndexHandler } = await import('../../pages/api/staff/index.js');
const { default: changePinHandler } = await import('../../pages/api/staff/change-pin.js');

const ROOT = path.resolve(import.meta.dirname, '../..');
const VENUE_A = 101;
const VENUE_B = 202;
const OWNER_USER = '11111111-1111-4111-8111-111111111111';
const MANAGER_USER = '22222222-2222-4222-8222-222222222222';
const SUB_ONLY_OWNER = '33333333-3333-4333-8333-333333333333';
const SID_LIVE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeReq(session, extraHeaders = {}) {
  return {
    headers: {
      ...(session !== undefined ? { 'x-staff-session': typeof session === 'string' ? session : JSON.stringify(session) } : {}),
      ...extraHeaders,
    },
  };
}

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; this.headersSent = true; return this; },
  };
}

let tableReads;
let queryDelayMs;
let failTables;
let rpcCalls;

function seedHarness() {
  tableReads = { commander_staff: 0, commander_subscriptions: 0 };
  queryDelayMs = 0;
  failTables = new Set();
  rpcCalls = 0;

  const db = harness.reset({
    poker_venues: [
      { id: VENUE_A, name: 'Alpha Poker Club' },
      { id: VENUE_B, name: 'Bravo Poker Club' },
    ],
    commander_staff: [
      staffRow('staff-owner-a', VENUE_A, 'owner', {
        user_id: OWNER_USER,
        linked_user_id: OWNER_USER,
        permissions: { manage_billing: true, manage_staff: true },
        pin: '7391',
      }),
      staffRow('staff-mgr-a', VENUE_A, 'manager', {
        user_id: MANAGER_USER,
        linked_user_id: MANAGER_USER,
        permissions: { manage_staff: true, view_reports: true },
        pin: '4826',
      }),
      staffRow('staff-floor-a', VENUE_A, 'floor', {
        permissions: { manage_waitlist: true },
        pin: '5914',
      }),
      staffRow('staff-floor-b', VENUE_B, 'floor', {
        permissions: { manage_waitlist: true },
        pin: '6183',
      }),
    ],
    commander_subscriptions: [
      { id: 'sub-a', venue_id: VENUE_A, owner_id: OWNER_USER, status: 'active' },
      { id: 'sub-only', venue_id: VENUE_B, owner_id: SUB_ONLY_OWNER, status: 'active' },
    ],
    commander_dealers: [],
    commander_members: [],
  });

  installPinLimiter(db);
  db.users['bearer-mgr'] = { id: MANAGER_USER, email: 'mgr@example.invalid' };
  db.users['bearer-owner'] = { id: OWNER_USER, email: 'owner@example.invalid' };
  db.rpcHandlers.fn_ca_player_session_live = () => {
    rpcCalls += 1;
    return { data: true, error: null };
  };
  db.rpcHandlers.fn_staff_pin_taken = ({ p_venue_id, p_pin, p_exclude_id }) => {
    const hit = (db.tables.commander_staff || []).find(
      (s) =>
        String(s.venue_id) === String(p_venue_id) &&
        String(s.id) !== String(p_exclude_id || '') &&
        s.pin === p_pin &&
        s.is_active !== false
    );
    return { data: Boolean(hit), error: null };
  };

  const rawFrom = db.client.from;
  db.client.from = (table) => {
    const builder = rawFrom(table);
    const wrapTerminal = (origFn, isSelectCounter) => (...args) => {
      if (isSelectCounter && (table === 'commander_staff' || table === 'commander_subscriptions')) {
        tableReads[table] += 1;
      }
      if (isSelectCounter && failTables.has(table)) {
        const errRes = { data: null, error: { message: `${table} transient timeout` } };
        return {
          then: (ok, bad) =>
            (queryDelayMs > 0
              ? new Promise((r) => setTimeout(() => r(errRes), queryDelayMs))
              : Promise.resolve(errRes)
            ).then(ok, bad),
        };
      }
      const next = origFn.apply(builder, args);
      if (queryDelayMs <= 0) return next;
      return {
        then: (ok, bad) =>
          new Promise((resolve, reject) => {
            setTimeout(() => Promise.resolve(next).then(resolve, reject), queryDelayMs);
          }).then(ok, bad),
      };
    };

    let op = 'select';
    for (const writeOp of ['insert', 'update', 'upsert', 'delete']) {
      const origWrite = builder[writeOp];
      if (typeof origWrite === 'function') {
        builder[writeOp] = (...a) => {
          op = writeOp;
          return origWrite.apply(builder, a);
        };
      }
    }
    const origMaybeSingle = builder.maybeSingle;
    builder.maybeSingle = (...a) => wrapTerminal(origMaybeSingle, op === 'select')(...a);
    const origThen = builder.then;
    builder.then = (ok, bad) => wrapTerminal(() => ({ then: origThen.bind(builder) }), op === 'select')().then(ok, bad);
    return builder;
  };

  if (typeof auth.clearCommanderStaffCacheForTests === 'function') {
    auth.clearCommanderStaffCacheForTests();
  }
}

beforeEach(() => {
  vi.useRealTimers();
  seedHarness();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('commander_staff verification coalescing & bounded short-TTL cache', () => {
  it('exports cache constants and invalidation helpers from src/lib/commander/auth.js', () => {
    expect(auth.STAFF_VERIFY_CACHE_TTL_MS).toBe(15_000);
    expect(auth.STAFF_VERIFY_CACHE_MAX_ENTRIES).toBe(512);
    expect(typeof auth.invalidateCommanderStaffCache).toBe('function');
    expect(typeof auth.clearCommanderStaffCacheForTests).toBe('function');
  });

  it('coalesces 10 concurrent Path 1 PIN verifyStaffSession calls into 1 query and serves subsequent calls within 15s with 0 queries', async () => {
    queryDelayMs = 15;
    const pinSession = auth.signStaffSession({ id: 'staff-floor-a', venue_id: VENUE_A, role: 'floor' });

    const concurrent = await Promise.all(
      Array.from({ length: 10 }, () => auth.verifyStaffSession(makeReq(pinSession)))
    );

    for (const r of concurrent) {
      expect(r.error).toBeUndefined();
      expect(r.staff?.id).toBe('staff-floor-a');
      expect(r.staff?.role).toBe('floor');
    }
    expect(tableReads.commander_staff).toBe(1);

    // 5 subsequent calls within 15s TTL hit 0 additional Supabase queries
    queryDelayMs = 0;
    for (let i = 0; i < 5; i += 1) {
      const cached = await auth.verifyStaffSession(makeReq(pinSession));
      expect(cached.error).toBeUndefined();
      expect(cached.staff?.id).toBe('staff-floor-a');
    }
    expect(tableReads.commander_staff).toBe(1);

    // Advancing past 15s expires the TTL and re-verifies against Supabase
    const baseNow = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(baseNow + 15_001);
    const refreshed = await auth.verifyStaffSession(makeReq(pinSession));
    expect(refreshed.error).toBeUndefined();
    expect(refreshed.staff?.id).toBe('staff-floor-a');
    expect(tableReads.commander_staff).toBe(2);
  });

  it('coalesces 10 concurrent Path 2 owner verifyStaffSession calls (both staff-backed and subscription-fallback) into 1 lookup', async () => {
    queryDelayMs = 15;
    const ownerSession = auth.signStaffSession({
      user_id: OWNER_USER,
      venue_id: VENUE_A,
      role: 'owner',
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => auth.verifyStaffSession(makeReq(ownerSession)))
    );
    for (const r of results) {
      expect(r.error).toBeUndefined();
      expect(r.staff?.id).toBe('staff-owner-a');
      expect(r.staff?.role).toBe('owner');
    }
    expect(tableReads.commander_staff).toBe(1);
    expect(tableReads.commander_subscriptions).toBe(0);

    // Follow-up within 15s hits 0 queries
    const cached = await auth.verifyStaffSession(makeReq(ownerSession));
    expect(cached.staff?.id).toBe('staff-owner-a');
    expect(tableReads.commander_staff).toBe(1);

    // Subscription-fallback owner (no commander_staff row at VENUE_B)
    const subOwnerA = auth.signStaffSession({
      user_id: SUB_ONLY_OWNER,
      venue_id: VENUE_B,
      role: 'owner',
      display_name: 'Club Founder',
    });
    const subOwnerB = auth.signStaffSession({
      user_id: SUB_ONLY_OWNER,
      venue_id: VENUE_B,
      role: 'owner',
    });

    const subResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        auth.verifyStaffSession(makeReq(idx % 2 === 0 ? subOwnerA : subOwnerB))
      )
    );
    expect(tableReads.commander_staff).toBe(2);
    expect(tableReads.commander_subscriptions).toBe(1);
    expect(subResults[0].staff?.role).toBe('owner');
    expect(subResults[0].staff?.display_name).toBe('Club Founder');
    expect(subResults[1].staff?.display_name).toBe('Owner');
  });

  it('coalesces concurrent requireStaff calls and enforces allowedRoles per call on cached entries', async () => {
    queryDelayMs = 15;
    const req = { headers: { authorization: 'Bearer bearer-mgr' } };

    const batch = await Promise.all(
      Array.from({ length: 10 }, () => auth.requireStaff(req, makeRes(), VENUE_A, ['owner', 'manager']))
    );
    for (const s of batch) {
      expect(s?.id).toBe('staff-mgr-a');
    }
    expect(tableReads.commander_staff).toBe(1);

    // Cached entry still refuses disallowed role check
    queryDelayMs = 0;
    const resForbidden = makeRes();
    const denied = await auth.requireStaff(req, resForbidden, VENUE_A, ['owner']);
    expect(denied).toBeNull();
    expect(resForbidden.statusCode).toBe(403);
    expect(tableReads.commander_staff).toBe(1);
  });

  it('returns defensively cloned staff and permissions so caller mutations never poison concurrent or cached reads', async () => {
    queryDelayMs = 10;
    const mgrPinSession = auth.signStaffSession({ id: 'staff-mgr-a', venue_id: VENUE_A, role: 'manager' });

    const [r1, r2] = await Promise.all([
      auth.verifyStaffSession(makeReq(mgrPinSession)),
      auth.verifyStaffSession(makeReq(mgrPinSession)),
    ]);

    // Mutate r1 aggressively (privilege escalation attempt in-memory)
    r1.staff.role = 'owner';
    r1.staff.venue_id = 9999;
    r1.staff.permissions.manage_billing = true;
    r1.staff.permissions.all = true;

    expect(r2.staff.role).toBe('manager');
    expect(r2.staff.venue_id).toBe(VENUE_A);
    expect(r2.staff.permissions.manage_billing).toBeUndefined();
    expect(r2.staff.permissions.all).toBeUndefined();

    queryDelayMs = 0;
    const r3 = await auth.verifyStaffSession(makeReq(mgrPinSession));
    expect(r3.staff.role).toBe('manager');
    expect(r3.staff.venue_id).toBe(VENUE_A);
    expect(r3.staff.permissions).toEqual({ manage_staff: true, view_reports: true });
    expect(tableReads.commander_staff).toBe(1);
  });

  it('enforces HMAC signature and session_ts TTL synchronously BEFORE cache lookup or any Supabase/RPC query', async () => {
    // Prime cache with a valid session first
    const validPin = auth.signStaffSession({ id: 'staff-floor-a', venue_id: VENUE_A, role: 'floor' });
    const validOwner = auth.signStaffSession({
      user_id: OWNER_USER,
      venue_id: VENUE_A,
      role: 'owner',
      sid: SID_LIVE,
    });
    expect((await auth.verifyStaffSession(makeReq(validPin))).staff?.id).toBe('staff-floor-a');
    expect((await auth.verifyStaffSession(makeReq(validOwner))).staff?.id).toBe('staff-owner-a');

    const readsAfterPrime = tableReads.commander_staff;
    const rpcsAfterPrime = rpcCalls;

    // 1. Tampered signature referencing the warm cached staff id
    const tampered = { ...validPin, role: 'owner' };
    const rTampered = await auth.verifyStaffSession(makeReq(tampered));
    expect(rTampered.error?.status).toBe(401);
    expect(rTampered.error?.code).toBe('SESSION_EXPIRED');

    // 2. Expired PIN session_ts (> 12h) referencing the warm cached staff id
    const expiredPin = auth.signStaffSession({
      id: 'staff-floor-a',
      venue_id: VENUE_A,
      role: 'floor',
      session_ts: Date.now() - auth.STAFF_SESSION_TTLS.PIN_SESSION_TTL_MS - 1000,
    });
    const rExpiredPin = await auth.verifyStaffSession(makeReq(expiredPin));
    expect(rExpiredPin.error?.status).toBe(401);
    expect(rExpiredPin.error?.code).toBe('SESSION_EXPIRED');

    // 3. Expired Owner session_ts (> 24h) WITH an uncached sid referencing the warm cached owner
    const expiredOwner = auth.signStaffSession({
      user_id: OWNER_USER,
      venue_id: VENUE_A,
      role: 'owner',
      sid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      session_ts: Date.now() - auth.STAFF_SESSION_TTLS.OWNER_SESSION_TTL_MS - 1000,
    });
    const rExpiredOwner = await auth.verifyStaffSession(makeReq(expiredOwner));
    expect(rExpiredOwner.error?.status).toBe(401);
    expect(rExpiredOwner.error?.code).toBe('SESSION_EXPIRED');

    expect(tableReads.commander_staff).toBe(readsAfterPrime);
    expect(rpcCalls).toBe(rpcsAfterPrime);
  });

  it('supports selective staffId, userId, venueId, full invalidation, and prevents stale in-flight cache writeback', async () => {
    const floorPinA = auth.signStaffSession({ id: 'staff-floor-a', venue_id: VENUE_A, role: 'floor' });
    const mgrOwnerStyle = auth.signStaffSession({ user_id: MANAGER_USER, venue_id: VENUE_A, role: 'manager' });
    const floorPinB = auth.signStaffSession({ id: 'staff-floor-b', venue_id: VENUE_B, role: 'floor' });

    expect((await auth.verifyStaffSession(makeReq(floorPinA))).staff?.id).toBe('staff-floor-a');
    expect((await auth.verifyStaffSession(makeReq(mgrOwnerStyle))).staff?.id).toBe('staff-mgr-a');
    expect((await auth.verifyStaffSession(makeReq(floorPinB))).staff?.id).toBe('staff-floor-b');

    // Selective staffId invalidation evicts floor-a only, keeping mgr-a (same venue!) and floor-b warm
    auth.invalidateCommanderStaffCache({ staffId: 'staff-floor-a' });
    const r0 = tableReads.commander_staff;
    expect((await auth.verifyStaffSession(makeReq(mgrOwnerStyle))).staff?.id).toBe('staff-mgr-a');
    expect((await auth.verifyStaffSession(makeReq(floorPinB))).staff?.id).toBe('staff-floor-b');
    expect(tableReads.commander_staff).toBe(r0);
    expect((await auth.verifyStaffSession(makeReq(floorPinA))).staff?.id).toBe('staff-floor-a');
    expect(tableReads.commander_staff).toBe(r0 + 1);

    // Selective userId invalidation evicts mgr-a (by userId), keeping floor-a and floor-b warm
    auth.invalidateCommanderStaffCache({ userId: MANAGER_USER });
    const r1 = tableReads.commander_staff;
    expect((await auth.verifyStaffSession(makeReq(floorPinA))).staff?.id).toBe('staff-floor-a');
    expect(tableReads.commander_staff).toBe(r1);
    expect((await auth.verifyStaffSession(makeReq(mgrOwnerStyle))).staff?.id).toBe('staff-mgr-a');
    expect(tableReads.commander_staff).toBe(r1 + 1);

    // In-flight race: a query launched BEFORE invalidation must NEVER repopulate stale active data
    auth.clearCommanderStaffCacheForTests();
    queryDelayMs = 25;
    const inFlightPromise = auth.verifyStaffSession(makeReq(floorPinA));
    await new Promise((r) => setTimeout(r, 5));
    harness.db.tables.commander_staff.find((s) => s.id === 'staff-floor-a').is_active = false;
    auth.invalidateCommanderStaffCache({ staffId: 'staff-floor-a' });
    await inFlightPromise;
    queryDelayMs = 0;

    // Very next call must NOT see stale active row from the pre-invalidation in-flight query
    const postRace = await auth.verifyStaffSession(makeReq(floorPinA));
    expect(postRace.error?.status).toBe(401);
    expect(postRace.error?.code).toBe('INVALID_STAFF');
  });

  it('evaluates per-token pin_updated_at and receipt_auth claims on every call even when the staff row is cached', async () => {
    const t2 = Date.now();
    const row = harness.db.tables.commander_staff.find((s) => s.id === 'staff-floor-a');
    row.pin_updated_at = new Date(t2).toISOString();

    const freshReceiptToken = auth.signStaffSession({
      id: 'staff-floor-a',
      venue_id: VENUE_A,
      role: 'floor',
      session_ts: t2 + 10,
      receipt_auth: 'pin_override',
    });
    const freshPlainToken = auth.signStaffSession({
      id: 'staff-floor-a',
      venue_id: VENUE_A,
      role: 'floor',
      session_ts: t2 + 20,
    });
    const preRotationToken = auth.signStaffSession({
      id: 'staff-floor-a',
      venue_id: VENUE_A,
      role: 'floor',
      session_ts: t2 - 5000,
    });

    const ok1 = await auth.verifyStaffSession(makeReq(freshReceiptToken));
    expect(ok1.staff?.id).toBe('staff-floor-a');
    expect(ok1.receiptAuthorization).toBe('pin_override');
    expect(tableReads.commander_staff).toBe(1);

    const ok2 = await auth.verifyStaffSession(makeReq(freshPlainToken));
    expect(ok2.staff?.id).toBe('staff-floor-a');
    expect(ok2.receiptAuthorization).toBeUndefined();
    expect(tableReads.commander_staff).toBe(1);

    const revokedOld = await auth.verifyStaffSession(makeReq(preRotationToken));
    expect(revokedOld.error?.status).toBe(401);
    expect(revokedOld.error?.code).toBe('SESSION_EXPIRED');
    expect(tableReads.commander_staff).toBe(1);
  });

  it('never caches transient Supabase errors or negative INVALID_STAFF lookups, and enforces the 512-entry LRU bound', async () => {
    // 1. Transient DB error is not cached
    failTables.add('commander_staff');
    const ownerSession = auth.signStaffSession({ user_id: OWNER_USER, venue_id: VENUE_A, role: 'owner' });
    const failed = await auth.verifyStaffSession(makeReq(ownerSession));
    expect(failed.error?.status).toBe(503);

    failTables.delete('commander_staff');
    const recovered = await auth.verifyStaffSession(makeReq(ownerSession));
    expect(recovered.error).toBeUndefined();
    expect(recovered.staff?.id).toBe('staff-owner-a');

    // 2. Negative lookup (not yet active) is not cached so activation works <1ms later
    harness.db.tables.commander_staff.push(
      staffRow('staff-newbie', VENUE_A, 'dealer', { is_active: false })
    );
    const newbieSession = auth.signStaffSession({ id: 'staff-newbie', venue_id: VENUE_A, role: 'dealer' });
    const beforeActive = await auth.verifyStaffSession(makeReq(newbieSession));
    expect(beforeActive.error?.code).toBe('INVALID_STAFF');

    harness.db.tables.commander_staff.find((s) => s.id === 'staff-newbie').is_active = true;
    const afterActive = await auth.verifyStaffSession(makeReq(newbieSession));
    expect(afterActive.error).toBeUndefined();
    expect(afterActive.staff?.id).toBe('staff-newbie');

    // 3. Bounded 512-entry LRU eviction
    auth.clearCommanderStaffCacheForTests();
    for (let i = 0; i < 520; i += 1) {
      const id = `lru-staff-${i}`;
      harness.db.tables.commander_staff.push(staffRow(id, VENUE_A, 'dealer'));
      const s = auth.signStaffSession({ id, venue_id: VENUE_A, role: 'dealer' });
      const res = await auth.verifyStaffSession(makeReq(s));
      expect(res.staff?.id).toBe(id);
    }

    const readsBeforeCheck = tableReads.commander_staff;
    // Most-recent entry (519) must still be cached (0 DB reads)
    const newest = auth.signStaffSession({ id: 'lru-staff-519', venue_id: VENUE_A, role: 'dealer' });
    expect((await auth.verifyStaffSession(makeReq(newest))).staff?.id).toBe('lru-staff-519');
    expect(tableReads.commander_staff).toBe(readsBeforeCheck);

    // Oldest evicted entry (0) must miss cache and re-read DB (+1 read)
    const oldest = auth.signStaffSession({ id: 'lru-staff-0', venue_id: VENUE_A, role: 'dealer' });
    expect((await auth.verifyStaffSession(makeReq(oldest))).staff?.id).toBe('lru-staff-0');
    expect(tableReads.commander_staff).toBe(readsBeforeCheck + 1);
  });

  it('immediately evicts cached entries via invalidateCommanderStaffCache and wired staff mutation routes (<1ms)', async () => {
    const floorPinA = auth.signStaffSession({ id: 'staff-floor-a', venue_id: VENUE_A, role: 'floor' });
    const floorPinB = auth.signStaffSession({ id: 'staff-floor-b', venue_id: VENUE_B, role: 'floor' });
    const mgrOwnerStyle = auth.signStaffSession({ user_id: MANAGER_USER, venue_id: VENUE_A, role: 'manager' });

    // Warm cache for floor-a, floor-b (different venue), and manager-a
    expect((await auth.verifyStaffSession(makeReq(floorPinA))).staff?.role).toBe('floor');
    expect((await auth.verifyStaffSession(makeReq(floorPinB))).staff?.role).toBe('floor');
    expect((await auth.verifyStaffSession(makeReq(mgrOwnerStyle))).staff?.role).toBe('manager');
    const readsAfterWarm = tableReads.commander_staff;

    // 1. Wired PATCH /api/staff/[id] role change invalidates immediately
    const ownerHdr = await staffHeader({ id: 'staff-owner-a', venue_id: VENUE_A, role: 'owner' });
    const patchRes = await call(staffIdHandler, {
      method: 'PATCH',
      query: { id: 'staff-floor-a' },
      headers: ownerHdr,
      body: { role: 'dualrate' },
    });
    expect(patchRes.statusCode).toBe(200);

    // Unrelated VENUE_B entry remains warm in cache (0 reads for VENUE_B)
    const readsBeforeVenueB = tableReads.commander_staff;
    expect((await auth.verifyStaffSession(makeReq(floorPinB))).staff?.id).toBe('staff-floor-b');
    expect(tableReads.commander_staff).toBe(readsBeforeVenueB);

    // Updated staff-floor-a immediately reflects new role 'dualrate' <1ms later
    const afterRolePatch = await auth.verifyStaffSession(makeReq(floorPinA));
    expect(afterRolePatch.staff?.role).toBe('dualrate');
    expect(tableReads.commander_staff).toBeGreaterThan(readsAfterWarm);

    // 2. Wired DELETE /api/staff/[id] deactivation returns 401 INVALID_STAFF <1ms later
    const delRes = await call(staffIdHandler, {
      method: 'DELETE',
      query: { id: 'staff-floor-a' },
      headers: ownerHdr,
    });
    expect(delRes.statusCode).toBe(200);

    const afterDeactivate = await auth.verifyStaffSession(makeReq(floorPinA));
    expect(afterDeactivate.error?.status).toBe(401);
    expect(afterDeactivate.error?.code).toBe('INVALID_STAFF');

    // 3. Wired POST /api/staff/change-pin invalidates old PIN token <1ms later
    const oldMgrPinToken = auth.signStaffSession({
      id: 'staff-mgr-a',
      venue_id: VENUE_A,
      role: 'manager',
      session_ts: Date.now() - 2000,
    });
    expect((await auth.verifyStaffSession(makeReq(oldMgrPinToken))).staff?.id).toBe('staff-mgr-a');

    // Simulate the BEFORE UPDATE trigger stamping pin onto mock row
    const origFrom = harness.db.client.from;
    harness.db.client.from = (t) => {
      const b = origFrom(t);
      if (t === 'commander_staff') {
        const origUpd = b.update;
        b.update = (patch) => {
          if (patch && patch.pin_code) {
            return origUpd.call(b, { ...patch, pin: patch.pin_code });
          }
          return origUpd.call(b, patch);
        };
      }
      return b;
    };

    const pinChangeRes = await call(changePinHandler, {
      method: 'POST',
      headers: { 'x-staff-session': JSON.stringify(oldMgrPinToken) },
      body: { current_pin: '4826', new_pin: '8374' },
    });
    expect(pinChangeRes.statusCode).toBe(200);

    const oldTokenCheck = await auth.verifyStaffSession(makeReq(oldMgrPinToken));
    expect(oldTokenCheck.error?.status).toBe(401);
    expect(oldTokenCheck.error?.code).toBe('SESSION_EXPIRED');

    // 4. Wired POST /api/staff creation invalidates venue cache
    const createRes = await call(staffIndexHandler, {
      method: 'POST',
      headers: ownerHdr,
      body: { venue_id: VENUE_A, display_name: 'Riley Brush', role: 'brush', pin_code: '9264' },
    });
    expect(createRes.statusCode).toBe(201);
  });

  it('static law: every commander_staff and subscription-status mutation file invokes invalidateCommanderStaffCache and vendor stays clean', () => {
    function walkFiles(dir, acc = []) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkFiles(full, acc);
        else if (/\.(js|jsx|mjs|ts|tsx)$/.test(entry.name)) acc.push(full);
      }
      return acc;
    }

    const apiFiles = walkFiles(path.join(ROOT, 'pages/api'));
    const staffMutators = [];

    for (const fullPath of apiFiles) {
      const rel = path.relative(ROOT, fullPath).replace(/\\/g, '/');
      const src = fs.readFileSync(fullPath, 'utf8');
      // Strip comments so docblocks mentioning commander_staff do not false-match
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');

      const mutatesCommanderStaff =
        /from\(\s*['"]commander_staff['"]\s*\)[\s\S]{0,160}?\.\s*(?:insert|update|upsert|delete)\s*\(/.test(code) ||
        /const\s+staff\s*=\s*\(\)\s*=>[\s\S]{0,80}?from\(\s*['"]commander_staff['"]\s*\)/.test(code);

      if (mutatesCommanderStaff) {
        staffMutators.push(rel);
        expect(
          code,
          `${rel} mutates commander_staff and MUST invoke invalidateCommanderStaffCache(...)`
        ).toMatch(/\binvalidateCommanderStaffCache\s*\(/);
      }
    }

    // Sanity check that our AST/source scan actually found the real staff mutators
    expect(staffMutators.sort()).toEqual([
      'pages/api/admin/emergency-revoke.js',
      'pages/api/admin/owner-staff-pin.js',
      'pages/api/create-subscription.js',
      'pages/api/staff/[id].js',
      'pages/api/staff/change-pin.js',
      'pages/api/staff/index.js',
      'pages/api/staff/training-certification.js',
    ]);

    // Subscription status mutators (affecting Path 2 owner subscription fallback)
    for (const subRel of [
      'src/lib/commander/billingState.js',
      'pages/api/internal/billing-event.js',
      'pages/api/webhooks/stripe/events.js',
    ]) {
      const subSrc = fs.readFileSync(path.join(ROOT, subRel), 'utf8');
      expect(
        subSrc,
        `${subRel} mutates commander_subscriptions and MUST invoke invalidateCommanderStaffCache(...)`
      ).toMatch(/\binvalidateCommanderStaffCache\s*\(/);
    }
  });
});
