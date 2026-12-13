/**
 * Round 6 Slice R6-2 — Responsible Gaming, Cross-Tenant Escalation, RBAC,
 * Comp Void Race, Pagination/Truncation, Rollover & N+1 Regression Suite.
 *
 * Proves every P0, P1, and P2 fix in R6-2 at runtime and enforces permanent
 * source-level law invariants:
 *   - LAW: Zero PostgREST `.gt.now()` / `.lt.now()` / `.gte.now()` / `.lte.now()` literals
 *   - LAW: Zero swallowed Supabase query errors across the 5 fixed src/lib/commander modules
 *   - LAW: Cage 2FA (`guardCageSecondFactor`) before first DB call on time-billing payment
 *   - P0 #1: Self-exclusion bypass & fail-closed 503 on tournament entries/register & members/scan
 *   - P0 #2: Cross-tenant self-exclusion escalation & member_id-only 7-day cooling-off
 *   - P0 #3: PUT /api/members/[id] RBAC, erased-member 409 lock, compliance tag preservation
 *   - P0 #4: PUT/PATCH/DELETE /api/tournaments/[id] director/manager guards + rebuy/addon closed checks
 *   - P0 #7: comps/balances void cross-venue ordering, RPC-before-membership replay safety, venue-scoped staff lookup, GET RBAC & >1,000 pagination; comps/expiry GET RBAC & batched expiry
 *   - P1 #8: getExcludedPlayerIdsForVenue SQL filter + pagination + fail-closed throw; room-economics win-back exclusion & 503 fail-closed
 *   - P1 #9-12 & P2 #13-14: close-day midnight TOCTOU + amend CAS 409; pagination on toke-summary, time-clock (+ self-view RBAC), venues/[id]/analytics (+ MANAGER_ROLES), multi-venue-rollup, room-intelligence (+ composite PK seats); payment 2FA 403; tax-packet venue timezone date; room-presets atomic table claim; games/live & leagues/active & leagues/index N+1 elimination + ilike wildcard escaping; leaderboard updateRankings pagination/batching; resume-day & members/import batching.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMaxRowsSupabase } from '../helpers/maxRowsSupabaseFake';
import { compLiabilityAging } from './helpers/cmdRpcHarness';
import { scanSwallowedSupabaseErrorsInSource } from '../../scripts/scan-swallowed-supabase-errors.mjs';

const ROOT = path.resolve(__dirname, '..', '..');

const state = vi.hoisted(() => ({
  sb: null,
  staff: { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Maya Manager', user_id: 'user-mgr' },
  overrideStaff: null,
  bearerUser: null,
  secondFactorAllow: true,
  dayClosed: false,
  ctx: { timeZone: 'America/Chicago', rolloverHour: 0 },
  failTables: new Set(),
  failUpdateTables: new Set(),
  queries: [],
  updates: [],
  inserts: [],
  upserts: [],
  rpcCalls: [],
  rpcImpl: null,
  customFrom: null,
}));

function makeErrChain(err) {
  const errRes = { data: null, error: err };
  const chain = {
    select: () => chain,
    insert: () => chain,
    update: () => chain,
    upsert: () => chain,
    delete: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    gt: () => chain,
    gte: () => chain,
    lt: () => chain,
    lte: () => chain,
    is: () => chain,
    not: () => chain,
    or: () => chain,
    like: () => chain,
    ilike: () => chain,
    contains: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    single: () => Promise.resolve(errRes),
    maybeSingle: () => Promise.resolve(errRes),
    then: (res, rej) => Promise.resolve(errRes).then(res, rej),
  };
  return chain;
}

function createWrappedSupabase() {
  return {
    from(table) {
      state.queries.push({ table, op: 'from' });
      if (state.customFrom) {
        const custom = state.customFrom(table);
        if (custom) return custom;
      }
      if (state.failTables.has(table)) {
        return makeErrChain({ message: `${table} db failure`, code: '57014' });
      }
      const q = state.sb.from(table);
      const origUpdate = q.update.bind(q);
      const origInsert = q.insert.bind(q);
      const origUpsert = q.upsert.bind(q);
      const origIlike = q.ilike.bind(q);
      const origOr = q.or.bind(q);
      const origEq = q.eq.bind(q);

      q.eq = (col, val) => {
        state.queries.push({ table, op: 'eq', col, val });
        return origEq(col, val);
      };
      q.ilike = (col, pat) => {
        state.queries.push({ table, op: 'ilike', col, pat });
        return origIlike(col, pat);
      };
      q.or = (expr) => {
        state.queries.push({ table, op: 'or', expr });
        return origOr(expr);
      };
      q.update = (patch) => {
        state.updates.push({ table, patch });
        if (state.failUpdateTables.has(table)) {
          return makeErrChain({ message: `${table} update failed`, code: '57014' });
        }
        return origUpdate(patch);
      };
      q.insert = (rows) => {
        state.inserts.push({ table, rows });
        return origInsert(rows);
      };
      q.upsert = (rows, opts) => {
        state.upserts.push({ table, rows, opts });
        return origUpsert(rows, opts);
      };
      return q;
    },
    rpc: async (name, args) => {
      state.rpcCalls.push({ name, args });
      if (state.rpcImpl) return state.rpcImpl(name, args);
      return { data: null, error: null };
    },
    auth: {
      getUser: async () => {
        if (state.bearerUser) return { data: { user: state.bearerUser }, error: null };
        return { data: { user: null }, error: { message: 'No user' } };
      },
    },
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => createWrappedSupabase() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => createWrappedSupabase() }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'test-service-role-key' }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {}, auth: {}, default: {} } }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ withRateLimit: (fn) => fn, checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({
  logAction: vi.fn(async () => null),
  logAudit: vi.fn(async () => null),
  AuditActions: new Proxy({}, { get: (_t, prop) => String(prop) }),
}));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ ...state.ctx }),
  fetchVenueTimeZone: async () => state.ctx.timeZone,
}));
vi.mock('../../src/lib/commander/closedDayGuard', () => ({
  refuseIfDayClosed: async (_sb, res) => {
    if (state.dayClosed) {
      res.status(409).json({
        success: false,
        error: { code: 'DAY_CLOSED', message: 'Business Day Is Closed' },
      });
      return true;
    }
    return false;
  },
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async (_req, res) => {
    if (!state.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return state.staff;
  },
  guardWriteStaff: async (req, res) => {
    if (req.method === 'GET') return true;
    if (!state.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return state.staff;
  },
  guardManager: async (_req, res) => {
    if (!state.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    const role = String(state.staff.role || '').toLowerCase();
    if (!['owner', 'manager', 'admin', 'gm', 'super_admin', 'platform_admin'].includes(role)) {
      res.status(403).json({ success: false, error: 'Manager Access Required' });
      return null;
    }
    return state.staff;
  },
  guardOwnerStaff: async (_req, res) => {
    if (!state.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    const role = String(state.staff.role || '').toLowerCase();
    if (!['owner', 'manager', 'admin', 'super_admin', 'platform_admin'].includes(role)) {
      res.status(403).json({ success: false, error: 'Manager Access Required' });
      return null;
    }
    return state.staff;
  },
  requireStaff: async (_req, res) => {
    if (!state.staff) {
      res.status(401).json({ success: false, error: 'Staff Authentication Required' });
      return null;
    }
    return state.staff;
  },
  verifyStaffSession: async (req) => {
    if (req?.headers?.['x-staff-session'] === 'override-token' && state.overrideStaff) {
      return { staff: state.overrideStaff };
    }
    if (req?.headers?.['x-staff-session'] && state.staff) {
      return { staff: state.staff };
    }
    return { staff: null };
  },
  verifyManagerSession: async () => ({ staff: state.staff }),
  verifyPin: async () => ({ id: 'st-own', venue_id: 10, role: 'owner', display_name: 'Owner' }),
  guardCageSecondFactor: async (_req, res) => {
    if (!state.secondFactorAllow) {
      res.status(403).json({
        success: false,
        error: { code: 'SECOND_FACTOR_REQUIRED', message: 'Second Factor Verification Required' },
        requiresMfa: true,
      });
      return false;
    }
    return true;
  },
}));
vi.mock('../../src/lib/commander/twilio', () => ({
  isTwilioConfigured: () => false,
  sendSMS: async () => ({ success: false }),
}));
vi.mock('../../src/lib/commander/emailSender', () => ({
  emailConfigured: () => false,
  sendCommanderEmail: async () => ({ ok: false }),
}));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  isOneSignalConfigured: () => false,
  sendPushNotification: async () => ({ ok: false }),
}));
vi.mock('../../src/lib/commander/scheduledReports', () => ({
  sendDailyReportsAfterClose: async () => ({ sent: 0, skipped: 'test' }),
}));
vi.mock('../../src/lib/commander/dayMoneySummary', () => ({
  computeDayMoneySummary: async () => ({
    cage: { cash_in: 0, cash_out_cash: 0, promo_payout_cash: 0, net_drop: 0 },
    promotions: null,
  }),
}));
vi.mock('../../src/lib/commander/pinGuessBudget', () => ({
  openPinGate: async () => ({ refusal: null, fail: async () => null }),
  sendPinRefusal: (_res) => {},
}));

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    rawBody: null,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; this.headersSent = true; return this; },
    send(b) { this.rawBody = b; this.headersSent = true; return this; },
  };
}

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (/\.(js|jsx|mjs|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

beforeEach(() => {
  state.sb = createMaxRowsSupabase({});
  state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Maya Manager', user_id: 'user-mgr' };
  state.overrideStaff = null;
  state.bearerUser = null;
  state.secondFactorAllow = true;
  state.dayClosed = false;
  state.ctx = { timeZone: 'America/Chicago', rolloverHour: 0 };
  state.failTables = new Set();
  state.failUpdateTables = new Set();
  state.queries = [];
  state.updates = [];
  state.inserts = [];
  state.upserts = [];
  state.rpcCalls = [];
  state.rpcImpl = null;
  state.customFrom = null;
});

afterEach(() => {
  vi.useRealTimers();
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. PERMANENT LAW INVARIANTS
// ═════════════════════════════════════════════════════════════════════════════
describe('R6-2 Law Invariants', () => {
  it('LAW: zero PostgREST .gt.now() / .lt.now() / .gte.now() / .lte.now() filter literals exist anywhere in pages/ or src/', () => {
    const files = [...walkJsFiles(path.join(ROOT, 'pages')), ...walkJsFiles(path.join(ROOT, 'src'))];
    const hits = [];
    const re = /\.(?:gt|lt|gte|lte)\.now\(\)/g;
    for (const file of files) {
      const code = fs.readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
      if (re.test(code)) {
        hits.push(path.relative(ROOT, file));
      }
      re.lastIndex = 0;
    }
    expect(hits).toEqual([]);
  });

  it('LAW: zero swallowed Supabase query errors in the 5 hardened src/lib/commander modules', () => {
    const libFiles = [
      'src/lib/commander/accountingServer.js',
      'src/lib/commander/compRateEarning.js',
      'src/lib/commander/remoteHold.js',
      'src/lib/commander/tournamentSeating.js',
      'src/lib/commander/waitlistTimeout.js',
    ];
    for (const rel of libFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const hits = scanSwallowedSupabaseErrorsInSource(src);
      expect(hits, `${rel} must have 0 swallowed Supabase errors`).toEqual([]);
    }
  });

  it('LAW: pages/api/time-billing/sessions/[id]/payment.js invokes guardCageSecondFactor before its first DB call', () => {
    const src = fs.readFileSync(path.join(ROOT, 'pages/api/time-billing/sessions/[id]/payment.js'), 'utf8');
    const handler = src.slice(src.indexOf('export default'));
    const gate = handler.indexOf('guardCageSecondFactor(req, res,');
    expect(gate).toBeGreaterThan(-1);
    const firstDb = handler.search(/getSupabase\(\)|supabase\s*\n?\s*\.from\(|\.rpc\(/);
    expect(firstDb === -1 || gate < firstDb).toBe(true);
  });

  it('LAW: sequential write loops in expiry, room-economics, leaderboards/entries, resume-day, and members/import are batched via runInBatches', () => {
    const batchedRoutes = [
      'pages/api/comps/expiry.js',
      'pages/api/analytics/room-economics.js',
      'pages/api/leaderboards/[id]/entries.js',
      'pages/api/tournaments/[id]/resume-day.js',
      'pages/api/members/import.js',
    ];
    for (const rel of batchedRoutes) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src, `${rel} must use runInBatches`).toContain('runInBatches(');
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. P0 #1 — SELF-EXCLUSION GUARD & FAIL-CLOSED 503
// ═════════════════════════════════════════════════════════════════════════════
describe('P0 #1 — Self-Exclusion Guard & Fail-Closed 503', () => {
  it('POST /api/tournaments/[id]/entries blocks self-excluded players (403) and fails closed (503) on exclusion or limits DB errors', async () => {
    const { default: handler } = await import('../../pages/api/tournaments/[id]/entries.js');
    const tourney = {
      id: 't-1', venue_id: 10, name: 'Daily', status: 'registration',
      buyin_amount: 100, buyin_fee: 10, starting_chips: 10000,
      max_entries: 100, current_entries: 0, allows_rebuys: false,
    };

    // 1. Self-excluded player rejected 403
    state.sb = createMaxRowsSupabase({
      commander_tournaments: [tourney],
      commander_self_exclusions: [{
        id: 'ex-1', venue_id: 10, player_id: 'p-excluded', scope: 'venue',
        exclusion_type: 'temporary', expires_at: new Date(Date.now() + 86400000 * 30).toISOString(),
      }],
      commander_spending_limits: [],
    });
    const resBlocked = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      query: { id: 't-1' },
      body: { player_id: 'p-excluded', player_name: 'Sam Excluded' },
    }, resBlocked);
    expect(resBlocked.statusCode).toBe(403);
    expect(resBlocked.body.error.code).toBe('SELF_EXCLUDED');

    // 2. Exclusion DB failure fails closed with 503 (never inserts an entry)
    state.inserts = [];
    state.failTables.add('commander_self_exclusions');
    const resExErr = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      query: { id: 't-1' },
      body: { player_id: 'p-excluded', player_name: 'Sam Excluded' },
    }, resExErr);
    expect(resExErr.statusCode).toBe(503);
    expect(state.inserts.filter((x) => x.table === 'commander_tournament_entries')).toHaveLength(0);

    // 3. Spending-limits DB failure ALSO fails closed with 503
    state.failTables.clear();
    state.failTables.add('commander_spending_limits');
    state.sb = createMaxRowsSupabase({
      commander_tournaments: [tourney],
      commander_self_exclusions: [],
    });
    const resLimErr = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      query: { id: 't-1' },
      body: { player_id: 'p-normal', player_name: 'Pat Normal' },
    }, resLimErr);
    expect(resLimErr.statusCode).toBe(503);
  });

  it('POST /api/tournaments/[id]/register blocks self-excluded players (403) and fails closed (503) on exclusion DB error', async () => {
    const { default: handler } = await import('../../pages/api/tournaments/[id]/register.js');
    const tourney = {
      id: 't-2', venue_id: 10, name: 'Nightly', status: 'registration',
      buyin_amount: 100, buyin_fee: 10, starting_chips: 10000,
      max_entries: 100, current_entries: 0,
    };

    state.sb = createMaxRowsSupabase({
      commander_tournaments: [tourney],
      commander_self_exclusions: [{
        id: 'ex-2', venue_id: 10, player_id: 'p-excl', scope: 'network',
        exclusion_type: 'permanent', expires_at: null,
      }],
      commander_spending_limits: [],
    });
    const resBlocked = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      query: { id: 't-2' },
      body: { player_id: 'p-excl', player_name: 'Excluded Player' },
    }, resBlocked);
    expect(resBlocked.statusCode).toBe(403);
    expect(resBlocked.body.error.code).toBe('SELF_EXCLUDED');

    state.failTables.add('commander_self_exclusions');
    const resErr = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      query: { id: 't-2' },
      body: { player_id: 'p-excl', player_name: 'Excluded Player' },
    }, resErr);
    expect(resErr.statusCode).toBe(503);
  });

  it('POST /api/members/scan fails closed (503) on exclusion DB error without incrementing total_visits', async () => {
    const { default: handler } = await import('../../pages/api/members/scan.js');
    state.sb = createMaxRowsSupabase({
      commander_members: [{
        id: 'mem-1', venue_id: 10, user_id: 'u-1', first_name: 'Alex', last_name: 'Player',
        member_number: 'M-100', qr_code: 'QR-100', membership_status: 'active',
        total_visits: 5, notes: '',
      }],
    });
    state.failTables.add('commander_self_exclusions');

    const res = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { qr_code: 'QR-100', venue_id: 10 },
    }, res);

    expect(res.statusCode).toBe(503);
    expect(state.updates.filter((u) => u.table === 'commander_members')).toHaveLength(0);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. P0 #2 — CROSS-TENANT SELF-EXCLUSION ESCALATION & COOLING-OFF
// ═════════════════════════════════════════════════════════════════════════════
describe('P0 #2 — Cross-Tenant Self-Exclusion Privilege Escalation & Cooling-Off', () => {
  const LOCAL_PLAYER_UUID = '11111111-1111-4111-8111-111111111111';
  const FOREIGN_PLAYER_UUID = '22222222-2222-4222-8222-222222222222';
  const COOL_MEMBER_UUID = '33333333-3333-4333-8333-333333333333';
  const COOL_USER_UUID = '44444444-4444-4444-8444-444444444444';
  const TAG_MEMBER_UUID = '55555555-5555-4555-8555-555555555555';
  const ELIG_MEMBER_UUID = '66666666-6666-4666-8666-666666666666';
  const ELIG_USER_UUID = '77777777-7777-4777-8777-777777777777';

  it('blocks non-super-admin network scope (403), blocks foreign players (404), allows super_admin network scope (200)', async () => {
    const { default: handler } = await import('../../pages/api/compliance/self-exclusion.js');
    state.sb = createMaxRowsSupabase({
      commander_members: [{ id: '88888888-8888-4888-8888-888888888888', venue_id: 10, user_id: LOCAL_PLAYER_UUID, first_name: 'Local', last_name: 'One', membership_status: 'active', notes: '' }],
      commander_self_exclusions: [],
    });

    // Venue manager requesting network scope -> 403
    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Mgr' };
    const resNetDeny = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { action: 'set', player_id: LOCAL_PLAYER_UUID, scope: 'network', exclusion_type: 'temporary', duration_days: 30 },
    }, resNetDeny);
    expect(resNetDeny.statusCode).toBe(403);

    // Venue manager targeting foreign player not in venue 10 -> 404
    const resForeign = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { action: 'set', player_id: FOREIGN_PLAYER_UUID, scope: 'venue', exclusion_type: 'temporary', duration_days: 30 },
    }, resForeign);
    expect(resForeign.statusCode).toBe(404);

    // Platform super_admin setting network exclusion -> 200
    state.staff = { id: 'st-sa', venue_id: 10, role: 'super_admin', display_name: 'Super Admin' };
    const resSa = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { action: 'set', player_id: FOREIGN_PLAYER_UUID, scope: 'network', exclusion_type: 'temporary', duration_days: 30 },
    }, resSa);
    expect(resSa.statusCode).toBe(200);
  });

  it('enforces 7-day cooling-off on action: clear when called with ONLY member_id (no player_id)', async () => {
    const { default: handler } = await import('../../pages/api/compliance/self-exclusion.js');
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
    const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString();
    const futureIso = new Date(Date.now() + 60 * 86400000).toISOString();

    // Case A: linked commander_self_exclusions row created 2 days ago (< 7 days)
    state.sb = createMaxRowsSupabase({
      commander_members: [{
        id: COOL_MEMBER_UUID, venue_id: 10, user_id: COOL_USER_UUID, first_name: 'Cool', last_name: 'Player',
        membership_status: 'self_excluded', notes: `[SELF_EXCLUSION:temporary:${futureIso}]`,
        updated_at: twoDaysAgo,
      }],
      commander_self_exclusions: [{
        id: 'ex-cool', venue_id: 10, player_id: COOL_USER_UUID, scope: 'venue',
        exclusion_type: 'temporary', expires_at: futureIso, created_at: twoDaysAgo,
      }],
    });
    const resTooSoon = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { action: 'clear', member_id: COOL_MEMBER_UUID },
    }, resTooSoon);
    expect(resTooSoon.statusCode).toBe(400);
    expect(resTooSoon.body.error.code).toBe('COOLING_PERIOD');

    // Case B: member-only tag with updated_at 2 days ago (no commander_self_exclusions row) -> still 400 COOLING_PERIOD
    state.sb = createMaxRowsSupabase({
      commander_members: [{
        id: TAG_MEMBER_UUID, venue_id: 10, user_id: null, first_name: 'Tag', last_name: 'Only',
        membership_status: 'self_excluded', notes: `[SELF_EXCLUSION:temporary:${futureIso}]`,
        updated_at: twoDaysAgo,
      }],
      commander_self_exclusions: [],
    });
    const resTagTooSoon = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { action: 'clear', member_id: TAG_MEMBER_UUID },
    }, resTagTooSoon);
    expect(resTagTooSoon.statusCode).toBe(400);
    expect(resTagTooSoon.body.error.code).toBe('COOLING_PERIOD');

    // Case C: after 10 days (> 7 days) -> allowed 200
    state.sb = createMaxRowsSupabase({
      commander_members: [{
        id: ELIG_MEMBER_UUID, venue_id: 10, user_id: ELIG_USER_UUID, first_name: 'Elig', last_name: 'Player',
        membership_status: 'self_excluded', notes: `[SELF_EXCLUSION:temporary:${futureIso}]`,
        updated_at: tenDaysAgo,
      }],
      commander_self_exclusions: [{
        id: 'ex-elig', venue_id: 10, player_id: ELIG_USER_UUID, scope: 'venue',
        exclusion_type: 'temporary', expires_at: futureIso, created_at: tenDaysAgo,
      }],
    });
    const resClearOk = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 'staff-ok' },
      body: { action: 'clear', member_id: ELIG_MEMBER_UUID },
    }, resClearOk);
    expect(resClearOk.statusCode).toBe(200);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. P0 #3 — PUT /api/members/[id] RBAC, ERASURE LOCK & TAG PRESERVATION
// ═════════════════════════════════════════════════════════════════════════════
describe('P0 #3 — PUT /api/members/[id] RBAC & Compliance Tag Protection', () => {
  it('enforces CASHIER_VIEW_ROLES overall, MANAGER_ROLES on ban/self_excluded/tier, 409 on erased members, and preserves compliance tags in notes', async () => {
    const { default: handler } = await import('../../pages/api/members/[id].js');
    const exclTag = '[SELF_EXCLUSION:temporary:2027-01-01T00:00:00.000Z]';
    const baseMember = {
      id: 'mem-a', venue_id: 10, first_name: 'Jordan', last_name: 'Ace',
      membership_status: 'active', membership_tier: 'standard',
      notes: `Regular player ${exclTag}`,
    };
    const erasedMember = {
      id: 'mem-erased', venue_id: 10, first_name: 'REDACTED', last_name: 'ERASURE',
      membership_status: 'erased', membership_tier: 'none',
      notes: '[LAWFUL-ERASURE-TOMBSTONE:2026-12-01T00:00:00.000Z]',
    };

    state.sb = createMaxRowsSupabase({ commander_members: [baseMember, erasedMember] });

    // 1. Dealer PUT -> 403
    state.staff = { id: 'st-dlr', venue_id: 10, role: 'dealer', display_name: 'Dealer' };
    const resDealer = mockRes();
    await handler({ method: 'PUT', headers: { 'x-staff-session': 's' }, query: { id: 'mem-a' }, body: { notes: 'hi' } }, resDealer);
    expect(resDealer.statusCode).toBe(403);

    // 2. Cashier changing membership_tier -> 403
    state.staff = { id: 'st-csh', venue_id: 10, role: 'cashier', display_name: 'Cashier' };
    const resTier = mockRes();
    await handler({ method: 'PUT', headers: { 'x-staff-session': 's' }, query: { id: 'mem-a' }, body: { membership_tier: 'vip' } }, resTier);
    expect(resTier.statusCode).toBe(403);

    // 3. Cashier changing membership_status to banned -> 403
    const resBan = mockRes();
    await handler({ method: 'PUT', headers: { 'x-staff-session': 's' }, query: { id: 'mem-a' }, body: { membership_status: 'banned' } }, resBan);
    expect(resBan.statusCode).toBe(403);

    // 4. Manager updating notes (even clearing notes to '') MUST preserve [SELF_EXCLUSION:...] tag!
    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Manager' };
    const resNotes = mockRes();
    await handler({ method: 'PUT', headers: { 'x-staff-session': 's' }, query: { id: 'mem-a' }, body: { notes: '' } }, resNotes);
    expect(resNotes.statusCode).toBe(200);
    const lastUpdate = state.updates.filter((u) => u.table === 'commander_members').pop();
    expect(lastUpdate.patch.notes).toContain(exclTag);

    // 5. Lawfully erased member refuses PUT and DELETE with 409 ALREADY_ERASED
    const resErasedPut = mockRes();
    await handler({ method: 'PUT', headers: { 'x-staff-session': 's' }, query: { id: 'mem-erased' }, body: { first_name: 'Restored' } }, resErasedPut);
    expect(resErasedPut.statusCode).toBe(409);
    expect(resErasedPut.body.code).toBe('ALREADY_ERASED');

    const resErasedDel = mockRes();
    await handler({ method: 'DELETE', headers: { 'x-staff-session': 's' }, query: { id: 'mem-erased' } }, resErasedDel);
    expect(resErasedDel.statusCode).toBe(409);
    expect(resErasedDel.body.code).toBe('ALREADY_ERASED');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. P0 #4 — TOURNAMENT PUT/PATCH/DELETE GUARDS & REBUY/ADDON CLOSED CHECKS
// ═════════════════════════════════════════════════════════════════════════════
describe('P0 #4 — Tournament Director/Manager Guards & Rebuy/Add-On Closed Checks', () => {
  it('tournaments/[id] requires director on PUT/PATCH and MANAGER_ROLES on active running/paused/final_table updates and DELETE', async () => {
    const { default: handler } = await import('../../pages/api/tournaments/[id].js');
    const runningTourney = {
      id: 't-run', venue_id: 10, name: 'Main Event', status: 'running',
      buyin_amount: 200, buyin_fee: 20, starting_chips: 20000,
    };
    state.sb = createMaxRowsSupabase({ commander_tournaments: [runningTourney] });

    // Dealer cannot PUT
    state.staff = { id: 'st-dlr', venue_id: 10, role: 'dealer', display_name: 'Dealer' };
    const resDealer = mockRes();
    await handler({ method: 'PUT', headers: { 'x-staff-session': 's' }, query: { id: 't-run' }, body: { name: 'Hacked' } }, resDealer);
    expect(resDealer.statusCode).toBe(403);

    // Floor / dualrate cannot DELETE an active running tournament (canonical MANAGER_ROLES only)
    state.staff = { id: 'st-flr', venue_id: 10, role: 'floor', display_name: 'Floor' };
    const resFloorDel = mockRes();
    await handler({ method: 'DELETE', headers: { 'x-staff-session': 's' }, query: { id: 't-run' } }, resFloorDel);
    expect(resFloorDel.statusCode).toBe(403);

    // Manager CAN DELETE running tournament
    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Manager' };
    const resMgrDel = mockRes();
    await handler({ method: 'DELETE', headers: { 'x-staff-session': 's' }, query: { id: 't-run' } }, resMgrDel);
    expect(resMgrDel.statusCode).toBe(200);
  });

  it('rebuy and addon refuse completed/cancelled tournaments (409) and closed business day (409 DAY_CLOSED)', async () => {
    const { default: rebuyHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/rebuy.js');
    const { default: addonHandler } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/addon.js');

    // Completed tournament -> 409 TOURNAMENT_CLOSED
    state.sb = createMaxRowsSupabase({
      commander_tournaments: [{
        id: 't-done', venue_id: 10, status: 'completed',
        allows_rebuys: true, rebuy_amount: 100, rebuy_chips: 10000, max_rebuys: 2,
        allows_addon: true, addon_amount: 100, addon_chips: 15000,
      }],
      commander_tournament_entries: [{
        id: 'e-1', tournament_id: 't-done', player_name: 'Sam', status: 'active',
        rebuy_count: 0, addon_taken: false, current_chips: 5000,
      }],
    });
    const resRebuyClosed = mockRes();
    await rebuyHandler({ method: 'POST', headers: { 'x-staff-session': 's' }, query: { id: 't-done', entryId: 'e-1' }, body: {} }, resRebuyClosed);
    expect(resRebuyClosed.statusCode).toBe(409);

    const resAddonClosed = mockRes();
    await addonHandler({ method: 'POST', headers: { 'x-staff-session': 's' }, query: { id: 't-done', entryId: 'e-1' }, body: {} }, resAddonClosed);
    expect(resAddonClosed.statusCode).toBe(409);

    // Running tournament on a CLOSED business day -> 409 DAY_CLOSED
    state.dayClosed = true;
    state.sb = createMaxRowsSupabase({
      commander_tournaments: [{
        id: 't-live', venue_id: 10, status: 'running',
        allows_rebuys: true, rebuy_amount: 100, rebuy_chips: 10000, max_rebuys: 2,
        allows_addon: true, addon_amount: 100, addon_chips: 15000,
      }],
      commander_tournament_entries: [{
        id: 'e-2', tournament_id: 't-live', player_name: 'Sam', status: 'active',
        rebuy_count: 0, addon_taken: false, current_chips: 5000,
      }],
    });
    const resRebuyDay = mockRes();
    await rebuyHandler({ method: 'POST', headers: { 'x-staff-session': 's' }, query: { id: 't-live', entryId: 'e-2' }, body: {} }, resRebuyDay);
    expect(resRebuyDay.statusCode).toBe(409);
    expect(resRebuyDay.body.error.code).toBe('DAY_CLOSED');

    const resAddonDay = mockRes();
    await addonHandler({ method: 'POST', headers: { 'x-staff-session': 's' }, query: { id: 't-live', entryId: 'e-2' }, body: {} }, resAddonDay);
    expect(resAddonDay.statusCode).toBe(409);
    expect(resAddonDay.body.error.code).toBe('DAY_CLOSED');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 6. P0 #7 — COMPS BALANCES & EXPIRY HARDENING
// ═════════════════════════════════════════════════════════════════════════════
describe('P0 #7 — Comps Balances Void Race, Cross-Venue Ordering, Pagination & Expiry RBAC', () => {
  it('voidComp denies cross-venue BEFORE leaking already-voided status, calls RPC before membership update, and skips membership update on replay', async () => {
    const { default: handler } = await import('../../pages/api/comps/balances.js');

    // 1. Foreign venue already-voided log entry -> MUST return 403 (not 400 Already Voided)
    state.sb = createMaxRowsSupabase({
      commander_member_comp_log: [{
        id: 'log-foreign', venue_id: 99, member_id: 'm-99', amount: 50,
        type: 'void', reason: 'Already Voided', notes: '',
      }],
    });
    const resCross = mockRes();
    await handler({
      method: 'PATCH',
      headers: { 'x-staff-session': 's' },
      body: { comp_log_id: 'log-foreign', void_reason: 'Test' },
    }, resCross);
    expect(resCross.statusCode).toBe(403);

    // 2. Replayed free_membership void returns 400 and SKIPS commander_members update;
    // non-replayed free_membership void calls RPC BEFORE updating commander_members.
    state.updates = [];
    state.rpcCalls = [];
    const callOrder = [];
    state.sb = createMaxRowsSupabase({
      commander_member_comp_log: [{
        id: 'log-mem', venue_id: 10, member_id: 'm-10', amount: 0,
        type: 'award', comp_category: 'free_membership', reason: '30-Day Free Membership', notes: '30 days free membership',
      }],
      commander_members: [{
        id: 'm-10', venue_id: 10, first_name: 'Pat', last_name: 'Member',
        comp_balance: 50, time_balance_minutes: 0, membership_expires: '2027-01-01T00:00:00.000Z',
      }],
    });
    state.rpcImpl = (name) => {
      callOrder.push(`rpc:${name}`);
      if (name === 'commander_txn_award_comp') {
        return { data: { log_id: 'void-1', comp_balance: 50, time_balance_minutes: 0, replayed: true }, error: null };
      }
      return { data: null, error: null };
    };
    const resReplay = mockRes();
    await handler({
      method: 'PATCH',
      headers: { 'x-staff-session': 's' },
      body: { comp_log_id: 'log-mem', void_reason: 'Duplicate Retry' },
    }, resReplay);
    expect(resReplay.statusCode).toBe(400);
    expect(resReplay.body.error).toMatch(/Already Been Voided/i);
    expect(state.rpcCalls.some((c) => c.name === 'commander_txn_award_comp')).toBe(true);
    expect(state.updates.filter((u) => u.table === 'commander_members')).toHaveLength(0);

    // Non-replayed free_membership void: RPC runs BEFORE commander_members.update
    callOrder.length = 0;
    state.updates = [];
    state.rpcImpl = (name) => {
      callOrder.push(`rpc:${name}`);
      if (name === 'commander_txn_award_comp') {
        return { data: { log_id: 'void-2', comp_balance: 50, time_balance_minutes: 0, replayed: false }, error: null };
      }
      return { data: null, error: null };
    };
    state.customFrom = (table) => {
      if (table === 'commander_members') {
        const q = state.sb.from(table);
        const origUpd = q.update.bind(q);
        q.update = (patch) => {
          callOrder.push('update:commander_members');
          state.updates.push({ table, patch });
          return origUpd(patch);
        };
        return q;
      }
      return null;
    };
    const resFresh = mockRes();
    await handler({
      method: 'PATCH',
      headers: { 'x-staff-session': 's' },
      body: { comp_log_id: 'log-mem', void_reason: 'Manager Void' },
    }, resFresh);
    expect(resFresh.statusCode).toBe(200);
    expect(callOrder.indexOf('rpc:commander_txn_award_comp')).toBeGreaterThan(-1);
    expect(callOrder.indexOf('update:commander_members')).toBeGreaterThan(callOrder.indexOf('rpc:commander_txn_award_comp'));
  });

  it('comps/balances GET denies dealer (403) and paginates venue summary past 1,000 rows', async () => {
    const { default: handler } = await import('../../pages/api/comps/balances.js');
    const balances = Array.from({ length: 1200 }, (_, i) => ({
      id: `cb-${String(i + 1).padStart(5, '0')}`, venue_id: 10,
      current_balance: 10, lifetime_earned: 20, lifetime_redeemed: 10,
    }));
    state.sb = createMaxRowsSupabase({ commander_comp_balances: balances });

    // Dealer denied
    state.staff = { id: 'st-dlr', venue_id: 10, role: 'dealer', display_name: 'Dealer' };
    const resDealer = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resDealer);
    expect(resDealer.statusCode).toBe(403);

    // Manager gets all 1,200 balances summed (12,000 outstanding, 24,000 earned, 12,000 redeemed)
    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Mgr' };
    const resMgr = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resMgr);
    expect(resMgr.statusCode).toBe(200);
    expect(resMgr.body.summary.total_outstanding).toBe(12000);
    expect(resMgr.body.summary.total_earned).toBe(24000);
    expect(resMgr.body.summary.total_redeemed).toBe(12000);
  });

  it('comps/expiry GET denies non-manager roles (403) and allows manager (200)', async () => {
    const { default: handler } = await import('../../pages/api/comps/expiry.js');
    const mockTables = {
      commander_venue_settings: [{ venue_id: 10, desk_customization: {} }],
      commander_members: [],
      commander_member_comp_log: [],
    };
    state.sb = createMaxRowsSupabase(mockTables);
    state.rpcImpl = (fn, args) => {
      if (fn === 'fn_commander_comp_liability_aging') {
        return compLiabilityAging({ tables: mockTables }, args);
      }
      return { data: null, error: null };
    };

    state.staff = { id: 'st-flr', venue_id: 10, role: 'floor', display_name: 'Floor' };
    const resDeny = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resDeny);
    expect(resDeny.statusCode).toBe(403);

    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Mgr' };
    const resOk = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resOk);
    expect(resOk.statusCode).toBe(200);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 7. P1 #8 — WIN-BACK SELF-EXCLUSION SUPPRESSION & PAGINATION
// ═════════════════════════════════════════════════════════════════════════════
describe('P1 #8 — getExcludedPlayerIdsForVenue & room-economics Win-Back Suppression', () => {
  it('getExcludedPlayerIdsForVenue filters in SQL, paginates >1,000 rows, and throws on DB error', async () => {
    const { getExcludedPlayerIdsForVenue } = await import('../../src/lib/commander/selfExclusionGuard.js');
    const rows = Array.from({ length: 1150 }, (_, i) => ({
      id: `ex-${String(i + 1).padStart(5, '0')}`,
      venue_id: i % 2 === 0 ? 10 : null,
      scope: i % 2 === 0 ? 'venue' : 'network',
      player_id: `player-${i + 1}`,
      expires_at: null,
    }));
    // Add a different venue's exclusion that must NOT be returned
    rows.push({ id: 'ex-99999', venue_id: 99, scope: 'venue', player_id: 'player-other-venue', expires_at: null });
    state.sb = createMaxRowsSupabase({ commander_self_exclusions: rows });

    const ids = await getExcludedPlayerIdsForVenue(createWrappedSupabase(), 10);
    expect(ids.length).toBe(1150);
    expect(ids).not.toContain('player-other-venue');
    expect(state.queries.some((q) => q.table === 'commander_self_exclusions' && q.op === 'or' && q.expr.includes('venue_id.eq.10,scope.eq.network'))).toBe(true);

    // Fail closed (throw) on DB error
    state.failTables.add('commander_self_exclusions');
    await expect(getExcludedPlayerIdsForVenue(createWrappedSupabase(), 10)).rejects.toBeTruthy();
  });

  it('room-economics GET & POST suppress self-excluded members (by user_id and id) and fail closed 503 when exclusion lookup errors', async () => {
    const { default: handler } = await import('../../pages/api/analytics/room-economics.js');
    const oldVisit = new Date(Date.now() - 45 * 86400000).toISOString();
    const members = [
      { id: 'm-ok', venue_id: 10, user_id: 'u-ok', first_name: 'Good', last_name: 'Vip', membership_status: 'active', membership_active: true, membership_tier: 'vip', total_hours_played: 60, total_visits: 10, last_visit: oldVisit, notes: '' },
      { id: 'm-excl', venue_id: 10, user_id: 'u-excl', first_name: 'Excl', last_name: 'Vip', membership_status: 'active', membership_active: true, membership_tier: 'vip', total_hours_played: 60, total_visits: 10, last_visit: oldVisit, notes: '' },
    ];
    state.sb = createMaxRowsSupabase({
      commander_games: [],
      commander_cash_transactions: [],
      commander_dealers: [],
      commander_members: members,
      commander_self_exclusions: [{
        id: 'ex-1', venue_id: 10, scope: 'venue', player_id: 'u-excl', expires_at: null,
      }],
    });

    const resGet = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resGet);
    expect(resGet.statusCode).toBe(200);
    expect(resGet.body.data.win_back_preview.total_eligible).toBe(1);
    expect(resGet.body.data.win_back_preview.recipients.map((m) => m.member_id || m.id)).toEqual(['m-ok']);

    // Fail closed 503 when commander_self_exclusions fails on POST win-back
    state.failTables.add('commander_self_exclusions');
    const resPostErr = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 's' },
      body: { venue_id: 10, action: 'queue_win_back_campaign', comp_offer_usd: 10 },
    }, resPostErr);
    expect(resPostErr.statusCode).toBe(503);
    expect(resPostErr.body.code).toBe('EXCLUSION_CHECK_UNAVAILABLE');
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 8. P1 #9-12 & P2 #13-14 — CLOSE-DAY, PAGINATION, RBAC, 2FA, ROLLOVER, CLAIM & N+1
// ═════════════════════════════════════════════════════════════════════════════
describe('P1 #9-12 & P2 #13-14 — Integrity, Pagination, Rollover, Atomic Claim & N+1', () => {
  it('close-day.js writes targetCloseDate unconditionally and returns 409 on concurrent amend_close_day CAS conflict', async () => {
    const { default: handler } = await import('../../pages/api/close-day.js');
    vi.useFakeTimers();
    // 2026-12-10 23:59:59 CST (UTC 2026-12-11T05:59:59Z) -> businessDateKey is 2026-12-10
    vi.setSystemTime(new Date('2026-12-11T05:59:59.000Z'));

    const existingClose = {
      id: 'close-1', venue_id: 10, close_date: '2026-12-10',
      totals: { net_drop: 500, period_locked: true, adjustments: [], adjustments_version: 0 },
      created_at: '2026-12-11T05:50:00.000Z',
    };
    state.sb = createMaxRowsSupabase({
      commander_day_closes: [existingClose],
      commander_venue_settings: [{ venue_id: 10, room_open: true, desk_customization: { close_day: { allow_uncounted_close: true } } }],
      commander_tables: [],
      commander_games: [],
      commander_table_sessions: [],
      commander_tournaments: [],
      commander_time_clock: [],
      commander_staff: [{ id: 'st-mgr', venue_id: 10, role: 'owner', display_name: 'Owner', is_active: true }],
    });
    state.staff = { id: 'st-mgr', venue_id: 10, role: 'owner', display_name: 'Owner' };

    // Simulate concurrent modification changing `totals` before our CAS update executes -> 0 rows matched -> 409!
    state.customFrom = (table) => {
      if (table === 'commander_day_closes') {
        const q = state.sb.from(table);
        const origUpdate = q.update.bind(q);
        q.update = (patch) => {
          state.updates.push({ table, patch });
          // Return empty maybeSingle to simulate CAS mismatch (totals changed concurrently)
          const emptyChain = {
            eq: () => emptyChain,
            is: () => emptyChain,
            select: () => emptyChain,
            maybeSingle: async () => ({ data: null, error: null }),
          };
          return emptyChain;
        };
        return q;
      }
      return null;
    };

    const resCas = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 's' },
      body: { venue_id: 10, counted_cash: 0, override_owner_pin: '1234' },
    }, resCas);
    expect(resCas.statusCode).toBe(409);
    expect(resCas.body.error.code).toBe('CONCURRENT_AMENDMENT_CONFLICT');
    // Verify the CAS payload stamped close_date === '2026-12-10' (targetCloseDate)
    const closeUpdate = state.updates.find((u) => u.table === 'commander_day_closes');
    expect(closeUpdate.patch.close_date).toBe('2026-12-10');
  });

  it('close-day-toke-summary paginates >1,000 dealer rotations accurately', async () => {
    const { default: handler } = await import('../../pages/api/reports/close-day-toke-summary.js');
    const rotations = Array.from({ length: 1150 }, (_, i) => ({
      id: `rot-${String(i + 1).padStart(5, '0')}`,
      venue_id: 10, dealer_id: 'd-1', dealer_name: 'Alex Dealer',
      table_number: 1, duration_minutes: 30, hands_dealt: 10, tips_reported: 2,
      rotation_date: '2026-12-10', started_at: '2026-12-10T18:00:00.000Z',
    }));
    state.sb = createMaxRowsSupabase({ commander_dealer_rotations: rotations });
    const res = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10', date: '2026-12-10' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.total_downs).toBe(1150);
    expect(res.body.data.total_tokes).toBe(2300);
  });

  it('time-clock GET self-scopes non-privileged dealers and paginates >1,000 entries for managers', async () => {
    const { default: handler } = await import('../../pages/api/time-clock.js');
    const nowIso = new Date().toISOString();
    const rows = Array.from({ length: 1100 }, (_, i) => ({
      id: `tc-${String(i + 1).padStart(5, '0')}`,
      venue_id: 10,
      staff_id: i === 0 ? 'st-dlr' : 'st-other',
      clock_in: nowIso,
      clock_out: nowIso,
      hours_worked: 1,
      notes: '',
    }));
    state.sb = createMaxRowsSupabase({
      commander_time_clock: rows,
      commander_staff: [
        { id: 'st-dlr', venue_id: 10, display_name: 'Dealer One', role: 'dealer' },
        { id: 'st-other', venue_id: 10, display_name: 'Other Staff', role: 'cashier' },
      ],
    });

    // Dealer only sees own shift (1 entry, not peers' 1,099 entries)
    state.staff = { id: 'st-dlr', venue_id: 10, role: 'dealer', display_name: 'Dealer One' };
    const resDealer = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resDealer);
    expect(resDealer.statusCode).toBe(200);
    expect(resDealer.body.data.entries.length).toBe(1);
    expect(resDealer.body.data.entries[0].staff_id).toBe('st-dlr');

    // Manager sees all 1,100 paginated entries
    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Mgr' };
    const resMgr = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10' } }, resMgr);
    expect(resMgr.statusCode).toBe(200);
    expect(resMgr.body.data.entries.length).toBe(1100);
  });

  it('venues/[id]/analytics enforces MANAGER_ROLES (403 for floor/cashier/dealer) and paginates >1,000 sessions', async () => {
    const { default: handler } = await import('../../pages/api/venues/[id]/analytics.js');
    const nowIso = new Date().toISOString();
    const sessions = Array.from({ length: 1120 }, (_, i) => ({
      id: `ps-${String(i + 1).padStart(5, '0')}`, venue_id: 10, status: 'active',
      check_in_at: nowIso, total_time_minutes: 60,
    }));
    state.sb = createMaxRowsSupabase({
      commander_tables: [{ id: 't-1', venue_id: 10, status: 'active' }],
      commander_games: [],
      commander_waitlist: [],
      commander_player_sessions: sessions,
      commander_tournaments: [],
      commander_analytics_daily: [],
    });

    state.staff = { id: 'st-flr', venue_id: 10, role: 'floor', display_name: 'Floor' };
    const resDeny = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { id: '10' } }, resDeny);
    expect(resDeny.statusCode).toBe(403);

    state.staff = { id: 'st-mgr', venue_id: 10, role: 'manager', display_name: 'Mgr' };
    const resOk = mockRes();
    await handler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { id: '10' } }, resOk);
    expect(resOk.statusCode).toBe(200);
    expect(resOk.body.data.summary.totalSessions).toBe(1120);
  });

  it('multi-venue-rollup & room-intelligence paginate >1,000 rows (including composite-PK commander_table_seats)', async () => {
    const { default: rollupHandler } = await import('../../pages/api/analytics/multi-venue-rollup.js');
    const { default: intelHandler } = await import('../../pages/api/analytics/room-intelligence.js');
    const nowIso = new Date().toISOString();

    const cash = Array.from({ length: 1100 }, (_, i) => ({
      id: `tx-${String(i + 1).padStart(5, '0')}`, venue_id: 10, type: 'cashout',
      amount: 10, player_name: `P${i}`, payment_method: 'cash', notes: '', voided_at: null, created_at: nowIso,
    }));
    state.sb = createMaxRowsSupabase({
      poker_venues: [{ id: 10, name: 'Club Ten', city: 'Austin', state: 'TX' }],
      commander_staff: [],
      commander_tables: [{ id: 'tbl-1', venue_id: 10, status: 'in_use' }],
      commander_waitlist: [],
      commander_dealer_rotations: [],
      commander_cash_transactions: cash,
      commander_tax_events: [],
    });
    const resRollup = mockRes();
    await rollupHandler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: {} }, resRollup);
    expect(resRollup.statusCode).toBe(200);
    expect(resRollup.body.data.totals.recent_payouts_count).toBe(1100);
    expect(resRollup.body.data.truncated).toEqual([]);

    const seats = Array.from({ length: 1050 }, (_, i) => ({
      venue_id: 10, table_number: Math.floor(i / 9) + 1, seat_number: (i % 9) + 1, status: 'occupied',
    }));
    state.sb = createMaxRowsSupabase({
      commander_waitlist: [],
      commander_waitlist_history: [],
      commander_tables: [{ id: 't-1', venue_id: 10, table_number: 1, max_seats: 9, status: 'in_use' }],
      commander_games: [],
      commander_table_seats: seats,
    });
    const resIntel = mockRes();
    await intelHandler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: { venue_id: '10', days: '7' } }, resIntel);
    expect(resIntel.statusCode).toBe(200);
    expect(resIntel.body.data.utilization.occupied_seats).toBe(1050);
  });

  it('time-billing payment blocks with 403 SECOND_FACTOR_REQUIRED before touching DB when guardCageSecondFactor refuses', async () => {
    const { default: handler } = await import('../../pages/api/time-billing/sessions/[id]/payment.js');
    state.secondFactorAllow = false;
    state.queries = [];
    const res = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 's' },
      query: { id: 'sess-1' },
      body: { amount: 20, payment_method: 'cash', idempotency_key: 'idem-1' },
    }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('SECOND_FACTOR_REQUIRED');
    expect(state.queries).toHaveLength(0);
  });

  it('reports/tax-packet buildTaxPacketSummary uses venue timezone + rolloverHour instead of UTC slice', async () => {
    const { buildTaxPacketSummary } = await import('../../pages/api/reports/tax-packet.js');
    // 2026-12-11T04:30:00.000Z = 2026-12-10 22:30 America/Chicago (would be 2026-12-11 under UTC slice!)
    const summary = buildTaxPacketSummary({
      year: 2026,
      timeZone: 'America/Chicago',
      rolloverHour: 0,
      taxEvents: [{
        id: 'ev-late', event_type: 'high_hand', gross_amount: 2500, buy_in: 0, net_amount: 2500,
        created_at: '2026-12-11T04:30:00.000Z',
      }],
      entries: [{
        id: 'en-late', tournament_id: 't-1', player_name: 'Late Winner', status: 'eliminated',
        total_invested: 500, payout_amount: 6000, paid_at: '2026-12-11T04:30:00.000Z',
      }],
    });
    expect(summary.w2g_events.every((e) => e.event_date === '2026-12-10')).toBe(true);
  });

  it('room-presets atomic .eq(status, available) claim skips concurrently claimed table without creating orphaned game', async () => {
    const { default: handler } = await import('../../pages/api/room-presets.js');
    state.sb = createMaxRowsSupabase({
      commander_room_presets: [{
        id: 'pre-1', venue_id: 10, name: 'Morning',
        tables: { tables: [{ table_numbers: [1], game_type: 'nlh', stakes: '1/3' }], promotions: [], tournaments: [] },
      }],
      commander_venue_settings: [{
        venue_id: 10, room_open: true,
        desk_customization: {
          tc_config: {
            last_open_day: { opened_at: '2026-12-10T15:00:00.000Z', business_date: '2026-12-10', opening_bank: 1000, opened_by: 'st-mgr' },
          },
        },
      }],
      commander_tables: [{ id: 'tbl-1', venue_id: 10, table_number: 1, status: 'available' }],
      commander_games: [],
    });

    // Simulate concurrent claim winning right before our atomic UPDATE: update returns null row
    state.customFrom = (table) => {
      if (table === 'commander_tables') {
        const q = state.sb.from(table);
        q.update = (patch) => {
          state.updates.push({ table, patch });
          const empty = { eq: () => empty, is: () => empty, select: () => empty, maybeSingle: async () => ({ data: null, error: null }) };
          return empty;
        };
        return q;
      }
      return null;
    };

    const res = mockRes();
    await handler({
      method: 'POST',
      headers: { 'x-staff-session': 's' },
      query: { id: 'pre-1', action: 'apply' },
      body: {},
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data.games_opened).toBe(0);
    expect(res.body.data.conflicts.length).toBe(1);
    expect(state.inserts.filter((i) => i.table === 'commander_games')).toHaveLength(0);
  });

  it('games/live batches waitlist counts in 1 query (no N+1), escapes ilike wildcards, and never exposes dealer_staff_id', async () => {
    const { default: handler } = await import('../../pages/api/games/live.js');
    const nowIso = new Date().toISOString();
    state.sb = createMaxRowsSupabase({
      commander_games: [
        { id: 'g-1', venue_id: 10, game_type: 'nlh', stakes: '$1/$3', status: 'running', dealer_staff_id: 'secret-staff', created_at: nowIso, 'poker_venues.is_active': true },
        { id: 'g-2', venue_id: 10, game_type: 'plo', stakes: '2/5', status: 'running', dealer_staff_id: 'secret-staff-2', created_at: nowIso, 'poker_venues.is_active': true },
        { id: 'g-3', venue_id: 10, game_type: 'nlh', stakes: '2/5', status: 'running', dealer_staff_id: 'secret-staff-3', created_at: nowIso, 'poker_venues.is_active': true },
      ],
      commander_waitlist: [
        { id: 'w-1', venue_id: 10, game_type: 'NLH', stakes: '1/3', status: 'waiting', created_at: nowIso },
        { id: 'w-2', venue_id: 10, game_type: 'nlh', stakes: '$1/$3', status: 'called', created_at: nowIso },
        { id: 'w-3', venue_id: 10, game_type: 'plo', stakes: '2/5', status: 'waiting', created_at: nowIso },
      ],
    });

    const res = mockRes();
    await handler({ method: 'GET', headers: {}, query: {} }, res);
    expect(res.statusCode).toBe(200);
    const wlQueries = state.queries.filter((q) => q.table === 'commander_waitlist' && q.op === 'from');
    expect(wlQueries).toHaveLength(1);
    expect(res.body.data.games.find((g) => g.id === 'g-1').waitlist_count).toBe(2);
    expect(res.body.data.games.find((g) => g.id === 'g-2').waitlist_count).toBe(1);
    expect(res.body.data.games.find((g) => g.id === 'g-3').waitlist_count).toBe(0);
    expect(JSON.stringify(res.body)).not.toContain('dealer_staff_id');

    // Wildcard escaping on game_type
    state.queries = [];
    const resWild = mockRes();
    await handler({ method: 'GET', headers: {}, query: { game_type: 'nlh%_\\' } }, resWild);
    const ilikeCall = state.queries.find((q) => q.table === 'commander_games' && q.op === 'ilike');
    expect(ilikeCall?.pat).toBe('nlh\\%\\_\\\\');
  });

  it('leagues/active and leagues/index batch standings counts in 1 query (no N+1)', async () => {
    const { default: activeHandler } = await import('../../pages/api/leagues/active.js');
    const { default: staffHandler } = await import('../../pages/api/leagues/index.js');

    state.sb = createMaxRowsSupabase({
      commander_leagues: [
        { id: 'l-1', venue_id: 10, venues: [10], name: 'League 1', status: 'active', created_at: '2026-12-01T00:00:00Z' },
        { id: 'l-2', venue_id: 10, venues: [10], name: 'League 2', status: 'active', created_at: '2026-12-02T00:00:00Z' },
        { id: 'l-3', venue_id: 10, venues: [10], name: 'League 3', status: 'active', created_at: '2026-12-03T00:00:00Z' },
      ],
      commander_league_standings: [
        { id: 's-1', league_id: 'l-1' },
        { id: 's-2', league_id: 'l-1' },
        { id: 's-3', league_id: 'l-2' },
      ],
    });

    // Public active leagues
    state.queries = [];
    const resPub = mockRes();
    await activeHandler({ method: 'GET', headers: {}, query: { venue_id: '10' } }, resPub);
    expect(resPub.statusCode).toBe(200);
    expect(state.queries.filter((q) => q.table === 'commander_league_standings' && q.op === 'from')).toHaveLength(1);
    expect(resPub.body.data.leagues.find((l) => l.id === 'l-1').player_count).toBe(2);
    expect(resPub.body.data.leagues.find((l) => l.id === 'l-2').player_count).toBe(1);
    expect(resPub.body.data.leagues.find((l) => l.id === 'l-3').player_count).toBe(0);

    // Staff leagues
    state.queries = [];
    const resStaff = mockRes();
    await staffHandler({ method: 'GET', headers: { 'x-staff-session': 's' }, query: {} }, resStaff);
    expect(resStaff.statusCode).toBe(200);
    expect(state.queries.filter((q) => q.table === 'commander_league_standings' && q.op === 'from')).toHaveLength(1);
    expect(resStaff.body.data.leagues.find((l) => l.id === 'l-1').player_count).toBe(2);
  });

  it('leaderboards/[id]/entries updateRankings paginates >1,000 entries and updates ranks in batches when RPC falls back', async () => {
    const { default: handler } = await import('../../pages/api/leaderboards/[id]/entries.js');
    const lbEntries = Array.from({ length: 1050 }, (_, i) => ({
      id: `lbe-${String(i + 1).padStart(5, '0')}`,
      leaderboard_id: 'lb-1',
      player_key: `m:mem-${i + 1}`,
      score: i + 1,
      rank: null,
    }));
    state.sb = createMaxRowsSupabase({
      commander_leaderboards: [{
        id: 'lb-1', venue_id: 10, name: 'Monthly Hours', leaderboard_type: 'hours_played',
        status: 'active', settings: {},
      }],
      commander_leaderboard_entries: lbEntries,
    });
    state.rpcImpl = (name) => {
      if (name === 'update_leaderboard_rankings') {
        return { data: null, error: { message: 'rpc missing' } };
      }
      return { data: null, error: null };
    };
    const res = mockRes();
    await handler({
      method: 'DELETE',
      headers: { 'x-staff-session': 's' },
      query: { id: 'lb-1', entry_id: 'lbe-00001' },
      body: {},
    }, res);
    expect(res.statusCode).toBe(200);
    // All remaining 1,049 entries received rank updates (paginated past 1,000!)
    const rankUpdates = state.updates.filter((u) => u.table === 'commander_leaderboard_entries' && u.patch?.rank != null);
    expect(rankUpdates.length).toBe(1049);
  });
});
