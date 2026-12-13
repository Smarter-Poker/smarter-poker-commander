import { describe, it, expect, vi } from 'vitest';
import { promiseLike } from './helpers/memoryDb';

const { createClient, guardStaff } = vi.hoisted(() => ({ createClient: vi.fn(), guardStaff: vi.fn() }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient }));
vi.mock('../../src/lib/commander/auth', () => ({ guardStaff }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {} } }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'local-test' }));

describe('tournament history uses the identifiers recorded at registration', () => {
  it.each([null, 'player-9'])('restricts results to the venue and selected card, including older account-linked entries (%s)', async userId => {
    vi.resetModules();
    const member = { id: 'card-2', first_name: 'Alex', last_name: 'Smith', user_id: userId, venue_id: 7 };
    const query = { select: vi.fn(), eq: vi.fn(), neq: vi.fn(), or: vi.fn(), ilike: vi.fn(), order: vi.fn(), limit: vi.fn() };
    for (const method of Object.values(query)) method.mockReturnValue(query);
    query.limit.mockImplementation(() => promiseLike({ data: [], error: null }));
    const memberQuery = { select: vi.fn(), eq: vi.fn(), maybeSingle: () => promiseLike({ data: member }) };
    memberQuery.select.mockReturnValue(memberQuery);
    memberQuery.eq.mockReturnValue(memberQuery);
    createClient.mockReturnValue({ from: name => name === 'commander_members' ? memberQuery : query });
    guardStaff.mockResolvedValue({ venue_id: 7, role: 'owner' });
    const res = { setHeader: vi.fn(), status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    const { default: handler } = await import('../../pages/api/tournaments/player-results');
    await handler({ method: 'GET', query: { member_id: member.id } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(memberQuery.select.mock.calls[0][0]).toContain('user_id');
    expect(query.eq).toHaveBeenCalledWith('commander_tournaments.venue_id', 7);
    expect(query.ilike).not.toHaveBeenCalled();
    if (userId) {
      expect(query.or).toHaveBeenCalledWith('metadata->>member_id.eq.card-2,and(metadata->>member_id.is.null,player_id.eq.player-9)');
    } else {
      expect(query.eq).toHaveBeenCalledWith('metadata->>member_id', member.id);
    }
  });
});
