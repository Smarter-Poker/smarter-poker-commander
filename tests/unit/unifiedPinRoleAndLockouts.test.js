/**
 * Lane C1 unit & contract test suite:
 *  1. staffPinCache.js (TTL expiry, venue isolation, signed session check, role enforcement)
 *  2. pages/api/staff/pin-lockouts.js (RBAC, cross-venue isolation, IP masking, DELETE/POST clear + audit)
 *  3. pages/api/my-commander-accounts.js & pages/api/check-subscription.js (owner display_name attribution)
 *  4. Static/contract checks for StaffPinModal.jsx, staffRouteRegistry.js, close-day.js,
 *     displays/tables.js, compsShared.js, PinLockoutBanner.jsx, and staff.js.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

globalThis.React = React;

const logActionMock = vi.fn(async () => null);

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: logActionMock,
  logAudit: vi.fn(async () => null),
  AuditActions: {
    AUTH_LOGIN: { action: 'login', category: 'auth' },
    SETTINGS_UPDATE: { action: 'update', category: 'settings' },
  },
}));

const {
  PIN_CACHE_TTL_MS,
  cacheVerifiedStaffPin,
  getCachedVerifiedStaffPin,
  clearCachedVerifiedStaffPin,
} = await import('../../src/lib/commander/staffPinCache.js');
const {
  SENSITIVE_SESSION_PREFIXES,
  clearCommanderSessionStorage,
  purgeSensitiveOperatorStorageSync,
} = await import('../../src/lib/commanderLogout.js');
const { MANAGER_ROLES, CASHIER_VIEW_ROLES } = await import('../../src/lib/commander/roleGuard.js');
const { COMP_ROLES } = await import('../../src/components/commander/comps/tabs/compsShared.js');
const { SATIN_DIALOG_IDS } = await import('../../src/components/commander/shared/staffRouteRegistry.js');
const { default: pinLockoutsHandler, belongsToVenue, classifyLockoutTier } = await import('../../pages/api/staff/pin-lockouts.js');
const { default: myAccountsHandler } = await import('../../pages/api/my-commander-accounts.js');
const { default: checkSubHandler } = await import('../../pages/api/check-subscription.js');
const { default: StaffPinModal } = await import('../../src/components/commander/shared/StaffPinModal.jsx');
const { default: PinLockoutBanner } = await import('../../src/components/commander/staff/PinLockoutBanner.jsx');

const ROOT = join(__dirname, '..', '..');
const readRepo = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const OWNER_V1 = staffRow('11111111-1111-4111-8111-111111111111', 101, 'owner', { display_name: 'Owner One' });
const MANAGER_V1 = staffRow('22222222-2222-4222-8222-222222222222', 101, 'manager', { display_name: 'Manager One' });
const ADMIN_V1 = staffRow('33333333-3333-4333-8333-333333333333', 101, 'admin', { display_name: 'Admin One' });
const CASHIER_V1 = staffRow('44444444-4444-4444-8444-444444444444', 101, 'cashier', { display_name: 'Cashier One' });
const FLOOR_V1 = staffRow('55555555-5555-4555-8555-555555555555', 101, 'floor', { display_name: 'Floor One' });
const DEALER_V1 = staffRow('66666666-6666-4666-8666-666666666666', 101, 'dealer', { display_name: 'Dealer One' });
const OWNER_V2 = staffRow('77777777-7777-4777-8777-777777777777', 202, 'owner', { display_name: 'Owner Two' });

function sqlLikeToRegex(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      out += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    } else if (ch === '%') {
      out += '.*';
    } else if (ch === '_') {
      out += '.';
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';
  return new RegExp(out);
}

function matchesOrLikeExpression(row, expr) {
  return String(expr).split(',').some((part) => {
    const [col, op, ...rest] = part.split('.');
    const val = rest.join('.');
    if (op === 'eq') return String(row[col]) === val;
    if (op === 'like') return typeof row[col] === 'string' && sqlLikeToRegex(val).test(row[col]);
    return false;
  });
}

function installRateLimitOrSupport(db) {
  const queries = [];
  const baseFrom = db.client.from;
  db.client.from = (tableName) => {
    const builder = baseFrom(tableName);
    if (tableName !== 'commander_rate_limits') return builder;
    const record = { op: 'select', eqs: [], ins: [], gts: [], ors: [], limit: null };
    queries.push(record);
    const origEq = builder.eq.bind(builder);
    const origIn = builder.in.bind(builder);
    const origGt = builder.gt.bind(builder);
    const origOr = builder.or.bind(builder);
    const origLimit = builder.limit.bind(builder);
    const origDelete = builder.delete.bind(builder);
    builder.delete = () => {
      record.op = 'delete';
      return origDelete();
    };
    builder.eq = (c, v) => {
      record.eqs.push([c, v]);
      return origEq(c, v);
    };
    builder.in = (c, v) => {
      record.ins.push([c, v]);
      return origIn(c, v);
    };
    builder.gt = (c, v) => {
      record.gts.push([c, v]);
      return origGt(c, v);
    };
    builder.limit = (n) => {
      record.limit = n;
      return origLimit(n);
    };
    builder.or = (expr) => {
      record.ors.push(expr);
      if (String(expr).includes('.like.')) {
        const rows = db.tables.commander_rate_limits || [];
        const matchedIds = rows.filter((r) => matchesOrLikeExpression(r, expr)).map((r) => r.id);
        return origIn('id', matchedIds.length > 0 ? matchedIds : ['__no_matching_rate_limit_id__']);
      }
      return origOr(expr);
    };
    return builder;
  };
  return queries;
}

describe('staffPinCache: role-aware 5-minute verified Staff PIN cache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    clearCachedVerifiedStaffPin();
  });

  afterEach(() => {
    clearCachedVerifiedStaffPin();
    vi.useRealTimers();
  });

  it('uses a 5-minute TTL and expires cached sessions strictly at TTL boundary', () => {
    expect(PIN_CACHE_TTL_MS).toBe(5 * 60 * 1000);
    const signedOwner = { id: 's-1', venue_id: 1996, role: 'owner', sig: 'hmac-valid-1', display_name: 'Dan' };
    expect(cacheVerifiedStaffPin(1996, signedOwner)).toBe(true);

    vi.advanceTimersByTime(PIN_CACHE_TTL_MS - 1000);
    expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('s-1');

    vi.advanceTimersByTime(1000);
    expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();
  });

  it('enforces venue isolation and rejects unsigned or cross-venue sessions', () => {
    const unsigned = { id: 's-unsigned', venue_id: 1996, role: 'owner' };
    expect(cacheVerifiedStaffPin(1996, unsigned)).toBe(false);
    expect(getCachedVerifiedStaffPin(1996)).toBeNull();

    const wrongVenue = { id: 's-v2', venue_id: 2002, role: 'owner', sig: 'hmac-v2' };
    expect(cacheVerifiedStaffPin(1996, wrongVenue)).toBe(false);

    const signedV1 = { id: 's-v1', venue_id: 1996, role: 'owner', sig: 'hmac-v1' };
    expect(cacheVerifiedStaffPin(1996, signedV1)).toBe(true);
    expect(getCachedVerifiedStaffPin(1996)?.id).toBe('s-v1');
    expect(getCachedVerifiedStaffPin(2002)).toBeNull();
  });

  it('enforces requiredRoles: cashier never satisfies MANAGER_ROLES while owner satisfies both', () => {
    const signedCashier = { id: 's-cash', venue_id: 1996, role: 'cashier', sig: 'hmac-cashier' };
    expect(cacheVerifiedStaffPin(1996, signedCashier)).toBe(true);

    expect(getCachedVerifiedStaffPin(1996, CASHIER_VIEW_ROLES)?.id).toBe('s-cash');
    expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

    // Cashier cache remains usable for cashier actions after failing manager check
    expect(getCachedVerifiedStaffPin(1996, CASHIER_VIEW_ROLES)?.id).toBe('s-cash');

    const signedOwner = { id: 's-own', venue_id: 1996, role: 'owner', sig: 'hmac-owner' };
    expect(cacheVerifiedStaffPin(1996, signedOwner)).toBe(true);
    expect(getCachedVerifiedStaffPin(1996, CASHIER_VIEW_ROLES)?.id).toBe('s-own');
    expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('s-own');

    const signedAdmin = { id: 's-adm', venue_id: 1996, role: 'admin', sig: 'hmac-admin' };
    expect(cacheVerifiedStaffPin(1996, signedAdmin)).toBe(true);
    expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('s-adm');
  });

  it('clears a single venue or all venues cleanly', () => {
    cacheVerifiedStaffPin(101, { id: 'a', venue_id: 101, role: 'owner', sig: 'sig-a' });
    cacheVerifiedStaffPin(202, { id: 'b', venue_id: 202, role: 'owner', sig: 'sig-b' });

    clearCachedVerifiedStaffPin(101);
    expect(getCachedVerifiedStaffPin(101)).toBeNull();
    expect(getCachedVerifiedStaffPin(202)?.id).toBe('b');

    clearCachedVerifiedStaffPin();
    expect(getCachedVerifiedStaffPin(202)).toBeNull();
  });

  it('invalidates memoryCache on external sessionStorage sweep, staff switch, and commanderLogout', () => {
    const makeStorage = () => {
      const map = new Map();
      return {
        get length() { return map.size; },
        key: (i) => Array.from(map.keys())[i] ?? null,
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(String(k), String(v)); },
        removeItem: (k) => { map.delete(String(k)); },
        clear: () => { map.clear(); },
      };
    };
    const origWindow = globalThis.window;
    const origLocal = globalThis.localStorage;
    const origSession = globalThis.sessionStorage;
    const ls = makeStorage();
    const ss = makeStorage();
    globalThis.window = { localStorage: ls, sessionStorage: ss };
    globalThis.localStorage = ls;
    globalThis.sessionStorage = ss;

    try {
      ls.setItem('commander_staff', JSON.stringify({ id: 'mgr-1', venue_id: 1996, role: 'manager' }));
      const signedMgr = { id: 'mgr-1', venue_id: 1996, role: 'manager', sig: 'hmac-mgr-1' };
      expect(cacheVerifiedStaffPin(1996, signedMgr)).toBe(true);
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('mgr-1');

      // External sessionStorage sweep (e.g., CommanderLayout.handleLogout) invalidates memoryCache immediately
      ss.removeItem('cmd_verified_pin_1996');
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      // Re-cache, then switch commander_staff in localStorage -> cache immediately invalidates
      expect(cacheVerifiedStaffPin(1996, signedMgr)).toBe(true);
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('mgr-1');
      ls.setItem('commander_staff', JSON.stringify({ id: 'cash-2', venue_id: 1996, role: 'cashier' }));
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      // purgeSensitiveOperatorStorageSync & clearCommanderSessionStorage clear both prefix keys & memoryCache
      ls.setItem('commander_staff', JSON.stringify({ id: 'mgr-1', venue_id: 1996, role: 'manager' }));
      expect(cacheVerifiedStaffPin(1996, signedMgr)).toBe(true);
      ss.setItem('commander.card_adj.[1996,"m1","manual",60,""]', 'uuid-1');
      purgeSensitiveOperatorStorageSync();
      expect(ss.getItem('cmd_verified_pin_1996')).toBeNull();
      expect(ss.getItem('commander.card_adj.[1996,"m1","manual",60,""]')).toBeNull();
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      expect(cacheVerifiedStaffPin(1996, signedMgr)).toBe(true);
      ss.setItem('commander.card_adj.[1996,"m1","manual",30,""]', 'uuid-2');
      clearCommanderSessionStorage();
      expect(ss.getItem('cmd_verified_pin_1996')).toBeNull();
      expect(ss.getItem('commander.card_adj.[1996,"m1","manual",30,""]')).toBeNull();
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      expect(SENSITIVE_SESSION_PREFIXES).toContain('cmd_verified_pin_');
      expect(SENSITIVE_SESSION_PREFIXES).toContain('commander.card_adj.');
      const layoutSrc = readRepo('vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx');
      expect(layoutSrc).toContain("'cmd_verified_pin_'");
      expect(layoutSrc).toContain("'commander.card_adj.'");
    } finally {
      globalThis.window = origWindow;
      globalThis.localStorage = origLocal;
      globalThis.sessionStorage = origSession;
    }
  });

  it('persists to and hydrates from sessionStorage per venueId', () => {
    const store = new Map();
    const mockStorage = {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    globalThis.window = { sessionStorage: mockStorage };
    try {
      const signed = { id: 's-ss', venue_id: 555, role: 'manager', sig: 'hmac-ss' };
      expect(cacheVerifiedStaffPin(555, signed)).toBe(true);
      expect(store.has('cmd_verified_pin_555')).toBe(true);
      expect(getCachedVerifiedStaffPin(555, MANAGER_ROLES)?.id).toBe('s-ss');
      clearCachedVerifiedStaffPin(555);
      expect(store.has('cmd_verified_pin_555')).toBe(false);
    } finally {
      delete globalThis.window;
    }
  });

  it('prevents owner fingerprint collisions, honors override switches, requires identity, and caps cache at server expiry', () => {
    const makeStorage = () => {
      const map = new Map();
      return {
        get length() { return map.size; },
        key: (i) => Array.from(map.keys())[i] ?? null,
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(String(k), String(v)); },
        removeItem: (k) => { map.delete(String(k)); },
        clear: () => { map.clear(); },
      };
    };
    const origWindow = globalThis.window;
    const ls = makeStorage();
    const ss = makeStorage();
    globalThis.window = { localStorage: ls, sessionStorage: ss };

    try {
      // Missing both id and user_id is rejected
      expect(cacheVerifiedStaffPin(1996, { venue_id: 1996, role: 'owner', sig: 'sig-no-id' })).toBe(false);

      // Two subscription-only owners at same venue (no staff row id, distinct user_id) never collide
      const ts1 = Date.now();
      ls.setItem('commander_staff', JSON.stringify({ user_id: 'owner-a', venue_id: 1996, role: 'owner', session_ts: ts1 }));
      const verified = { id: 'staff-mgr-1', venue_id: 1996, role: 'manager', sig: 'sig-mgr-1' };
      expect(cacheVerifiedStaffPin(1996, verified)).toBe(true);
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('staff-mgr-1');

      ls.setItem('commander_staff', JSON.stringify({ user_id: 'owner-b', venue_id: 1996, role: 'owner', session_ts: ts1 }));
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      // Re-login by same owner with newer session_ts invalidates cached PIN
      expect(cacheVerifiedStaffPin(1996, verified)).toBe(true);
      ls.setItem('commander_staff', JSON.stringify({ user_id: 'owner-b', venue_id: 1996, role: 'owner', session_ts: ts1 + 5000 }));
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      // Override switch in sessionStorage invalidates cached PIN
      expect(cacheVerifiedStaffPin(1996, verified)).toBe(true);
      ss.setItem('commander_staff_override', JSON.stringify({
        session: { id: 'mgr-override', venue_id: 1996, role: 'manager', session_ts: ts1 + 6000 },
        expires_at: Date.now() + 60_000,
      }));
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();
      ss.removeItem('commander_staff_override');

      // Server-expiry cap: override session with only 60s left before server expiry expires at 60s, not 5m
      const now = Date.now();
      const shortSessionTs = now - 12 * 60 * 60 * 1000 + 60_000;
      const nearExpiry = {
        id: 'staff-short',
        venue_id: 1996,
        role: 'manager',
        sig: 'sig-short',
        session_ts: shortSessionTs,
        override: true,
      };
      expect(cacheVerifiedStaffPin(1996, nearExpiry)).toBe(true);
      vi.advanceTimersByTime(59_000);
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)?.id).toBe('staff-short');
      vi.advanceTimersByTime(1_000);
      expect(getCachedVerifiedStaffPin(1996, MANAGER_ROLES)).toBeNull();

      // Already-expired server session cannot be cached
      const expiredSession = {
        id: 'staff-exp',
        venue_id: 1996,
        role: 'manager',
        sig: 'sig-exp',
        session_ts: Date.now() - 12 * 60 * 60 * 1000 - 1000,
        override: true,
      };
      expect(cacheVerifiedStaffPin(1996, expiredSession)).toBe(false);
    } finally {
      globalThis.window = origWindow;
    }
  });
});

describe('pages/api/staff/pin-lockouts.js: RBAC, cross-venue isolation, IP masking, and clearing', () => {
  const FUTURE = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const FUTURE_LONG = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const PAST = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  const LOCK_V1_VENUE = '11111111-aaaa-4111-8111-111111111101';
  const LOCK_V1_DEVICE = '11111111-aaaa-4111-8111-111111111102';
  const LOCK_V1_IP = '11111111-aaaa-4111-8111-111111111103';
  const LOCK_V1_STAFF = '11111111-aaaa-4111-8111-111111111104';
  const LOCK_V1_EXPIRED = '11111111-aaaa-4111-8111-111111111105';
  const LOCK_V1_NON_PIN = '11111111-aaaa-4111-8111-111111111106';
  const LOCK_V1_UNBLOCKED = '11111111-aaaa-4111-8111-111111111107';
  const LOCK_V2_VENUE = '22222222-bbbb-4222-8222-222222222201';
  const LOCK_V2_IP = '22222222-bbbb-4222-8222-222222222202';

  let rateLimitQueries = [];

  beforeEach(() => {
    logActionMock.mockClear();
    const db = harness.reset({
      commander_staff: [OWNER_V1, MANAGER_V1, ADMIN_V1, CASHIER_V1, FLOOR_V1, DEALER_V1, OWNER_V2],
      commander_rate_limits: [
        {
          id: LOCK_V1_VENUE,
          identifier: 'venue:101',
          identifier_type: 'venue',
          endpoint: 'staff/verify-pin:fail',
          request_count: 7,
          max_requests: 6,
          is_blocked: true,
          blocked_until: FUTURE_LONG,
          block_reason: 'Rate Limit Exceeded',
        },
        {
          id: LOCK_V1_DEVICE,
          identifier: 'device:dev-secret-token-99:101',
          identifier_type: 'ip',
          endpoint: 'staff/verify-pin:known-fail',
          request_count: 9,
          max_requests: 8,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: null,
        },
        {
          id: LOCK_V1_IP,
          identifier: '203.0.113.42:101',
          identifier_type: 'ip',
          endpoint: 'staff/verify-pin',
          request_count: 6,
          max_requests: 5,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: 'Blocked IP 203.0.113.42',
        },
        {
          id: LOCK_V1_STAFF,
          identifier: 'staff:55555555-5555-4555-8555-555555555555:101',
          identifier_type: 'ip',
          endpoint: 'staff/verify-pin:known-fail:day',
          request_count: 61,
          max_requests: 60,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: null,
        },
        {
          id: LOCK_V1_EXPIRED,
          identifier: 'venue:101',
          identifier_type: 'venue',
          endpoint: 'staff/verify-pin:fail:hour',
          request_count: 16,
          max_requests: 15,
          is_blocked: true,
          blocked_until: PAST,
          block_reason: null,
        },
        {
          id: LOCK_V1_UNBLOCKED,
          identifier: 'venue:101',
          identifier_type: 'venue',
          endpoint: 'staff/verify-pin:fail',
          request_count: 2,
          max_requests: 6,
          is_blocked: false,
          blocked_until: FUTURE,
          block_reason: null,
        },
        {
          id: LOCK_V1_NON_PIN,
          identifier: 'venue:101',
          identifier_type: 'venue',
          endpoint: 'notifications/send',
          request_count: 99,
          max_requests: 60,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: null,
        },
        {
          id: LOCK_V2_VENUE,
          identifier: 'venue:202',
          identifier_type: 'venue',
          endpoint: 'staff/verify-pin:fail',
          request_count: 7,
          max_requests: 6,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: null,
        },
        {
          id: LOCK_V2_IP,
          identifier: '198.51.100.77:202',
          identifier_type: 'ip',
          endpoint: 'staff/verify-pin',
          request_count: 6,
          max_requests: 5,
          is_blocked: true,
          blocked_until: FUTURE,
          block_reason: null,
        },
      ],
    });
    rateLimitQueries = installRateLimitOrSupport(db);
  });

  it('rejects unauthenticated callers (401) and non-manager roles (403 for dealer, cashier, floor)', async () => {
    const unauth = await call(pinLockoutsHandler, { method: 'GET' });
    expect(unauth.statusCode).toBe(401);

    for (const staff of [DEALER_V1, CASHIER_V1, FLOOR_V1]) {
      const getRes = await call(pinLockoutsHandler, { method: 'GET', headers: await staffHeader(staff) });
      expect(getRes.statusCode, `GET for ${staff.role}`).toBe(403);

      const delRes = await call(pinLockoutsHandler, { method: 'DELETE', headers: await staffHeader(staff) });
      expect(delRes.statusCode, `DELETE for ${staff.role}`).toBe(403);
    }
  });

  it('allows owner, manager, and admin GET with DB-level venue/blocked filtering, tier_label, and zero raw IP / identifier leakage', async () => {
    for (const staff of [OWNER_V1, MANAGER_V1, ADMIN_V1]) {
      rateLimitQueries.length = 0;
      const res = await call(pinLockoutsHandler, { method: 'GET', headers: await staffHeader(staff) });
      expect(res.statusCode, `GET for ${staff.role}`).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.headers['cache-control']).toBe('private, no-store');

      // Verify DB-level blocked + venue filter + limit(500)
      expect(rateLimitQueries[0].eqs).toContainEqual(['is_blocked', true]);
      expect(rateLimitQueries[0].ors).toContain('identifier.eq.venue:101,identifier.like.%:101');
      expect(rateLimitQueries[0].limit).toBe(500);

      const list = res.body.data.lockouts;
      expect(list.map((l) => l.id).sort()).toEqual([
        LOCK_V1_VENUE,
        LOCK_V1_DEVICE,
        LOCK_V1_IP,
        LOCK_V1_STAFF,
      ].sort());

      // Venue 2 lockouts, expired lockouts, unblocked rows, and non-PIN endpoints never appear
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(LOCK_V2_VENUE);
      expect(serialized).not.toContain(LOCK_V2_IP);
      expect(serialized).not.toContain(LOCK_V1_EXPIRED);
      expect(serialized).not.toContain(LOCK_V1_UNBLOCKED);
      expect(serialized).not.toContain(LOCK_V1_NON_PIN);

      // Raw IPs, device tokens, and raw identifier fields must never leak
      expect(serialized).not.toContain('203.0.113.42');
      expect(serialized).not.toContain('198.51.100.77');
      expect(serialized).not.toContain('dev-secret-token-99');
      for (const item of list) {
        expect(item).not.toHaveProperty('identifier');
        expect(['venue', 'staff', 'device', 'terminal']).toContain(item.scope);
        expect(item.remaining_seconds).toBeGreaterThan(0);
        expect(typeof item.tier_label).toBe('string');
      }
      expect(list.find((l) => l.id === LOCK_V1_VENUE).scope).toBe('venue');
      expect(list.find((l) => l.id === LOCK_V1_VENUE).tier_label).toBe('Short Lockout');
      expect(list.find((l) => l.id === LOCK_V1_DEVICE).scope).toBe('device');
      expect(list.find((l) => l.id === LOCK_V1_DEVICE).tier_label).toBe('Short Lockout');
      expect(list.find((l) => l.id === LOCK_V1_STAFF).scope).toBe('staff');
      expect(list.find((l) => l.id === LOCK_V1_STAFF).tier_label).toBe('24-Hour Lockout');
      expect(list.find((l) => l.id === LOCK_V1_IP).scope).toBe('terminal');
      expect(list.find((l) => l.id === LOCK_V1_IP).tier_label).toBe('Rate Limit Lockout');
      expect(list.find((l) => l.id === LOCK_V1_IP).block_reason).toBe('Too Many Failed PIN Attempts');
    }

    expect(classifyLockoutTier('staff/verify-pin:fail:hour')).toBe('1-Hour Lockout');
    expect(classifyLockoutTier('staff/verify-pin:fail:day')).toBe('24-Hour Lockout');

    // Venue 101 must never match venue 1101 or 202
    expect(belongsToVenue('venue:101', 101)).toBe(true);
    expect(belongsToVenue('venue:1101', 101)).toBe(false);
    expect(belongsToVenue('staff:abc:101', 101)).toBe(true);
    expect(belongsToVenue('staff:abc:2101', 101)).toBe(false);
  });

  it('rejects malformed or array lockout IDs (400), blocks cross-venue/expired single DELETE (404), and clears a single active venue row with audit', async () => {
    const headers = await staffHeader(MANAGER_V1);

    // Non-UUID & array IDs return 400 VALIDATION_ERROR (never Postgres 22P02 500)
    const badId = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: 'not-a-uuid' },
      headers,
    });
    expect(badId.statusCode).toBe(400);
    expect(badId.body.error.code).toBe('VALIDATION_ERROR');
    expect(badId.body.error.message).toBe('Invalid Lockout ID');

    const arrayId = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: [LOCK_V1_DEVICE, LOCK_V1_VENUE] },
      headers,
    });
    expect(arrayId.statusCode).toBe(400);
    expect(arrayId.body.error.code).toBe('VALIDATION_ERROR');

    // Attempt to delete venue 2 lockout from venue 1 -> 404, row remains
    const cross = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: LOCK_V2_VENUE },
      headers,
    });
    expect(cross.statusCode).toBe(404);
    expect(harness.db.tables.commander_rate_limits.some((r) => r.id === LOCK_V2_VENUE)).toBe(true);

    // Attempt to delete non-PIN endpoint row -> 404, row remains
    const nonPin = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: LOCK_V1_NON_PIN },
      headers,
    });
    expect(nonPin.statusCode).toBe(404);
    expect(harness.db.tables.commander_rate_limits.some((r) => r.id === LOCK_V1_NON_PIN)).toBe(true);

    // Attempt to delete already-expired or unblocked row -> 404
    const expired = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: LOCK_V1_EXPIRED },
      headers,
    });
    expect(expired.statusCode).toBe(404);

    const unblocked = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: LOCK_V1_UNBLOCKED },
      headers,
    });
    expect(unblocked.statusCode).toBe(404);

    // Delete venue 1 device lockout -> 200, only that row deleted, audited
    const ok = await call(pinLockoutsHandler, {
      method: 'DELETE',
      query: { id: LOCK_V1_DEVICE },
      headers,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data).toEqual({ cleared: 1, cleared_ids: [LOCK_V1_DEVICE] });
    expect(harness.db.tables.commander_rate_limits.some((r) => r.id === LOCK_V1_DEVICE)).toBe(false);
    expect(harness.db.tables.commander_rate_limits.some((r) => r.id === LOCK_V1_VENUE)).toBe(true);
    expect(logActionMock).toHaveBeenCalledTimes(1);
  });

  it('DELETE all and POST { action: clear } clear only caller venue active PIN lockouts with DB-level filtering', async () => {
    const headers = await staffHeader(OWNER_V1);

    const badPost = await call(pinLockoutsHandler, {
      method: 'POST',
      body: { action: 'invalid' },
      headers,
    });
    expect(badPost.statusCode).toBe(400);

    rateLimitQueries.length = 0;
    const res = await call(pinLockoutsHandler, {
      method: 'POST',
      body: { action: 'clear' },
      headers,
    });
    expect(res.statusCode).toBe(200);
    expect(rateLimitQueries[0].eqs).toContainEqual(['is_blocked', true]);
    expect(rateLimitQueries[0].ors).toContain('identifier.eq.venue:101,identifier.like.%:101');
    expect(rateLimitQueries[0].limit).toBe(500);

    expect(res.body.data.cleared).toBe(4);
    expect(res.body.data.cleared_ids.sort()).toEqual([
      LOCK_V1_VENUE,
      LOCK_V1_DEVICE,
      LOCK_V1_IP,
      LOCK_V1_STAFF,
    ].sort());

    // Venue 2 lockouts, expired, unblocked, and venue 1 non-PIN rows remain completely untouched
    const remainingIds = harness.db.tables.commander_rate_limits.map((r) => r.id).sort();
    expect(remainingIds).toEqual([
      LOCK_V1_EXPIRED,
      LOCK_V1_NON_PIN,
      LOCK_V1_UNBLOCKED,
      LOCK_V2_VENUE,
      LOCK_V2_IP,
    ].sort());
    expect(logActionMock).toHaveBeenCalledTimes(1);
  });
});

describe('Owner display_name attribution in my-commander-accounts and check-subscription', () => {
  const OWNER_USER_ID = '99999999-9999-4999-8999-999999999999';
  const SUB = {
    id: 'sub-own-1',
    venue_id: 1996,
    owner_id: OWNER_USER_ID,
    tier: 'club',
    status: 'active',
    created_at: '2026-12-01T00:00:00Z',
    venue: { id: 1996, name: 'Club JAQK' },
  };

  const bearerHeaders = (tok) => ({
    authorization: `Bearer ${tok}`,
    'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
  });

  it('populates owner display_name from profiles table on both my-commander-accounts and check-subscription', async () => {
    harness.reset({
      commander_subscriptions: [SUB],
      poker_venues: [{ id: 1996, name: 'Club JAQK' }],
      profiles: [{ id: OWNER_USER_ID, display_name: 'Dan Bekavac', full_name: 'Daniel Bekavac', first_name: 'Dan', last_name: 'B' }],
    });
    harness.db.users['tok-own-profile'] = { id: OWNER_USER_ID, email: 'dan@smarter.poker', user_metadata: {} };

    const switchRes = await call(myAccountsHandler, {
      method: 'POST',
      headers: bearerHeaders('tok-own-profile'),
      body: { venue_id: 1996 },
    });
    expect(switchRes.statusCode).toBe(200);
    expect(switchRes.body.staff_session.role).toBe('owner');
    expect(switchRes.body.staff_session.display_name).toBe('Dan Bekavac');
    expect(typeof switchRes.body.staff_session.sig).toBe('string');

    const subRes = await call(checkSubHandler, {
      method: 'POST',
      headers: bearerHeaders('tok-own-profile'),
      body: {},
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.body.staff_session.role).toBe('owner');
    expect(subRes.body.staff_session.display_name).toBe('Dan Bekavac');
    expect(typeof subRes.body.staff_session.sig).toBe('string');
  });

  it('falls back gracefully to full_name / first+last / metadata / email / Owner when profiles row is missing or fails', async () => {
    // Missing profiles row -> falls back to user_metadata.full_name
    harness.reset({
      commander_subscriptions: [SUB],
      poker_venues: [{ id: 1996, name: 'Club JAQK' }],
    });
    harness.db.users['tok-own-meta'] = {
      id: OWNER_USER_ID,
      email: 'owner@club.example',
      user_metadata: { full_name: 'Meta Owner' },
    };

    const resMeta = await call(checkSubHandler, {
      method: 'POST',
      headers: bearerHeaders('tok-own-meta'),
      body: {},
    });
    expect(resMeta.statusCode).toBe(200);
    expect(resMeta.body.staff_session.display_name).toBe('Meta Owner');

    // Profiles lookup fails + no metadata + no email -> falls back to 'Owner' without crashing
    harness.db.failTables.profiles = true;
    harness.db.users['tok-own-bare'] = {
      id: OWNER_USER_ID,
      email: null,
      user_metadata: {},
    };
    const resBare = await call(myAccountsHandler, {
      method: 'POST',
      headers: bearerHeaders('tok-own-bare'),
      body: { venue_id: 1996 },
    });
    expect(resBare.statusCode).toBe(200);
    expect(resBare.body.staff_session.display_name).toBe('Owner');
  });
});

describe('Static & contract verification for StaffPinModal, role parity, and PinLockoutBanner', () => {
  it('StaffPinModal.jsx uses SatinDialog id="staff-pin-verify", touch keypad, keyboard support, distinct errors, and hasRole', () => {
    const src = readRepo('src/components/commander/shared/StaffPinModal.jsx');
    expect(src).toContain('id="staff-pin-verify"');
    expect(SATIN_DIALOG_IDS['staff-pin-verify']).toBe('src/components/commander/shared/StaffPinModal.jsx');
    expect(src).toContain('/api/commander/staff/verify-pin');
    expect(src).toContain('Server Error Checking PIN. Try Again.');
    expect(src).toContain('Invalid Staff PIN');
    expect(src).toContain('Insufficient Role Permissions');
    expect(src).toContain('hasRole(verifiedStaff, requiredRoles)');
    expect(src).toContain('cacheVerifiedStaffPin(venueId, verifiedStaff)');
    expect(src).toContain("e.key === 'Backspace'");
    expect(src).toContain('disableEscape={verifying}');
    expect(src).toContain("e.key === 'Enter'");
    expect(src).toContain('isContentEditable');
    expect(src).toContain("activeTag === 'BUTTON'");
    expect(src).not.toMatch(/<input[\s>]/);
    expect(src).not.toMatch(/[\u2014\u2013]/);
  });

  it('close-day.js, displays/tables.js, and compsShared.js include admin role parity', () => {
    const closeDaySrc = readRepo('pages/commander/close-day.js');
    expect(closeDaySrc).toContain('MANAGER_ROLES');
    expect(closeDaySrc).toContain('hasRole(pinStaff, MANAGER_ROLES)');
    expect(closeDaySrc).not.toMatch(/!\['owner',\s*'manager'\]\.includes\(pinRole\)/);

    const tablesDisplaySrc = readRepo('pages/commander/displays/tables.js');
    expect(tablesDisplaySrc).toContain('MANAGER_ROLES');
    expect(tablesDisplaySrc).toContain('hasRole(staffObj, MANAGER_ROLES)');
    expect(tablesDisplaySrc).not.toContain("role === 'owner' || role === 'manager'");

    expect(COMP_ROLES).toEqual(['owner', 'manager', 'admin', 'dualrate']);
  });

  it('PinLockoutBanner.jsx and pages/commander/staff.js wire lockout visibility cleanly for managers', () => {
    const bannerSrc = readRepo('src/components/commander/staff/PinLockoutBanner.jsx');
    expect(bannerSrc).toContain('/api/commander/staff/pin-lockouts');
    expect(bannerSrc).toContain('hasRole(staffSession, MANAGER_ROLES)');
    expect(bannerSrc).toContain('Clear Lockout');
    expect(bannerSrc).toContain('Clear All Lockouts');
    expect(bannerSrc).toContain('SatinButton');
    expect(bannerSrc).toContain('SatinPanel');
    expect(bannerSrc).not.toMatch(/[\u2014\u2013]/);

    const staffPageSrc = readRepo('pages/commander/staff.js');
    expect(staffPageSrc).toContain('PinLockoutBanner');
    expect(staffPageSrc).toContain('<PinLockoutBanner');
  });

  it('StaffPinModal and PinLockoutBanner render cleanly via SSR without runtime errors', () => {
    const closedHtml = renderToStaticMarkup(React.createElement(StaffPinModal, { open: false, venueId: 1996 }));
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(React.createElement(StaffPinModal, {
      open: true,
      venueId: 1996,
      title: 'Verify Manager PIN',
      subtitle: 'Required For Action',
      autoSubmit: false,
    }));
    expect(openHtml).toContain('data-satin-dialog="staff-pin-verify"');
    expect(openHtml).toContain('Verify Manager PIN');
    expect(openHtml).toContain('Clear');
    expect(openHtml).toContain('Confirm PIN');
    expect(openHtml).not.toContain('<input');

    const nonManagerBanner = renderToStaticMarkup(React.createElement(PinLockoutBanner, {
      staffSession: { id: 'c1', role: 'cashier', venue_id: 1996 },
    }));
    expect(nonManagerBanner).toBe('');
  });
});
