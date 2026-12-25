/**
 * Before winners are paid: does the cash taken match the entries, rebuys and
 * add-ons? (2026-12-24) The same figures the Director's results page shows. It
 * warns and never stops a payout: the player at the window is not the problem.
 */
import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { practiceOn } from './cashierPageBasics';

const usd = (n) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Said to the cashier, or '' when the money matches. */
export function closingCheckText(variance) {
  const off = Number(variance?.cash_in?.variance);
  if (!Number.isFinite(off) || Math.abs(off) < 0.01) return '';
  return off < 0
    ? `Money Taken Is ${usd(off)} Less Than The Entries, Rebuys And Add-Ons Say`
    : `Money Taken Is ${usd(off)} More Than The Entries, Rebuys And Add-Ons Say`;
}

export default function CashierClosingCheck({ tournamentId }) {
  const [text, setText] = useState('');
  useEffect(() => {
    setText('');
    if (!tournamentId || practiceOn()) return undefined;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await commanderFetch(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/reconciliation`, { signal: controller.signal });
        const json = await readJson(res);
        if (controller.signal.aborted) return;
        setText(apiFailed(res, json) ? 'The Money Check Could Not Be Read' : closingCheckText(apiData(json).variance));
      } catch {
        if (!controller.signal.aborted) setText('The Money Check Could Not Be Read');
      }
    })();
    return () => controller.abort();
  }, [tournamentId]);
  if (!text) return null;
  return (
    <SatinPanel depth="inset" role="alert" data-testid="cashier-closing-check" className="mb-3 p-3.5 flex items-start gap-2.5">
      <ShieldAlert size={18} className="shrink-0 mt-0.5 text-[#EF4444]" aria-hidden="true" />
      <span className="grid gap-1 text-sm">
        <strong>{text}</strong>
        <span className="text-xs text-[#BDD0E2]">Tell The Tournament Director Before The Last Prizes Are Paid. The Results Page Lists Every Row</span>
      </span>
    </SatinPanel>
  );
}
