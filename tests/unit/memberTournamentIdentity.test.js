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
    const tournament = { id: 'mystery', tournament_type: 'mystery_bounty', status: 'completed' };
    query.limit.mockImplementation(() => promiseLike({ data: [
      { id: 'second', tournament_id: tournament.id, commander_tournaments: tournament, payout_amount: 600, bounty_winnings: '75.50', finish_position: 2, total_invested: 80 },
      { id: 'first', tournament_id: tournament.id, commander_tournaments: tournament, bounty_winnings: '125.55', finish_position: 44, total_invested: 80 },
    ], error: null }));
    const memberQuery = { select: vi.fn(), eq: vi.fn(), neq: vi.fn(), maybeSingle: () => promiseLike({ data: member }) };
    memberQuery.select.mockReturnValue(memberQuery);
    memberQuery.eq.mockReturnValue(memberQuery);
    memberQuery.neq.mockReturnValue(memberQuery);
    createClient.mockReturnValue({ from: name => name === 'commander_members' ? memberQuery : query });
    guardStaff.mockResolvedValue({ venue_id: 7, role: 'owner' });
    const res = { setHeader: vi.fn(), status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    const { default: handler } = await import('../../pages/api/tournaments/player-results');
    await handler({ method: 'GET', query: { member_id: member.id } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    const { summary, results } = res.json.mock.calls[0][0].data;
    expect(summary).toMatchObject({ total_winnings: 801.05, net: 641.05, cashes: 1 });
    expect(results[0]).toMatchObject({ payout: 600, total_payout: 675.5, tournament_total_payout: 801.05 });
    expect(results[1]).toMatchObject({ payout: 0, total_payout: 125.55 });
    expect(results[1].tournament_total_payout).toBeUndefined();
    expect(query.select.mock.calls[0][0]).toContain('tournament_type');
    expect(memberQuery.select.mock.calls[0][0]).toContain('user_id');
    expect(query.eq).toHaveBeenCalledWith('commander_tournaments.venue_id', 7);
    expect(memberQuery.neq).toHaveBeenCalledWith('commander_unlisted', true);
    expect(query.neq).toHaveBeenCalledWith('commander_unlisted', true);
    expect(query.ilike).not.toHaveBeenCalled();
    if (userId) {
      expect(query.or).toHaveBeenCalledWith('metadata->>member_id.eq.card-2,and(metadata->>member_id.is.null,player_id.eq.player-9)');
    } else {
      expect(query.eq).toHaveBeenCalledWith('metadata->>member_id', member.id);
    }
  });
});
