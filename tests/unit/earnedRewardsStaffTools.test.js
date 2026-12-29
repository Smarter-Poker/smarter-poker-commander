import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promiseLike } from './helpers/memoryDb';

const mock = vi.hoisted(() => ({
  staff: vi.fn(), rpc: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(),
  limit: vi.fn(), maybeSingle: vi.fn(), gt: vi.fn(), log: vi.fn(),
}));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mock }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: mock.staff }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'unused-test-key' }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: mock.log }));

import memberTiers from '../../pages/api/memberships/member-tiers';
import ruleHistory from '../../pages/api/memberships/reward-rule-history';
import { earnedTierCells, earnedTierFilterOptions, indexMemberTiers, parseBulkBonus } from '../../src/lib/commander/earnedTierTools';
import { simulatePersona } from '../../src/lib/commander/playerPersona';
import { describeRuleChanges, ruleChangeAuthor } from '../../src/lib/commander/rewardRuleHistory';
import { MIGRATION_VENDOR_PRESETS, applyVendorPresetMapping, detectVendorPreset } from '../../src/lib/commander/sandboxMode';
import { normalizeImportStatus } from '../../pages/api/members/import';

const ROOT = join(__dirname, '..', '..');
const staffId = '20000000-0000-4000-8000-000000000001';
const m1 = '10000000-0000-4000-8000-000000000001';
const op = '30000000-0000-4000-8000-000000000001';
const version = '40000000-0000-4000-8000-000000000001';
const rev = '50000000-0000-4000-8000-000000000001';

async function call(handler, method, { query = {}, body } = {}) {
  const req = { method, query: { venue_id: '41', ...query }, body, headers: {} };
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  await handler(req, res);
  return res;
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.staff.mockResolvedValue({ id: staffId, role: 'manager', venue_id: 41, display_name: 'Dana' });
  for (const f of ['from', 'select', 'eq', 'order', 'gt']) mock[f].mockReturnValue(mock);
  mock.limit.mockImplementation(() => promiseLike({ data: [], error: null }));
  mock.maybeSingle.mockImplementation(() => promiseLike({ data: null, error: null }));
});

describe('earned tier filter and CSV helpers', () => {
  const rules = { tier_count: 3, standard_label: 'Rail', gold_label: 'Regular', platinum_label: 'Shark' };
  it('offers each configured tier by its own label plus Almost Next Tier', () => {
    expect(earnedTierFilterOptions(rules)).toEqual([
      { id: 'Standard', label: 'Rail' }, { id: 'Gold', label: 'Regular' }, { id: 'Platinum', label: 'Shark' },
      { id: 'almost_next', label: 'Almost Next Tier' },
    ]);
    expect(earnedTierFilterOptions(null)).toEqual([]);
  });
  it('fills earned tier and points, Standard at 0 for members without play', () => {
    const idx = indexMemberTiers([{ member_id: m1, tier_label: 'Regular', points: 140 }]);
    expect(earnedTierCells(idx, rules, m1)).toEqual(['Regular', 140]);
    expect(earnedTierCells(idx, rules, '10000000-0000-4000-8000-000000000009')).toEqual(['Rail', 0]);
  });
  it('validates the bulk bonus request', () => {
    const good = { member_ids: [m1, m1], points: 25, reason: ' Holiday ', operation_id: op };
    expect(parseBulkBonus(good).value).toMatchObject({ memberIds: [m1], points: 25, reason: 'Holiday', operationId: op });
    expect(parseBulkBonus({ ...good, points: 0 }).error).toMatch(/1 To 100,000/);
    expect(parseBulkBonus({ ...good, points: 2.5 }).error).toBeTruthy();
    expect(parseBulkBonus({ ...good, reason: '' }).error).toMatch(/Reason/);
    expect(parseBulkBonus({ ...good, operation_id: 'x' }).error).toBeTruthy();
    const many = Array.from({ length: 501 }, (_, i) => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(parseBulkBonus({ ...good, member_ids: many }).error).toMatch(/500 Members Or Fewer/);
  });
});

describe('member-tiers API', () => {
  it('reads every tier in one venue-wide RPC, paged by member id', async () => {
    mock.rpc.mockReturnValue(mock);
    mock.limit.mockImplementationOnce(() => promiseLike({ data: [{ member_id: m1, tier: 'Gold', points: 120 }], error: null }));
    const res = await call(memberTiers, 'GET');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mock.rpc).toHaveBeenCalledWith('commander_venue_member_earned_tiers', { p_venue: 41 });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
  });
  it('refuses a bulk bonus from a non-manager and from another club', async () => {
    mock.staff.mockResolvedValue({ id: staffId, role: 'cashier', venue_id: 41 });
    const body = { action: 'bulk_bonus', venue_id: 41, member_ids: [m1], points: 10, reason: 'x', operation_id: op };
    const denied = await call(memberTiers, 'POST', { body });
    expect(denied.status).toHaveBeenCalledWith(403);
    mock.staff.mockResolvedValue({ id: staffId, role: 'manager', venue_id: 41 });
    const cross = await call(memberTiers, 'POST', { body: { ...body, venue_id: 42 } });
    expect(cross.status).toHaveBeenCalledWith(403);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it('grants through the replay-safe RPC and audits the action once', async () => {
    mock.rpc.mockImplementation(() => promiseLike({ data: { granted: 1, skipped: 0, points: 10, replayed: false }, error: null }));
    const body = { action: 'bulk_bonus', venue_id: 41, member_ids: [m1], points: 10, reason: 'Thanks', operation_id: op };
    const res = await call(memberTiers, 'POST', { body });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mock.rpc).toHaveBeenCalledWith('commander_reward_bulk_bonus', {
      p_venue: 41, p_members: [m1], p_points: 10, p_reason: 'Thanks', p_actor: staffId, p_actor_name: 'Dana', p_operation: op,
    });
    expect(mock.log).toHaveBeenCalledTimes(1);
    mock.rpc.mockImplementation(() => promiseLike({ data: { granted: 1, skipped: 0, points: 10, replayed: true }, error: null }));
    await call(memberTiers, 'POST', { body });
    expect(mock.log).toHaveBeenCalledTimes(1);
  });
});

describe('reward rule history API', () => {
  it('lists versions for the venue and refuses a restore from a non-manager', async () => {
    mock.limit.mockImplementationOnce(() => promiseLike({ data: [{ id: version }], error: null }));
    const list = await call(ruleHistory, 'GET');
    expect(list.json).toHaveBeenCalledWith({ success: true, data: { versions: [{ id: version }], can_restore: true } });
    expect(mock.eq).toHaveBeenCalledWith('venue_id', 41);
    mock.staff.mockResolvedValue({ id: staffId, role: 'floor', venue_id: 41 });
    const denied = await call(ruleHistory, 'POST', { body: { action: 'restore', venue_id: 41, version_id: version, expected_revision: rev } });
    expect(denied.status).toHaveBeenCalledWith(403);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it('restores under the revision check and reports a stale revision as 409', async () => {
    mock.rpc.mockImplementation(() => promiseLike({ data: null, error: { code: '22023', message: 'Rewards Rules Changed Since You Opened Them. Refresh And Try Again.' } }));
    const stale = await call(ruleHistory, 'POST', { body: { action: 'restore', venue_id: 41, version_id: version, expected_revision: rev } });
    expect(stale.status).toHaveBeenCalledWith(409);
    expect(mock.rpc).toHaveBeenCalledWith('commander_reward_rules_restore', {
      p_venue: 41, p_version: version, p_expected_revision: rev, p_actor: staffId, p_actor_name: 'Dana',
    });
    mock.rpc.mockImplementation(() => promiseLike({ data: { rules: { venue_id: 41, revision: rev } }, error: null }));
    const ok = await call(ruleHistory, 'POST', { body: { action: 'restore', venue_id: 41, version_id: version, expected_revision: rev } });
    expect(ok.status).toHaveBeenCalledWith(200);
    expect(mock.log).toHaveBeenCalledTimes(1);
  });
  it('every save path attributes its update', () => {
    expect(ruleChangeAuthor({ id: staffId, display_name: 'Dana' }, 'rules')).toEqual({ changed_by_staff_id: staffId, changed_by_name: 'Dana', changed_via: 'rules' });
    expect(ruleChangeAuthor({ id: 'pin' }, 'bogus').changed_by_staff_id).toBeNull();
    for (const [file, via] of [['pages/api/memberships/rewards.js', 'rules'], ['pages/api/memberships/loyalty.js', 'loyalty']]) {
      expect(readFileSync(join(ROOT, file), 'utf8')).toContain(`ruleChangeAuthor(staff, '${via}')`);
    }
    expect(describeRuleChanges({ gold_points: { from: 100, to: 150 }, revision: { from: 'a', to: 'b' }, promo_schedule: { from: [], to: [{}] } }))
      .toEqual([
        { key: 'gold_points', label: 'Tier 2 Points', from: '100', to: '150' },
        { key: 'promo_schedule', label: 'Bonus Windows', from: '0 Rules', to: '1 Rule' },
      ]);
  });
});

describe('player persona', () => {
  const rules = { enabled: true, tier_count: 3, points_per_hour: 10, promo_multiplier: 1, points_per_tournament: 52,
    gold_points: 100, platinum_points: 1000, standard_label: 'Rail', gold_label: 'Regular', platinum_label: 'Shark', reset_cadence: 'lifetime' };
  it('counts hours and tournaments into weekly points and weeks per tier', () => {
    const r = simulatePersona(rules, 5, 1);
    expect(r.weeklyPoints).toBe(62);
    expect(r.ladder.map((s) => s.weeks)).toEqual([0, 2, 17]);
    expect(r.reached.label).toBe('Shark');
    expect(r.next).toBeNull();
  });
  it('a season reset caps what one season can reach; no play reaches nothing', () => {
    const r = simulatePersona({ ...rules, reset_cadence: 'quarterly' }, 5, 1);
    expect(r.reached.label).toBe('Regular');
    expect(r.next.label).toBe('Shark');
    expect(simulatePersona(rules, 0, 0).reached.label).toBe('Rail');
  });
});

describe('competitor import presets', () => {
  it('has one-click presets for PokerAtlas, TableCaptain, Bravo, CasinoTrack and Home/Charity', () => {
    expect(Object.keys(MIGRATION_VENDOR_PRESETS)).toEqual([
      'poker_atlas',
      'table_captain',
      'bravo_poker',
      'generic_csv',
      'casino_track',
      'home_charity_roster',
      'commander_native',
      'idscan_net',
      'patron_scan',
    ]);
  });
  it.each(['poker_atlas', 'table_captain', 'bravo_poker'])('%s maps its own export, expiry and points included, and is detected', (id) => {
    const preset = MIGRATION_VENDOR_PRESETS[id];
    const mapped = Object.values(applyVendorPresetMapping(preset.sampleHeaders, id));
    for (const field of ['first_name', 'last_name', 'phone', 'email', 'member_number', 'membership_tier', 'membership_status', 'membership_expires', 'starting_reward_points']) {
      expect(mapped).toContain(field);
    }
    expect(detectVendorPreset(preset.sampleHeaders)).toBe(id);
  });
  it('leaves a plain file on the standard preset', () => {
    expect(detectVendorPreset(['First Name', 'Last Name', 'Phone'])).toBeNull();
  });
  it('maps competitor status words and still refuses unknown ones', () => {
    expect(normalizeImportStatus('Inactive')).toBe('expired');
    expect(normalizeImportStatus('On Hold')).toBe('suspended');
    expect(normalizeImportStatus('ACTIVE')).toBe('active');
    expect(normalizeImportStatus('Whatever')).toBe('whatever');
  });
});

describe('members directory earned tier filter', () => {
  it('filters through the one SQL call and keeps the other filters chained', () => {
    const src = readFileSync(join(ROOT, 'pages/api/members/index.js'), 'utf8');
    expect(src).toContain(".rpc('commander_members_by_earned_tier', { p_venue: Number(venue_id), p_tier: earnedTier }, { count: 'exact' })");
    expect(src).toContain("const EARNED_TIER_FILTERS = new Set(['Standard', 'Gold', 'Platinum', 'VIP', 'Tier5', 'almost_next'])");
  });
});
