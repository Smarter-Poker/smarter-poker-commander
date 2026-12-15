/**
 * Phase 4 floor host tools (2026-12-14): host alerts, earned-tier badges and
 * sister-club reciprocity.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const state = vi.hoisted(() => ({ staff: null, tables: {}, rpc: null, writes: [], deskPatches: [] }));

function builder(table) {
  const ctx = { table, op: 'select', filters: [], payload: null };
  const b = {};
  for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit', 'gte', 'contains']) {
    b[m] = vi.fn((...args) => { if (m !== 'select' || ctx.op === 'select') ctx.filters.push([m, ...args]); return b; });
  }
  b.update = vi.fn((payload) => { ctx.op = 'update'; ctx.payload = payload; state.writes.push({ table, op: 'update', payload }); return b; });
  b.upsert = vi.fn((payload, opts) => { ctx.op = 'upsert'; ctx.payload = payload; ctx.opts = opts; state.writes.push({ table, op: 'upsert', payload }); return b; });
  b.insert = vi.fn((payload) => { ctx.op = 'insert'; ctx.payload = payload; state.writes.push({ table, op: 'insert', payload }); return b; });
  const answer = () => {
    const h = state.tables[table];
    return typeof h === 'function' ? h(ctx) : (h || { data: null, error: null });
  };
  b.maybeSingle = vi.fn(async () => answer());
  b.then = (resolve, reject) => Promise.resolve(answer()).then(resolve, reject);
  return b;
}

function makeDb() {
  return {
    from: vi.fn((t) => builder(t)),
    rpc: vi.fn(async (name, params) => (state.rpc ? state.rpc(name, params) : { data: null, error: null })),
  };
}

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => makeDb() }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: vi.fn(async () => state.staff) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/deskCustomizationWrite', () => ({
  DESK_VERSION_COLUMNS: 'desk_customization, updated_at',
  DESK_CONFLICT_BODY: { success: false, code: 'DESK_CHANGED', error: 'Changed' },
  setDeskKey: vi.fn(async (_db, args) => { state.deskPatches.push(args); return { ok: true }; }),
  patchDeskKeyIfUnchanged: vi.fn(async (_db, args) => { state.deskPatches.push(args); return { ok: true }; }),
}));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: vi.fn(async () => ({ timeZone: 'America/Chicago', rolloverHour: 4 })),
}));

import {
  readSisterIds, sisterLinkStatuses, raiseEarnedToRank, mutualSisterVenues, applySisterTierFloor, __resetSisterCache,
} from '../../src/lib/commander/sisterClubs';
import { hostAlertThresholdRank, perkLines, raiseHostAlert, buildHostAlertPayload } from '../../src/lib/commander/hostAlerts';
import { resolveEarnedTierBadges, __resetBadgeMemo } from '../../src/lib/commander/earnedTierBadges';
import { resolveEffectiveMemberPerks } from '../../src/lib/commander/rewardTierEvents';
import { badgeTextColor } from '../../src/components/commander/shared/EarnedTierBadge';
import hostAlertsHandler from '../../pages/api/members/host-alerts';
import earnedTiersHandler from '../../pages/api/members/earned-tiers';
import floorHostHandler from '../../pages/api/memberships/floor-host';

const root = path.resolve(__dirname, '../..');
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const USER = 'cccccccc-0000-4000-8000-000000000001';
const TWIN = 'bbbbbbbb-0000-4000-8000-000000000001';

const RULES = {
  venue_id: 1, enabled: true, tier_count: 4, points_per_hour: 10,
  gold_points: 100, platinum_points: 250, vip_points: 500,
  gold_label: 'Gold', platinum_label: 'Black', vip_label: 'Diamond',
  gold_color: '#1054AE', platinum_color: '#BDD0E2', vip_color: '#0C55C0',
  platinum_seat_discount_pct: 15, platinum_priority_waitlist: true, platinum_comp_multiplier: 1.5,
  vip_seat_discount_pct: 25, vip_priority_waitlist: true, vip_comp_multiplier: 2,
};

function res() {
  const r = { statusCode: 200, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

function linkedRooms({ mine = [2], theirs = [1] } = {}) {
  return ({ filters }) => {
    const ids = filters.find((f) => f[0] === 'in' && f[1] === 'venue_id');
    if (ids) return { data: [{ venue_id: 2, desk_customization: { reward_reciprocity: { sister_venue_ids: theirs } } }], error: null };
    return { data: { venue_id: 1, desk_customization: { reward_reciprocity: { sister_venue_ids: mine } } }, error: null };
  };
}

beforeEach(() => {
  state.staff = { id: '11111111-1111-4111-8111-111111111111', venue_id: 1, role: 'manager' };
  state.tables = {};
  state.rpc = null;
  state.writes = [];
  state.deskPatches = [];
  __resetSisterCache();
  __resetBadgeMemo();
});

describe('sister-club links are mutual', () => {
  it('reads, cleans and caps the opted-in list', () => {
    expect(readSisterIds({ reward_reciprocity: { sister_venue_ids: [2, '3', 2, -1, 'x'] } })).toEqual([2, 3]);
    expect(readSisterIds({})).toEqual([]);
    expect(sisterLinkStatuses(1, [2, 3], [2, 4, 1])).toEqual([
      { venue_id: 2, status: 'linked' }, { venue_id: 3, status: 'waiting' }, { venue_id: 4, status: 'invited' },
    ]);
  });

  it('a one-sided opt-in links nothing', async () => {
    state.tables.commander_venue_settings = linkedRooms({ theirs: [] });
    expect(await mutualSisterVenues(makeDb(), 1)).toEqual([]);
    __resetSisterCache();
    state.tables.commander_venue_settings = linkedRooms();
    expect(await mutualSisterVenues(makeDb(), 1)).toEqual([2]);
  });
});

describe('a sister tier is a minimum, never a cut', () => {
  const earned = { configured: true, enabled: true, tier: 'Gold', tier_label: 'Gold', points: 120, tier_count: 4, comp_multiplier: 1, seat_fee_discount_pct: 0, priority_waitlist: false };

  it('raises to this room\'s own label and perks, capped at its tier count', () => {
    const up = raiseEarnedToRank(earned, RULES, 3, { venue_id: 2 });
    expect(up).toMatchObject({ tier: 'Platinum', tier_label: 'Black', seat_fee_discount_pct: 15, priority_waitlist: true, comp_multiplier: 1.5, next_tier: 'VIP', points_to_next: 380 });
    expect(up.sister_floor.venue_id).toBe(2);
    expect(raiseEarnedToRank(earned, { ...RULES, tier_count: 3 }, 5).tier).toBe('Platinum');
    expect(raiseEarnedToRank({ ...earned, tier: 'VIP' }, RULES, 2).tier).toBe('VIP');
  });

  it('applies the twin account\'s tier at a mutual sister room and feeds the perks', async () => {
    state.tables.commander_venue_settings = linkedRooms();
    state.tables.commander_venue_reward_rules = { data: RULES, error: null };
    state.tables.poker_venues = { data: { id: 2, name: 'Sister Room' }, error: null };
    state.tables.commander_members = ({ filters }) => (filters.some((f) => f[0] === 'in' && f[1] === 'user_id')
      ? { data: [{ id: TWIN, venue_id: 2, user_id: USER }], error: null }
      : { data: [{ id: A, user_id: USER }], error: null });
    state.rpc = (name, p) => {
      if (name === 'commander_member_earned_tiers') return { data: { [TWIN]: { tier: 'VIP', enabled: true, configured: true } }, error: null };
      if (name === 'commander_member_play_rewards') return { data: { ...earned }, error: null };
      return { data: null, error: null };
    };
    const raised = await applySisterTierFloor(makeDb(), 1, A, earned, { userId: USER });
    expect(raised).toMatchObject({ tier: 'VIP', tier_label: 'Diamond', seat_fee_discount_pct: 25 });
    expect(raised.sister_floor).toMatchObject({ venue_id: 2, venue_name: 'Sister Room' });

    const perks = await resolveEffectiveMemberPerks(makeDb(), { venueId: 1, memberId: A, member: { user_id: USER, membership_tier: null, membership_status: null, membership_expires: null } });
    expect(perks.seat_fee_discount_pct).toBe(25);
    expect(perks.priority_waitlist).toBe(true);
  });

  it('nothing changes when this room\'s program is off or the sister program is off', async () => {
    state.tables.commander_venue_settings = linkedRooms();
    expect(await applySisterTierFloor(makeDb(), 1, A, { ...earned, enabled: false })).toEqual({ ...earned, enabled: false });
    state.tables.commander_members = ({ filters }) => (filters.some((f) => f[0] === 'in' && f[1] === 'user_id')
      ? { data: [{ id: TWIN, venue_id: 2, user_id: USER }], error: null } : { data: [], error: null });
    state.rpc = () => ({ data: { [TWIN]: { tier: 'VIP', enabled: false, configured: true } }, error: null });
    expect((await applySisterTierFloor(makeDb(), 1, A, earned, { userId: USER })).tier).toBe('Gold');
  });
});

describe('host alerts', () => {
  it('defaults to the top tier, honours the setting and Off', () => {
    expect(hostAlertThresholdRank({}, 4)).toBe(4);
    expect(hostAlertThresholdRank({}, 5)).toBe(5);
    expect(hostAlertThresholdRank({ tc_config: { vip_host_alert_tier: 'Gold' } }, 4)).toBe(2);
    expect(hostAlertThresholdRank({ tc_config: { vip_host_alert_tier: 'Tier5' } }, 3)).toBe(3);
    expect(hostAlertThresholdRank({ tc_config: { vip_host_alert_tier: 'off' } }, 4)).toBe(0);
    expect(perkLines({ seat_fee_discount_pct: 25, priority_waitlist: true, comp_multiplier: 2 })).toEqual(['25% Seat Discount', 'Priority Waitlist', '2x Comps']);
    expect(buildHostAlertPayload({ id: 'x', kind: 'arrival', member_name: 'Vee Ipp', tier_label: 'Diamond', perks: ['Priority Waitlist'] }).title).toBe('Diamond Arrival: Vee Ipp');
  });

  const vip = { configured: true, enabled: true, tier: 'VIP', tier_label: 'Diamond', tier_color: '#0C55C0', tier_count: 4, seat_fee_discount_pct: 25, priority_waitlist: true };
  const member = { id: A, venue_id: 1, first_name: 'Vee', last_name: 'Ipp' };

  it('raises once per business day, with the perks, and pushes only to on-shift floor staff', async () => {
    const sub = (id, endpoint) => ({ scope: 'floor_staff', staff_id: id, endpoint, keys: {} });
    const floorId = '22222222-2222-4222-8222-222222222222';
    const offId = '33333333-3333-4333-8333-333333333333';
    state.tables.commander_venue_settings = { data: { venue_id: 1, room_open: true, desk_customization: { tc_config: { push_subscriptions: [sub(floorId, 'https://fcm.googleapis.com/a'), sub(offId, 'https://fcm.googleapis.com/b')] } } }, error: null };
    state.tables.commander_staff = { data: [{ id: floorId, role: 'floor', is_active: true }, { id: offId, role: 'brush', is_active: true }], error: null };
    state.tables.commander_subscriptions = { data: [], error: null };
    state.tables.commander_time_clock = { data: [{ staff_id: floorId }], error: null };
    let insertedOnce = false;
    state.tables.commander_host_alerts = (ctx) => {
      if (ctx.op !== 'upsert') return { data: null, error: null };
      if (insertedOnce) return { data: [], error: null };
      insertedOnce = true;
      return { data: [{ id: 'h1', venue_id: 1, kind: 'arrival', member_name: 'Vee Ipp', tier_label: 'Diamond', perks: ctx.payload.perks }], error: null };
    };
    const send = vi.fn(async () => ({ ok: true }));
    const env = { VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k' };
    const now = Date.parse('2026-12-15T08:00:00Z'); // 02:00 Chicago, before the 04:00 rollover
    const first = await raiseHostAlert(makeDb(), { venueId: 1, member, earned: vip, kind: 'arrival', now, env, send });
    expect(first.id).toBe('h1');
    const row = state.writes.find((w) => w.table === 'commander_host_alerts').payload;
    expect(row).toMatchObject({ business_date: '2026-12-14', kind: 'arrival', tier: 'VIP', member_name: 'Vee Ipp', perks: ['25% Seat Discount', 'Priority Waitlist'] });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].endpoint).toBe('https://fcm.googleapis.com/a');

    const second = await raiseHostAlert(makeDb(), { venueId: 1, member, earned: vip, kind: 'arrival', now, env, send });
    expect(second).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stays quiet below the threshold, when switched off, or with rewards off', async () => {
    state.tables.commander_venue_settings = { data: { venue_id: 1, desk_customization: {} }, error: null };
    expect(await raiseHostAlert(makeDb(), { venueId: 1, member, earned: { ...vip, tier: 'Platinum' } })).toBeNull();
    expect(await raiseHostAlert(makeDb(), { venueId: 1, member, earned: { ...vip, enabled: false } })).toBeNull();
    state.tables.commander_venue_settings = { data: { venue_id: 1, desk_customization: { tc_config: { vip_host_alert_tier: 'off' } } }, error: null };
    expect(await raiseHostAlert(makeDb(), { venueId: 1, member, earned: vip })).toBeNull();
    expect(state.writes.filter((w) => w.table === 'commander_host_alerts')).toEqual([]);
  });

  it('is raised by the front desk check-in and by tier milestones', () => {
    const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
    expect(read('pages/api/members/checkin.js')).toMatch(/raiseHostAlert\([\s\S]*kind: 'arrival'/);
    for (const rel of ['pages/api/members/checkin.js', 'pages/api/time-billing/sessions/[id]/stop.js', 'pages/api/memberships/rewards.js', 'pages/api/memberships/reward-adjustments.js', 'pages/api/checkin/self.js']) {
      expect(read(rel), rel).toMatch(/syncTierAndAlert\(/);
    }
    expect(read('src/components/commander/shared/CommanderLayout.jsx')).toMatch(/<HostAlertsBar \/>/);
    expect(read('pages/commander/waitlist/desk.js')).toMatch(/<HostAlertsBar venueId=\{venueId\} \/>/);
    expect(read('.github/workflows/ci.yml')).toMatch(/test-floor-host-alerts\.sh/);
  });
});

describe('earned-tier badges', () => {
  it('render nothing with rewards off and batch one lookup otherwise', async () => {
    state.tables.commander_venue_reward_rules = { data: { ...RULES, enabled: false }, error: null };
    const db = makeDb();
    expect(await resolveEarnedTierBadges(db, 1, { memberIds: [A] })).toEqual({ enabled: false, by_member: {}, by_user: {} });
    expect(db.rpc).not.toHaveBeenCalled();

    __resetSisterCache();
    state.tables.commander_venue_reward_rules = { data: RULES, error: null };
    state.tables.commander_venue_settings = { data: { venue_id: 1, desk_customization: {} }, error: null };
    state.tables.commander_members = { data: [{ id: A, user_id: USER }], error: null };
    state.rpc = (name) => (name === 'commander_member_earned_tiers'
      ? { data: { [A]: { tier: 'Platinum', enabled: true, configured: true } }, error: null } : { data: null, error: null });
    const db2 = makeDb();
    const out = await resolveEarnedTierBadges(db2, 1, { memberIds: [A, 'not-a-uuid'], userIds: [USER] });
    expect(out.by_member[A]).toMatchObject({ tier: 'Platinum', label: 'Black' });
    expect(out.by_user[USER].label).toBe('Black');
    expect(db2.rpc).toHaveBeenCalledTimes(1);
    expect(badgeTextColor('#F2F7FF')).toBe('#040D18');
    expect(badgeTextColor('#0C55C0')).toBe('#F2F7FF');
  });

  it('the tablet feed carries badges to staff and paired devices only', () => {
    const src = fs.readFileSync(path.join(root, 'pages/api/dealer/tablet-data.js'), 'utf8');
    expect(src).toMatch(/if \(trusted && resolvedVenueId && seatedPlayers\.length > 0\)/);
    expect(src).toMatch(/earned_tier: _tier, \.\.\.publicView/);
  });
});

describe('route refusals', () => {
  it('host alerts: cashier and dealer are refused, other rooms are refused, no-store is set', async () => {
    for (const role of ['cashier', 'dealer', 'security']) {
      state.staff = { id: 'x', venue_id: 1, role };
      const r = res();
      await hostAlertsHandler({ method: 'GET', query: { venue_id: '1' }, headers: {} }, r);
      expect(r.statusCode, role).toBe(403);
      expect(r.headers['Cache-Control']).toBe('private, no-store');
    }
    state.staff = { id: 'x', venue_id: 1, role: 'floor' };
    const r = res();
    await hostAlertsHandler({ method: 'GET', query: { venue_id: '2' }, headers: {} }, r);
    expect(r.statusCode).toBe(403);
    const ack = res();
    await hostAlertsHandler({ method: 'POST', body: { venue_id: 1, id: 'nope' }, headers: {} }, ack);
    expect(ack.statusCode).toBe(400);
  });

  it('earned tiers: another room is refused', async () => {
    state.staff = { id: 'x', venue_id: 1, role: 'brush' };
    const r = res();
    await earnedTiersHandler({ method: 'GET', query: { venue_id: '9', member_ids: A }, headers: {} }, r);
    expect(r.statusCode).toBe(403);
  });

  it('floor host settings: managers set the alert tier, only owners touch sister clubs', async () => {
    state.staff = { id: '11111111-1111-4111-8111-111111111111', venue_id: 1, role: 'floor' };
    let r = res();
    await floorHostHandler({ method: 'POST', body: { venue_id: 1, action: 'host_alert_tier', tier: 'Gold' }, headers: {} }, r);
    expect(r.statusCode).toBe(403);

    state.staff.role = 'manager';
    r = res();
    await floorHostHandler({ method: 'POST', body: { venue_id: 1, action: 'host_alert_tier', tier: 'Gold' }, headers: {} }, r);
    expect(r.statusCode).toBe(200);
    expect(state.deskPatches[0]).toMatchObject({ path: ['tc_config', 'vip_host_alert_tier'], value: 'Gold' });
    r = res();
    await floorHostHandler({ method: 'POST', body: { venue_id: 1, action: 'host_alert_tier', tier: 'Emperor' }, headers: {} }, r);
    expect(r.statusCode).toBe(400);
    r = res();
    await floorHostHandler({ method: 'POST', body: { venue_id: 1, action: 'sister_add', sister_venue_id: 2 }, headers: {} }, r);
    expect(r.statusCode).toBe(403);

    state.staff.role = 'owner';
    state.tables.commander_venue_settings = { data: { desk_customization: {}, updated_at: 't' }, error: null };
    state.tables.poker_venues = { data: { id: 2 }, error: null };
    r = res();
    await floorHostHandler({ method: 'POST', body: { venue_id: 1, action: 'sister_add', sister_venue_id: 1 }, headers: {} }, r);
    expect(r.statusCode).toBe(400);
    r = res();
    await floorHostHandler({ method: 'POST', body: { venue_id: 1, action: 'sister_add', sister_venue_id: 2 }, headers: {} }, r);
    expect(r.statusCode).toBe(200);
    expect(state.deskPatches.at(-1)).toMatchObject({ path: ['reward_reciprocity'], value: { sister_venue_ids: [2] } });
  });
});
