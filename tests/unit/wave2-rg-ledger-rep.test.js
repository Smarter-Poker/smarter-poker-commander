/**
 * Wave 2D Regression Tests: Responsible Gaming, Arena Ledger & Player Reputation
 *
 * Proves all P0 bug fixes & P1 Table Captain 1:1+ upgrades:
 *  - RG-P0-1: /api/responsible-gaming/check/[playerId] resolves BOTH commander_members.id
 *             and auth user_id, plus detects venue bans on commander_members.
 *  - RG-P0-2: /api/responsible-gaming/check/[playerId] fails CLOSED (HTTP 500) on DB error
 *             and evaluates spending limits accurately (daily/weekly/monthly/session/time).
 *  - RG-P0-3: GET /api/responsible-gaming/exclusion returns real active exclusions,
 *             venue bans, and exact member counts (never nonexistent commander_members columns).
 *  - RG-P1:   Staff-assisted exclusion & spending limit enrollment works on PIN terminals
 *             (x-staff-session without Bearer JWT); Manager PATCH enforces cooling-off & extend.
 *  - AL-P0-1/AL-P0-2: GET /api/arena-ledger enforces guardStaff + venue scoping, aggregates
 *             cashier, time billing, comp ledger, and audit logs cleanly with null-safe fields,
 *             accurate KPI totals, and Supabase v2 compatibility (no .catch on builder).
 *  - RP-P0-1/RP-P0-4: /api/reputation scopes player reviews to venue_id, resolves club-only
 *             member names from commander_members, and pages/commander/reputation.js breaks
 *             the first-review deadlock in dark #SMARTERDESIGN theme.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const mockState = {
  staff: {
    id: 'staff-1111',
    user_id: 'user-staff-1',
    venue_id: 42,
    role: 'manager',
    display_name: 'Dana Manager'
  },
  user: null,
  fromImpl: null,
  authUser: null
};

/**
 * Supabase v2-accurate thenable PostgrestFilterBuilder with NO .catch() method.
 */
function makeV2Builder(resultOrFn) {
  const calls = [];
  const builder = {
    _calls: calls,
    select: (...a) => { calls.push(['select', ...a]); return builder; },
    insert: (...a) => { calls.push(['insert', ...a]); return builder; },
    update: (...a) => { calls.push(['update', ...a]); return builder; },
    upsert: (...a) => { calls.push(['upsert', ...a]); return builder; },
    delete: (...a) => { calls.push(['delete', ...a]); return builder; },
    eq: (...a) => { calls.push(['eq', ...a]); return builder; },
    neq: (...a) => { calls.push(['neq', ...a]); return builder; },
    in: (...a) => { calls.push(['in', ...a]); return builder; },
    is: (...a) => { calls.push(['is', ...a]); return builder; },
    not: (...a) => { calls.push(['not', ...a]); return builder; },
    or: (...a) => { calls.push(['or', ...a]); return builder; },
    gte: (...a) => { calls.push(['gte', ...a]); return builder; },
    lte: (...a) => { calls.push(['lte', ...a]); return builder; },
    lt: (...a) => { calls.push(['lt', ...a]); return builder; },
    order: (...a) => { calls.push(['order', ...a]); return builder; },
    limit: (...a) => { calls.push(['limit', ...a]); return builder; },
    maybeSingle: (...a) => { calls.push(['maybeSingle', ...a]); return builder; },
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => (typeof resultOrFn === 'function' ? resultOrFn(calls) : resultOrFn))
        .then(onFulfilled, onRejected);
    }
  };
  return builder;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => {
      if (mockState.fromImpl) return mockState.fromImpl(table);
      return makeV2Builder({ data: [], error: null, count: 0 });
    },
    auth: {
      getUser: vi.fn(async () => {
        if (!mockState.authUser) return { data: { user: null }, error: { message: 'Invalid Token' } };
        return { data: { user: mockState.authUser }, error: null };
      })
    }
  })
}));

vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
      return null;
    }
    return mockState.staff;
  }),
  guardManager: vi.fn(async (_req, res) => {
    if (!mockState.staff) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Staff Auth Required' } });
      return null;
    }
    if (!['owner', 'manager'].includes(mockState.staff.role)) {
      res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Manager Role Required' } });
      return null;
    }
    return mockState.staff;
  }),
  requireAuth: vi.fn(async (_req, res) => {
    if (!mockState.user) {
      res.status(401).json({ success: false, error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' } });
      return null;
    }
    return mockState.user;
  })
}));

vi.mock('../../src/lib/apiRateLimit', () => ({
  applyRateLimit: () => true,
  LIMITS: { write: {}, read: {} }
}));

vi.mock('../../src/lib/apiErrorHandler', () => ({
  reportApiError: vi.fn()
}));

function makeReqRes({ method = 'GET', query = {}, body = {}, headers = {} } = {}) {
  const req = { method, query, body, headers };
  const resHeaders = {};
  const res = {
    statusCode: 200,
    headersSent: false,
    body: null,
    headers: resHeaders,
    setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; }
  };
  return { req, res };
}

beforeEach(() => {
  mockState.staff = {
    id: 'staff-1111',
    user_id: 'user-staff-1',
    venue_id: 42,
    role: 'manager',
    display_name: 'Dana Manager'
  };
  mockState.user = null;
  mockState.authUser = null;
  mockState.fromImpl = null;
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. Responsible Gaming Check API
// ═════════════════════════════════════════════════════════════════════════════

describe('GET /api/responsible-gaming/check/[playerId] (RG-P0-1 & RG-P0-2)', () => {
  it('resolves commander_members.id to auth user_id and catches self-exclusion (RG-P0-1)', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/check/[playerId].js');
    const seenExclusionIds = [];

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'member-uuid-1', user_id: 'auth-user-99', first_name: 'Alex', last_name: 'River', membership_status: 'active', venue_id: 42 }],
          error: null
        });
      }
      if (table === 'commander_self_exclusions') {
        return makeV2Builder((calls) => {
          const inCall = calls.find((c) => c[0] === 'in' && c[1] === 'player_id');
          if (inCall) seenExclusionIds.push(...inCall[2]);
          return {
            data: [{
              id: 'ex-1',
              player_id: 'auth-user-99',
              exclusion_type: 'self',
              scope: 'venue',
              venue_id: 42,
              expires_at: new Date(Date.now() + 86400000 * 30).toISOString(),
              lifted_at: null,
              exclusion_status: 'active'
            }],
            error: null
          };
        });
      }
      if (table === 'commander_spending_limits') {
        return makeV2Builder({ data: [], error: null });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({
      method: 'GET',
      query: { playerId: 'member-uuid-1', venue_id: '42' }
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(seenExclusionIds).toContain('member-uuid-1');
    expect(res.body.success).toBe(true);
    expect(res.body.data.is_excluded).toBe(true);
    expect(res.body.data.can_play).toBe(false);
    expect(res.body.data.exclusion.id).toBe('ex-1');
  });

  it('fails CLOSED (HTTP 500) when exclusion lookup errors — never returns clear (RG-P0-2)', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/check/[playerId].js');

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({ data: [], error: null });
      }
      if (table === 'commander_self_exclusions') {
        return makeV2Builder({ data: null, error: { message: 'Database Timeout' } });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({
      method: 'GET',
      query: { playerId: 'player-1', venue_id: '42' }
    });
    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.data).toBeUndefined();
  });

  it('detects venue-banned members even without a commander_self_exclusions row', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/check/[playerId].js');

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'member-ban-1', user_id: null, first_name: 'Sam', last_name: 'Tilt', membership_status: 'banned', venue_id: 42 }],
          error: null
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({
      method: 'GET',
      query: { playerId: 'member-ban-1', venue_id: '42' }
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.is_excluded).toBe(true);
    expect(res.body.data.is_venue_banned).toBe(true);
    expect(res.body.data.can_play).toBe(false);
  });

  it('evaluates spending limits accurately and blocks play when daily cap is reached (RG-P0-2)', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/check/[playerId].js');

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'm-2', user_id: 'u-2', first_name: 'Casey', last_name: 'Pro', membership_status: 'active', venue_id: 42 }],
          error: null
        });
      }
      if (table === 'commander_self_exclusions') {
        return makeV2Builder({ data: [], error: null });
      }
      if (table === 'commander_spending_limits') {
        return makeV2Builder({
          data: [{ player_id: 'u-2', daily_limit: 500, weekly_limit: 2000, enabled: true }],
          error: null
        });
      }
      if (table === 'commander_player_sessions') {
        return makeV2Builder({
          data: [{ total_buyin: 600, check_in_at: new Date(Date.now() - 3600000).toISOString() }],
          error: null
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({
      method: 'GET',
      query: { playerId: 'm-2', venue_id: '42' }
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.is_excluded).toBe(false);
    expect(res.body.data.limit_reached).toBe(true);
    expect(res.body.data.limit_type).toBe('daily');
    expect(res.body.data.can_play).toBe(false);
  });

  it('rejects cross-venue query with 403', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/check/[playerId].js');
    const { req, res } = makeReqRes({
      method: 'GET',
      query: { playerId: 'p-1', venue_id: '999' }
    });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. Responsible Gaming Registry, Enrollment & Manager Lift/Extend API
// ═════════════════════════════════════════════════════════════════════════════

describe('/api/responsible-gaming/exclusion (RG-P0-3 & P1 Registry)', () => {
  it('GET returns real active exclusions, venue bans, and exact member count', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/exclusion.js');
    let memberCallIndex = 0;

    mockState.fromImpl = (table) => {
      if (table === 'commander_self_exclusions') {
        return makeV2Builder({
          data: [
            {
              id: 'ex-active',
              player_id: 'u-active',
              exclusion_type: 'self',
              scope: 'venue',
              venue_id: 42,
              expires_at: new Date(Date.now() + 86400000 * 10).toISOString(),
              lifted_at: null,
              created_at: new Date().toISOString()
            },
            {
              id: 'ex-expired',
              player_id: 'u-old',
              exclusion_type: 'cooling_off',
              scope: 'venue',
              venue_id: 42,
              expires_at: new Date(Date.now() - 86400000).toISOString(),
              lifted_at: null,
              created_at: new Date(Date.now() - 86400000 * 10).toISOString()
            }
          ],
          error: null
        });
      }
      if (table === 'commander_members') {
        memberCallIndex++;
        if (memberCallIndex === 1) {
          // Exact head count query
          return makeV2Builder({ data: null, count: 438, error: null });
        }
        if (memberCallIndex === 2) {
          // Banned members query
          return makeV2Builder({
            data: [{ id: 'm-banned', user_id: null, first_name: 'Pat', last_name: 'Banned', member_number: '1044', membership_status: 'banned' }],
            error: null
          });
        }
        // Name enrichment query (commander_members has id, no user_id column)
        return makeV2Builder({
          data: [{ id: 'u-active', first_name: 'Jordan', last_name: 'Ace', member_number: '1002' }],
          error: null
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '42', status: 'all' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.summary.total_members).toBe(438);
    expect(res.body.data.summary.active_exclusions).toBe(2);
    expect(res.body.data.summary.active_venue_bans).toBe(1);
    expect(res.body.data.summary.expired_count).toBe(1);
    const activeRow = res.body.data.exclusions.find((e) => e.id === 'ex-active');
    expect(activeRow.player_name).toBe('Jordan Ace');
    expect(activeRow.computed_status).toBe('active');
  });

  it('POST supports staff-assisted enrollment on PIN terminals without Bearer JWT', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/exclusion.js');
    let insertedPayload = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'm-55', user_id: 'u-55', first_name: 'Taylor', last_name: 'Fold', venue_id: 42 }],
          error: null
        });
      }
      if (table === 'commander_self_exclusions') {
        return makeV2Builder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) insertedPayload = ins[1];
          return { data: { id: 'ex-new', ...insertedPayload }, error: null };
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({
      method: 'POST',
      headers: { 'x-staff-session': 'signed-pin-session' },
      body: {
        staff_assisted: true,
        venue_id: 42,
        member_id: 'm-55',
        exclusion_type: 'self',
        scope: 'venue',
        duration_days: 30,
        reason: 'Player Requested'
      }
    });
    await handler(req, res);

    expect(res.statusCode).toBe(201);
    // commander_members has no user_id column: a member's row is keyed by the
    // member id and tied to the member (QA wave 2 E, O-1).
    expect(insertedPayload.player_id).toBe('m-55');
    expect(insertedPayload.member_id).toBe('m-55');
    expect(insertedPayload.venue_id).toBe(42);
    expect(insertedPayload.duration_days).toBe(30);
  });

  it('PATCH enforces 7-day cooling-off on self-exclusions and allows manager extend', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/exclusion.js');

    mockState.fromImpl = (table) => {
      if (table === 'commander_self_exclusions') {
        return makeV2Builder({
          data: {
            id: 'ex-recent',
            player_id: 'u-9',
            exclusion_type: 'self',
            venue_id: 42,
            created_at: new Date(Date.now() - 2 * 86400000).toISOString(),
            expires_at: new Date(Date.now() + 28 * 86400000).toISOString(),
            duration_days: 30,
            lifted_at: null
          },
          error: null
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    // Lift within 7 days must fail with 400 COOLING_PERIOD
    const liftReq = makeReqRes({
      method: 'PATCH',
      headers: { 'x-staff-session': 'signed-mgr' },
      body: { exclusion_id: 'ex-recent', action: 'lift' }
    });
    await handler(liftReq.req, liftReq.res);
    expect(liftReq.res.statusCode).toBe(400);
    expect(liftReq.res.body.error.code).toBe('COOLING_PERIOD');

    // Extend must succeed with 200
    const extReq = makeReqRes({
      method: 'PATCH',
      headers: { 'x-staff-session': 'signed-mgr' },
      body: { exclusion_id: 'ex-recent', action: 'extend', extend_days: 60 }
    });
    await handler(extReq.req, extReq.res);
    expect(extReq.res.statusCode).toBe(200);
    expect(extReq.res.body.success).toBe(true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Responsible Gaming Limits API (PIN Terminal Compatibility)
// ═════════════════════════════════════════════════════════════════════════════

describe('/api/responsible-gaming/limits (PIN Staff Auth & Validation)', () => {
  it('allows PIN staff (x-staff-session, no Bearer) to PUT limits for a venue member', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/limits.js');
    let upserted = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({ data: [{ id: 'm-77', user_id: 'u-77', venue_id: 42 }], error: null });
      }
      if (table === 'commander_spending_limits') {
        return makeV2Builder((calls) => {
          const up = calls.find((c) => c[0] === 'upsert');
          if (up) upserted = up[1];
          return { data: upserted, error: null };
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({
      method: 'PUT',
      headers: { 'x-staff-session': 'signed-pin-session' },
      body: { member_id: 'm-77', venue_id: 42, daily_limit: 500, weekly_limit: 1500, enabled: true }
    });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(upserted.player_id).toBe('m-77');
    expect(upserted.daily_limit).toBe(500);
    expect(upserted.weekly_limit).toBe(1500);
  });

  it('rejects negative limit values with 400', async () => {
    const { default: handler } = await import('../../pages/api/responsible-gaming/limits.js');
    mockState.fromImpl = () => makeV2Builder({ data: [], error: null });

    const { req, res } = makeReqRes({
      method: 'PUT',
      headers: { 'x-staff-session': 'signed-pin-session' },
      body: { member_id: 'm-77', daily_limit: -100 }
    });
    await handler(req, res);
    expect(res.statusCode).toBe(400);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. Arena Ledger API (AL-P0-1, AL-P0-2, P1)
// ═════════════════════════════════════════════════════════════════════════════

describe('GET /api/arena-ledger (AL-P0-1, AL-P0-2, P1 Aggregation)', () => {
  it('aggregates cashier, time billing, comps, and audit logs safely even with null table fields', async () => {
    const { default: handler } = await import('../../pages/api/arena-ledger.js');

    mockState.fromImpl = (table) => {
      if (table === 'commander_cash_transactions') {
        return makeV2Builder({
          data: [
            { id: 'c1', type: 'buy_in', amount: 300, player_name: 'Alice', table_number: null, created_at: '2026-12-01T18:00:00Z' },
            { id: 'c2', type: 'cash_out', amount: 120, player_name: 'Bob', table_number: 4, created_at: '2026-12-01T18:10:00Z' },
            { id: 'c3', type: 'buy_in', amount: 999, player_name: 'Voided', table_number: 2, voided_at: '2026-12-01T18:15:00Z', created_at: '2026-12-01T18:05:00Z' }
          ],
          error: null
        });
      }
      if (table === 'commander_table_sessions') {
        return makeV2Builder({
          data: [
            { id: 's1', player_name: 'Alice', table_number: 3, seat_number: 5, status: 'completed', amount_paid: 45, total_charge: 45, duration_minutes: 180, started_at: '2026-12-01T15:00:00Z', ended_at: '2026-12-01T18:20:00Z' }
          ],
          error: null
        });
      }
      if (table === 'commander_member_comp_log') {
        return makeV2Builder({
          data: [
            { id: 'k1', member_id: 'mem-1', type: 'award', amount: 25, comp_category: 'free_food', notes: 'Dinner', created_at: '2026-12-01T18:25:00Z' }
          ],
          error: null
        });
      }
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'mem-1', first_name: 'Chris', last_name: 'Comp', member_number: '501' }],
          error: null
        });
      }
      if (table === 'commander_audit_logs') {
        return makeV2Builder({
          data: [
            { id: 'a1', action: null, action_category: 'security', target_type: null, created_at: '2026-12-01T18:30:00Z' }
          ],
          error: null
        });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '42', category: 'all' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.success).toBe(true);

    const { entries, summary } = res.body.data;
    expect(entries).toHaveLength(6);
    // Voided buy-in ($999) is excluded from total_buy_ins & net_drop
    expect(summary.total_buy_ins).toBe(300);
    expect(summary.total_cash_outs).toBe(120);
    expect(summary.net_drop).toBe(180);
    expect(summary.time_billing_collected).toBe(45);
    expect(summary.comps_issued).toBe(25);

    // Null table_number & null action normalized safely
    const cageBuyIn = entries.find((e) => e.id === 'cash-c1');
    expect(cageBuyIn.table_label).toBe('Cage');
    const compEntry = entries.find((e) => e.id === 'comp-k1');
    expect(compEntry.actor_name).toBe('Chris Comp');
    const auditEntry = entries.find((e) => e.id === 'audit-a1');
    expect(auditEntry.action_type).toBe('audit_event');
    expect(auditEntry.table_label).toBe('Venue');
  });

  it('rejects cross-venue ledger requests with 403', async () => {
    const { default: handler } = await import('../../pages/api/arena-ledger.js');
    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '999' } });
    await handler(req, res);
    expect(res.statusCode).toBe(403);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. Player Reputation API (RP-P0-4 & RP-P0-1)
// ═════════════════════════════════════════════════════════════════════════════

describe('/api/reputation (RP-P0-4 Venue Scoping & Club Member Resolution)', () => {
  it('scopes GET ?player_id= reviews strictly to staff venue_id', async () => {
    const { default: handler } = await import('../../pages/api/reputation.js');
    let reviewEqVenue = null;

    mockState.fromImpl = (table) => {
      if (table === 'commander_player_reputation') {
        return makeV2Builder((calls) => {
          const vCall = calls.find((c) => c[0] === 'eq' && c[1] === 'venue_id');
          if (vCall) reviewEqVenue = vCall[2];
          return { data: [{ id: 'r1', venue_id: 42, comment: 'Great Etiquette', context: 'cash_game', reviewer_type: 'staff' }], error: null };
        });
      }
      if (table === 'commander_player_reputation_scores') {
        return makeV2Builder({ data: { player_id: 'p-1', overall_score: 4.5, total_reviews: 1 }, error: null });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({ method: 'GET', query: { player_id: 'p-1' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(reviewEqVenue).toBe(42);
  });

  it('resolves club-only member names from commander_members (never "Unknown")', async () => {
    const { default: handler } = await import('../../pages/api/reputation.js');

    mockState.fromImpl = (table) => {
      if (table === 'commander_player_reputation') {
        return makeV2Builder({
          data: [{ player_id: 'club-member-7', reliability: 5, sportsmanship: 4, etiquette: 5, communication: 4, context: 'tournament', created_at: '2026-12-01T12:00:00Z' }],
          error: null
        });
      }
      if (table === 'commander_player_reputation_scores') {
        return makeV2Builder({
          data: [{ player_id: 'club-member-7', overall_score: 4.5, total_reviews: 1 }],
          error: null
        });
      }
      if (table === 'commander_members') {
        return makeV2Builder({
          data: [{ id: 'club-member-7', user_id: null, first_name: 'Elena', last_name: 'Flush', member_number: '209' }],
          error: null
        });
      }
      if (table === 'profiles') {
        return makeV2Builder({ data: [], error: null });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const { req, res } = makeReqRes({ method: 'GET', query: { venue_id: '42' } });
    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.scores).toHaveLength(1);
    expect(res.body.data.scores[0].player_name).toBe('Elena Flush');
    expect(res.body.data.scores[0].member_number).toBe('209');
  });

  it('rejects cross-venue POST and derives reviewer_id/venue_id from staff session', async () => {
    const { default: handler } = await import('../../pages/api/reputation.js');

    // Cross-venue rejection
    const bad = makeReqRes({ method: 'POST', body: { player_id: 'p-1', venue_id: 999, reliability: 4 } });
    await handler(bad.req, bad.res);
    expect(bad.res.statusCode).toBe(403);

    // Valid venue POST derives reviewer_id & venue_id from staff session
    let inserted = null;
    mockState.fromImpl = (table) => {
      if (table === 'commander_members') {
        return makeV2Builder({ data: [{ id: 'mem-9', user_id: 'usr-9' }], error: null });
      }
      if (table === 'commander_player_reputation') {
        return makeV2Builder((calls) => {
          const ins = calls.find((c) => c[0] === 'insert');
          if (ins) {
            inserted = ins[1];
            return { data: { id: 'rev-1', ...inserted }, error: null };
          }
          return { data: [{ reliability: 5, sportsmanship: 5, etiquette: 4, communication: 4 }], error: null };
        });
      }
      if (table === 'commander_player_reputation_scores') {
        return makeV2Builder({ data: null, error: null });
      }
      return makeV2Builder({ data: [], error: null });
    };

    const ok = makeReqRes({
      method: 'POST',
      body: {
        member_id: 'mem-9',
        reviewer_id: 'forged-hacker-id',
        reviewer_type: 'player',
        reliability: 5,
        sportsmanship: 5,
        etiquette: 4,
        communication: 4,
        context: 'cash_game'
      }
    });
    await handler(ok.req, ok.res);

    expect(ok.res.statusCode).toBe(201);
    expect(inserted.player_id).toBe('mem-9');
    expect(inserted.reviewer_id).toBe('staff-1111');
    expect(inserted.reviewer_type).toBe('staff');
    expect(inserted.venue_id).toBe(42);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 6. Frontend Source Law & Anti-Regression Verification
// ═════════════════════════════════════════════════════════════════════════════

describe('Wave 2D Frontend Source Contracts', () => {
  it('responsible-gaming.js fails closed, renders limit_reached, and exposes Registry + Enroll tabs', () => {
    const src = read('pages/commander/responsible-gaming.js');
    expect(src).toContain('Check Failed - Verify Manually Before Seating');
    expect(src).toContain('check_failed: true');
    expect(src).toContain('limit_reached');
    expect(src).toContain('Active Registry');
    expect(src).toContain('Enroll & Limits');
    expect(src).toContain('apiData');
    expect(src).toContain('<LoadError');
    expect(src).not.toMatch(/m\.is_excluded\s*\|\|\s*m\.self_excluded/);
  });

  it('arena-ledger.js uses authenticated /api/commander/arena-ledger with CSV export and no direct club_arena_* query', () => {
    const src = read('pages/commander/arena-ledger.js');
    expect(src).toContain('/api/commander/arena-ledger');
    expect(src).toContain('Export CSV');
    expect(src).toContain('<LoadError');
    expect(src).not.toContain('club_arena_audit_logs');
    expect(src).not.toContain('club_arena_messages');
    expect(src).not.toContain("from '../../src/lib/supabase'");
  });

  it('reputation.js breaks first-review deadlock with member picker and uses dark #SMARTERDESIGN theme', () => {
    const src = read('pages/commander/reputation.js');
    expect(src).toContain('/api/commander/members/search');
    expect(src).toContain('New Review');
    expect(src).toContain('Log First Player Review');
    expect(src).toContain('useCommanderSync');
    expect(src).toContain('<PageBar');
    expect(src).toContain('<LoadError');
    expect(src).toContain('#040D18');
    // 2026-12-11 rebuild: stars moved from #00D4FF to the palette cyan #22D3EE,
    // then (same day, no baby blue) to the Add Table blue #2D53D3.
    expect(src).toContain('#2D53D3');
    expect(src).not.toContain('#F0F2F5');
    expect(src).not.toContain("background: 'white'");
  });
});
