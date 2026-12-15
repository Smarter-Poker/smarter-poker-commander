import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mysteryPayouts, entryTotalPayout } from '../../src/lib/commander/mysteryPayouts';
import MysteryPayoutTotals from '../../src/components/commander/MysteryPayoutTotals';

describe('Mystery bounty totals', () => {
  it('counts only the recorded award and finish prize, once, including for a player still in play', () => {
    const winner = {
      id: 'w', status: 'active', player_name: 'Sam', bounties_collected: 2,
      bounty_winnings: '120.10', metadata: { bounty_winnings: 9999 },
      prizes: [9999, 120.10, 8000], amount: 5000,
    };
    const first = mysteryPayouts([winner, { ...winner }, { ...winner, id: 'cancel', status: 'cancelled' }]);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ total_payout: 120.10, bounty_winnings: 120.10, finish_prize: 0, knockouts: 2 });
    const finished = { ...winner, status: 'eliminated', payout_amount: '600.20', payout_status: 'paid' };
    expect(entryTotalPayout(finished)).toBe(720.30);
    const rows = mysteryPayouts([finished]);
    expect(rows[0]).toMatchObject({ total_payout: 720.30, finish_prize: 600.20 });
    const html = renderToStaticMarkup(createElement(MysteryPayoutTotals, { rows, currency: 'USD' }));
    for (const text of ['Sam', 'Total Payout', '$120.10', '$600.20', '$720.30']) expect(html).toContain(text);
    expect(html).not.toContain('<button');
    expect(finished.payout_amount).toBe('600.20');
  });

  it('combines linked re-entries, including a walk-in whose place was released, without grouping by name', () => {
    const rows = mysteryPayouts([
      { id: 'third', player_name: 'Alex', player_id: 'a', payout_amount: 500, finish_position: 1 },
      { id: 'first', player_name: 'Alex', metadata: { released_for_reentry: 'second', bounty_winnings: 100 } },
      { id: 'second', player_id: 'a', metadata: { member_id: 'm', reentry_of: 'first' }, bounty_winnings: 25 },
      { id: 'fourth', player_name: 'Alex', bounty_winnings: 50 },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ entry_id: 'third', entries: 3, bounty_winnings: 125, finish_prize: 500, total_payout: 625 });
    expect(rows[1]).toMatchObject({ entry_id: 'fourth', total_payout: 50 });
  });

  it('isolates conflicting member IDs, other tournaments and an ambiguous account', () => {
    const row = { player_id: 'a', tournament_id: 't', bounty_winnings: 25 };
    const rows = mysteryPayouts([
      { ...row, id: 'a', metadata: { member_id: 'x' } },
      { ...row, id: 'b', metadata: { member_id: 'y', reentry_of: 'a' } },
      { ...row, id: 'c' },
      { ...row, id: 'd', tournament_id: 't2', metadata: { member_id: 'x' } },
    ]);
    expect(rows.map(r => r.total_payout)).toEqual([25, 25, 25, 25]);
  });
});
