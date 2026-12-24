import { beforeEach, describe, expect, it, vi } from 'vitest';
import { promiseLike } from './helpers/memoryDb';

const mock = vi.hoisted(() => ({
  manager: vi.fn(), staff: vi.fn(), rpc: vi.fn(), from: vi.fn(),
  select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), insert: vi.fn(), update: vi.fn(),
  logAudit: vi.fn(),
}));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => mock }));
// The shared audit writer owns a separate Supabase client. Keep this route
// unit test at that boundary while retaining its real staff activity writes.
vi.mock('../../src/lib/commander/audit', () => ({ logAudit: mock.logAudit }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff: mock.staff, guardManager: mock.manager }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'unused-test-key' }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
import handler from '../../pages/api/memberships/rewards';
import { DEFAULT_REWARD_RULES, buildRewardRulesFromTemplate } from '../../src/lib/commander/venueRewards';

const member = '10000000-0000-4000-8000-000000000001';
const revision = '10000000-0000-4000-8000-000000000002';
const staff = { role: 'owner', venue_id: 41 };
const request = async (method, { query, body } = {}) => {
  const req = { method, query: { venue_id: '41', ...query }, body };
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  await handler(req, res);
  return res;
};
beforeEach(() => {
  vi.resetAllMocks();
  mock.staff.mockResolvedValue(staff);
  mock.manager.mockResolvedValue(staff);
  mock.logAudit.mockResolvedValue(null);
  for (const f of ['from', 'select', 'eq', 'insert', 'update']) mock[f].mockReturnValue(mock);
  mock.maybeSingle.mockImplementation(() => promiseLike({ data: null, error: null }));
});

describe('venue rewards requests', () => {
  it('loads opt-in unconfigured state without creating venue state', async () => {
    const res = await request('GET');
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        configured: false,
        rules: { ...DEFAULT_REWARD_RULES, enabled: false, revision: null },
        can_edit: true,
      },
    });
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it('does not read a different venue and scopes rewards RPC inputs', async () => {
    const denied = await request('GET', { query: { venue_id: '42', member_id: member } });
    expect(denied.status).toHaveBeenCalledWith(403);
    expect(mock.rpc).not.toHaveBeenCalled();
    mock.rpc.mockImplementation(() => promiseLike({ data: null, error: null }));
    const absent = await request('GET', { query: { member_id: member } });
    expect(absent.status).toHaveBeenCalledWith(404);
    expect(mock.rpc).toHaveBeenCalledWith('commander_member_play_rewards', { p_venue: 41, p_member: member });
  });

  it('requires a manager and rejects a stale rules revision', async () => {
    mock.manager.mockImplementationOnce(async (_req, res) => { res.status(403).json({}); return null; });
    const denied = await request('PUT', { body: { ...DEFAULT_REWARD_RULES, expected_revision: revision } });
    expect(denied.status).toHaveBeenCalledWith(403);
    expect(mock.update).not.toHaveBeenCalled();
    const stale = await request('PUT', { body: { ...DEFAULT_REWARD_RULES, expected_revision: revision } });
    expect(stale.status).toHaveBeenCalledWith(409);
    expect(mock.eq).toHaveBeenCalledWith('venue_id', '41');
    expect(mock.eq).toHaveBeenCalledWith('revision', revision);
  });

  it('persists a customized template and returns configured=true on first write', async () => {
    const customTemplate = buildRewardRulesFromTemplate('high_stakes_elite', {
      program_name: 'Club Elite Custom',
      vip_label: 'Diamond',
      vip_points: 4000,
    });
    mock.maybeSingle.mockImplementation(() => promiseLike({ data: { ...customTemplate, revision, venue_id: 41 } }));
    const res = await request('PUT', { body: { ...customTemplate, expected_revision: null, venue_id: 700 } });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mock.insert).toHaveBeenCalledWith({ ...customTemplate, venue_id: 41, revision: expect.any(String) });
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        configured: true,
        rules: { ...customTemplate, revision, venue_id: 41 },
        can_edit: true,
      },
    });
    expect(mock.logAudit).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 41,
      action: 'rewards_program_create',
      actionCategory: 'settings',
      targetType: 'venue_reward_rules',
      targetId: '41',
      targetName: 'Club Elite Custom',
      changes: expect.objectContaining({ program_name: 'Club Elite Custom', vip_points: 4000 }),
    }));
  });
});
