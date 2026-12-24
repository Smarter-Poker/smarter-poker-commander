import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  staff: null,
  tables: {},
  calls: [],
  rpc: {},
}));

function makeBuilder(table) {
  const ctx = { table, op: 'select', filters: [], payload: null, opts: null };
  const rec = (name) => (...args) => { ctx.filters.push([name, ...args]); return b; };
  const b = {
    select: vi.fn((cols, opts) => { ctx.cols = cols; ctx.selectOpts = opts; return b; }),
    eq: vi.fn(rec('eq')), gt: vi.fn(rec('gt')), gte: vi.fn(rec('gte')), lte: vi.fn(rec('lte')), in: vi.fn(rec('in')),
    not: vi.fn(rec('not')), order: vi.fn(rec('order')), limit: vi.fn(rec('limit')), is: vi.fn(rec('is')),
    upsert: vi.fn((payload, opts) => { ctx.op = 'upsert'; ctx.payload = payload; ctx.opts = opts; return b; }),
    maybeSingle: vi.fn(async () => resolve()),
    then: (ok, bad) => Promise.resolve().then(resolve).then(ok, bad),
  };
  function resolve() {
    state.calls.push(ctx);
    const h = state.tables[table];
    if (typeof h === 'function') return h(ctx);
    return h || { data: [], error: null, count: 0 };
  }
  return b;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => makeBuilder(table),
    rpc: vi.fn(async (name) => state.rpc[name] || { data: null, error: null }),
  }),
}));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: vi.fn(async () => state.staff),
  guardManager: vi.fn(async (_req, res) => {
    if (!state.staff || !['owner', 'manager', 'admin'].includes(state.staff.role)) {
      res.status(403).json({ success: false, error: 'Manager Required' });
      return null;
    }
    return state.staff;
  }),
}));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'service-key' }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
  fetchVenueTimeZone: async () => 'America/Chicago',
}));

import {
  buildMemberEvent, cleanEventPayload, emitMemberEvents, parseEventQuery, readMemberEvents, memberEventsTopic,
  detectExpiredMemberships,
} from '../../src/lib/commander/memberEvents';
import eventsHandler from '../../pages/api/memberships/events';
import reportHandler from '../../pages/api/reports/memberships-rewards';

function res() {
  return {
    code: 0, body: null, headers: {}, sent: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.sent = b; return this; },
    get headersSent() { return this.code !== 0; },
  };
}

const MEMBER = '13000000-0000-4000-8000-000000000001';

beforeEach(() => {
  state.staff = null;
  state.tables = {};
  state.calls = [];
  state.rpc = {};
});

describe('member events: building and cleaning', () => {
  it('refuses unknown types and bad venues, keeps payloads flat and short', () => {
    expect(buildMemberEvent({ venueId: 3, type: 'member.deleted' })).toBeNull();
    expect(buildMemberEvent({ venueId: 'x', type: 'reward.redeemed' })).toBeNull();
    const row = buildMemberEvent({ venueId: '3', type: 'reward.redeemed', memberId: 'not-a-uuid', subjectId: 7, dedupeKey: 'k', payload: { a: 1, b: { nested: true }, c: 'x'.repeat(500), d: NaN, e: null } });
    expect(row).toEqual({ venue_id: 3, event_type: 'reward.redeemed', member_id: null, subject_id: '7', dedupe_key: 'k', payload: { a: 1, c: 'x'.repeat(120), e: null } });
    expect(Object.keys(cleanEventPayload(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]))))).toHaveLength(20);
  });

  it('writes with ON CONFLICT DO NOTHING on the dedupe key and never throws', async () => {
    const seen = [];
    const db = { from: (t) => { const b = makeBuilder(t); return b; } };
    state.tables.commander_member_events = (ctx) => { seen.push(ctx); return { data: [{ id: 9, event_type: 'reward.redeemed' }], error: null }; };
    const out = await emitMemberEvents(db, [{ venueId: 3, type: 'reward.redeemed', memberId: MEMBER, dedupeKey: 'reward.redeemed:r1' }]);
    expect(out).toEqual([{ id: 9, event_type: 'reward.redeemed' }]);
    expect(seen[0].opts).toEqual({ onConflict: 'venue_id,dedupe_key', ignoreDuplicates: true });
    state.tables.commander_member_events = { data: null, error: { code: '42P01' } };
    await expect(emitMemberEvents(db, [{ venueId: 3, type: 'reward.redeemed' }])).resolves.toEqual([]);
    const throwing = { from: () => { throw new Error('down'); } };
    await expect(emitMemberEvents(throwing, [{ venueId: 3, type: 'reward.redeemed' }])).resolves.toEqual([]);
  });

  it('expiry detection writes one deduplicated event per lapsed membership', async () => {
    const db = { from: (t) => makeBuilder(t) };
    state.tables.commander_members = { data: [{ id: MEMBER, membership_tier: 'monthly', membership_expires: '2026-12-10T00:00:00Z' }], error: null };
    let written;
    state.tables.commander_member_events = (ctx) => { written = ctx.payload; return { data: [{ id: 1, event_type: 'membership.expired' }], error: null }; };
    await expect(detectExpiredMemberships(db, 3, { sinceIso: '2026-12-01T00:00:00Z' })).resolves.toBe(1);
    expect(written[0]).toMatchObject({ event_type: 'membership.expired', member_id: MEMBER, dedupe_key: `membership.expired:${MEMBER}:2026-12-10T00:00:00Z` });
  });
});

describe('member events: read API', () => {
  it('parses the cursor and refuses bad input', () => {
    expect(parseEventQuery({ after: '12', types: 'reward.redeemed,membership.held', limit: '50' }))
      .toEqual({ after: 12, types: ['reward.redeemed', 'membership.held'], limit: 50, memberId: null });
    expect(parseEventQuery({ after: '-1' }).error).toBeTruthy();
    expect(parseEventQuery({ types: 'member.deleted' }).error).toBeTruthy();
    expect(parseEventQuery({ limit: '1001' }).error).toBeTruthy();
  });

  it('pages after the cursor with a has_more flag and the topic', async () => {
    state.tables.commander_member_events = { data: [{ id: 5, event_type: 'reward.redeemed' }, { id: 6, event_type: 'membership.held' }], error: null };
    const page = await readMemberEvents({ from: (t) => makeBuilder(t) }, 3, { after: 4, types: [], limit: 1 });
    expect(page).toMatchObject({ next_after: 5, has_more: true, topic: memberEventsTopic(3) });
    expect(page.events).toHaveLength(1);
  });

  it('refuses staff without member rewards access and other venues', async () => {
    state.staff = { id: 's', venue_id: 3, role: 'dealer' };
    let r = res();
    await eventsHandler({ method: 'GET', query: { venue_id: '3' }, headers: {} }, r);
    expect(r.code).toBe(403);
    expect(r.headers['cache-control']).toBe('private, no-store');

    state.staff = { id: 's', venue_id: 3, role: 'cashier' };
    r = res();
    await eventsHandler({ method: 'GET', query: { venue_id: '4' }, headers: {} }, r);
    expect(r.code).toBe(403);

    state.tables.commander_member_events = { data: [{ id: 1, venue_id: 3, event_type: 'reward.redeemed' }], error: null };
    r = res();
    await eventsHandler({ method: 'GET', query: { venue_id: '3', after: '0' }, headers: {} }, r);
    expect(r.code).toBe(200);
    expect(r.body.data.events[0].seq).toBe(1);
    const venueFilter = state.calls.at(-1).filters.find((f) => f[0] === 'eq' && f[1] === 'venue_id');
    expect(venueFilter[2]).toBe(3);
  });
});

describe('memberships & rewards report route', () => {
  const econ = { plans: [{ plan_id: 'p', name: 'Monthly', active_members: 2, monthly_recurring: 60, sales: 1, renewals: 1 }], lapses: 1, comp_balance_outstanding: 5 };

  it('is manager only', async () => {
    state.staff = { id: 's', venue_id: 3, role: 'floor' };
    const r = res();
    await reportHandler({ method: 'GET', query: {}, headers: {} }, r);
    expect(r.code).toBe(403);
    expect(r.headers['cache-control']).toBe('private, no-store');
  });

  it('refuses another venue and a bad custom range', async () => {
    state.staff = { id: 's', venue_id: 3, role: 'manager' };
    let r = res();
    await reportHandler({ method: 'GET', query: { venue_id: '4' }, headers: {} }, r);
    expect(r.code).toBe(403);
    r = res();
    await reportHandler({ method: 'GET', query: { range: 'custom', start: '2026-12-10', end: '2026-12-01' }, headers: {} }, r);
    expect(r.code).toBe(400);
  });

  it('returns the economics and exports the liability CSV', async () => {
    state.staff = { id: 's', venue_id: 3, role: 'owner' };
    state.rpc.commander_membership_economics = { data: econ, error: null };
    state.rpc.commander_reward_points_outstanding = { data: { enabled: true, outstanding: 260, by_tier: [] }, error: null };
    state.tables.commander_member_comp_log = { data: [{ id: 'c1', member_id: MEMBER, type: 'award', amount: 10, created_at: new Date().toISOString() }], error: null };
    let r = res();
    await reportHandler({ method: 'GET', query: { range: 'month' }, headers: {} }, r);
    expect(r.code).toBe(200);
    expect(r.body.data.summary).toMatchObject({ active_members: 2, monthly_recurring: 60, renewals: 1, lapses: 1 });
    expect(r.body.data.points.outstanding).toBe(260);
    expect(Array.isArray(r.body.data.anomalies)).toBe(true);
    expect(r.body.data.liability_rows[0].comps_issued).toBe(10);

    r = res();
    await reportHandler({ method: 'GET', query: { range: 'month', format: 'csv' }, headers: {} }, r);
    expect(r.code).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.sent).toContain('Points Outstanding (Spendable Now),260');
  });

  it('a failed economics read is a 500 without the database message', async () => {
    state.staff = { id: 's', venue_id: 3, role: 'manager' };
    state.rpc.commander_membership_economics = { data: null, error: { code: 'XX000', message: 'secret detail' } };
    const r = res();
    await reportHandler({ method: 'GET', query: {}, headers: {} }, r);
    expect(r.code).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('secret detail');
  });
});

describe('member events: where they are written', () => {
  it('a fresh earned tier milestone is announced once; an older one is not', async () => {
    const { syncMemberTierMilestone } = await import('../../src/lib/commander/rewardTierEvents');
    const emitted = [];
    state.tables.commander_member_events = (ctx) => { emitted.push(...ctx.payload); return { data: [], error: null }; };
    const fresh = { id: 'ev-1', previous_tier: 'Standard', new_tier: 'Gold', new_tier_label: 'Gold', points_at_event: 120, cadence_bucket: '2026', created_at: new Date().toISOString() };
    state.tables.commander_reward_tier_events = { data: [fresh], error: null };
    const db = { from: (t) => makeBuilder(t) };
    const earned = { configured: true, enabled: true, tier: 'Gold', tier_label: 'Gold', points: 120, cadence_bucket: '2026' };
    await syncMemberTierMilestone(db, { venueId: 3, memberId: MEMBER, earned });
    expect(emitted).toEqual([expect.objectContaining({ event_type: 'member.tier_upgraded', dedupe_key: 'member.tier_upgraded:earned:ev-1', payload: expect.objectContaining({ source: 'earned', new_tier: 'Gold' }) })]);
    emitted.length = 0;
    state.tables.commander_reward_tier_events = { data: [{ ...fresh, id: 'ev-2', created_at: new Date(Date.now() - 3600 * 1000).toISOString() }], error: null };
    await syncMemberTierMilestone(db, { venueId: 3, memberId: MEMBER, earned });
    expect(emitted).toEqual([]);
  });

  it('sales, holds and store redemptions write their events with a per-action dedupe key', async () => {
    const { readFileSync } = await import('node:fs');
    const sale = readFileSync('src/lib/commander/membershipSale.js', 'utf8');
    expect(sale).toMatch(/data\.sale_kind === 'renewal' \? 'membership\.renewed' : data\.sale_kind === 'upgrade' \? 'member\.tier_upgraded'/);
    expect(sale).toMatch(/dedupeKey: `\$\{type\}:\$\{saved\.id\}`/);
    const lifecycle = readFileSync('pages/api/memberships/lifecycle.js', 'utf8');
    expect(lifecycle).toMatch(/type: 'membership\.held'[\s\S]{0,120}dedupeKey: `membership\.held:\$\{data\.hold\.id\}`/);
    const loyalty = readFileSync('pages/api/memberships/loyalty.js', 'utf8');
    expect(loyalty).toMatch(/type: 'reward\.redeemed'[\s\S]{0,120}dedupeKey: `reward\.redeemed:\$\{red\.id\}`/);
  });

  it('the database proof runs in CI', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('bash scripts/ci/test-rewards-economics.sh');
  });
});
