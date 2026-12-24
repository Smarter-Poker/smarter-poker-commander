import { formatTournamentCurrency } from '../../lib/commander/tournamentAnalytics';

export default function MysteryPayoutTotals({ rows, currency }) {
  if (!rows.length) return null;
  const amount = n => formatTournamentCurrency(n, currency, { decimals: Number.isInteger(n) ? 0 : 2 });
  return (
    <section className="rounded-xl border border-[#445E77] bg-[#0A1829] overflow-hidden" data-testid="mystery-payout-totals">
      <div className="px-4 py-3">
        <h3 className="text-sm font-bold text-[#F2F7FF]">Mystery Bounty</h3>
        <p className="text-xs text-[#BDD0E2] mt-1">
          <span>Total Payout</span> = <span>Bounty Winnings</span> (<span>Paid At Table</span>) + <span>Prize</span> (<span>Cage Payouts</span>)
        </p>
      </div>
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-right text-xs tabular-nums text-[#F2F7FF]">
          <thead className="sticky top-0 bg-[#132A42] text-[#BDD0E2]">
            <tr>
              <th scope="col" className="text-left p-2 pl-4">Player</th>
              <th scope="col" className="p-2">Bounty Winnings</th>
              <th scope="col" className="p-2">Prize</th>
              <th scope="col" className="p-2 pr-4">Total Payout</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#445E77]">
            {rows.map(r => (
              <tr key={r.entry_id}>
                <th scope="row" className="text-left px-4 py-3">
                  {r.player_name}
                  <span className="block font-normal text-[#BDD0E2]">
                    {r.knockouts} KO{r.knockouts === 1 ? '' : 's'}{r.entries > 1 ? ' · ' + r.entries + ' Entries' : ''}
                  </span>
                </th>
                <td className="p-2">{amount(r.bounty_winnings)}</td>
                <td className="p-2">{amount(r.finish_prize)}</td>
                <td className="p-2 pr-4 text-sm font-bold">{amount(r.total_payout)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
