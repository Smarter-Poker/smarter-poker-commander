/**
 * Automated TDA Minimum-Move Table-Break & Positional Seat-Balance Panel (#21)
 *
 * Expandable SatinPanel (zero raw <button>, zero native dialog tags) wired to:
 *  - POST /api/commander/tournaments/[id]/auto-balance-execute (`mode: 'preview' | 'execute'`)
 */
import { useState } from 'react';
import { Scale, Printer, ChevronDown, ChevronUp, ArrowRightLeft, Loader2, Eye } from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';

export default function TdaAutoBalancePanel({ tournamentId, onBalanced, onToast }) {
  const [expanded, setExpanded] = useState(false);
  const [autoPrint, setAutoPrint] = useState(true);
  const [loadingMode, setLoadingMode] = useState(null);
  const [previewPlan, setPreviewPlan] = useState(null);
  const [lastOutcome, setLastOutcome] = useState(null);

  const notify = (type, text) => {
    if (typeof onToast === 'function') onToast({ type, text });
  };

  const runTdaBalance = async (mode) => {
    if (!tournamentId || loadingMode) return;
    setLoadingMode(mode);
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(tournamentId)}/auto-balance-execute`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            auto_print: autoPrint,
          }),
        },
      );
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        notify('error', json?.error?.message || `TDA ${mode === 'execute' ? 'Execution' : 'Preview'} Failed`);
        return;
      }
      const d = apiData(json);
      setPreviewPlan(d.plan || null);
      if (mode === 'execute') {
        setLastOutcome(d);
        notify(
          'success',
          `Executed ${d.executed || 0} TDA Positional Move${d.executed === 1 ? '' : 's'}${d.print_job_id ? ' & Queued Star TSP100III Slips' : ''}`,
        );
        if (typeof onBalanced === 'function') await onBalanced(d);
      }
    } catch {
      notify('error', 'Network Error Running TDA Auto-Balance Engine');
    } finally {
      setLoadingMode(null);
    }
  };

  const moves = asArray(previewPlan?.moves);

  return (
    <div className="mx-4 mt-3">
      <SatinPanel depth="raised" data-testid="tda-auto-balance-panel" className="rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#1054AE]/20 border border-[#1E3A5F] flex items-center justify-center shrink-0">
              <Scale className="w-4 h-4 text-[#F2F7FF]" />
            </div>
            <div>
              <div className="text-xs font-bold text-[#F2F7FF]">
                TDA Rule 11 Positional Seat-Balance &amp; Minimum-Move Table-Break Engine
              </div>
              <div className="text-[11px] text-[#9FB3C8]">
                Moves Next-Big-Blind Players To Open Seats Closest To Upcoming Big Blind With Auto-Printed Star TSP100III Move Slips.
              </div>
            </div>
          </div>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className="min-h-[40px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            {expanded ? 'Hide TDA Engine' : 'TDA Auto-Balance'}
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </SatinButton>
        </div>

        {expanded && (
          <div className="pt-3 border-t border-[#1E3A5F] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SatinChip
                selected={autoPrint}
                onClick={() => setAutoPrint((v) => !v)}
                className="px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                {autoPrint ? 'Auto-Print Star TSP100III Move Slips: ON' : 'Auto-Print Move Slips: OFF'}
              </SatinChip>
              <div className="flex flex-wrap items-center gap-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={Boolean(loadingMode)}
                  onClick={() => runTdaBalance('preview')}
                  className="min-h-[40px] px-3 text-xs font-semibold flex items-center gap-1.5"
                >
                  {loadingMode === 'preview' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                  Preview TDA Plan
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={Boolean(loadingMode) || (previewPlan && moves.length === 0)}
                  onClick={() => runTdaBalance('execute')}
                  className="min-h-[40px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                >
                  {loadingMode === 'execute' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                  Execute &amp; Print Slips
                </SatinButton>
              </div>
            </div>

            {previewPlan && (
              <SatinPanel depth="inset" className="rounded-lg p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <strong className="text-[#F2F7FF]">{previewPlan.message}</strong>
                  <span className="px-2 py-0.5 rounded bg-[#1054AE]/20 border border-[#1E3A5F] text-[#BDD0E2] font-mono">
                    {previewPlan.type}
                  </span>
                </div>
                {moves.length > 0 && (
                  <div className="space-y-1 max-h-44 overflow-y-auto">
                    {moves.map((m) => (
                      <div
                        key={m.entry_id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#040D18] border border-[#1E3A5F] text-xs"
                      >
                        <span className="text-[#F2F7FF] font-semibold truncate">{m.player_name}</span>
                        <span className="flex items-center gap-1.5 font-mono text-[#BDD0E2] shrink-0">
                          <span>T{m.from_table}-S{m.from_seat}</span>
                          <ArrowRightLeft className="w-3 h-3 text-[#F2F7FF]" />
                          <strong className="text-[#F2F7FF]">T{m.to_table}-S{m.to_seat}</strong>
                          <span className="text-[10px] text-[#9FB3C8]">(BB S{m.dest_upcoming_bb_seat})</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </SatinPanel>
            )}

            {lastOutcome?.executed > 0 && (
              <div className="text-xs text-[#F2F7FF] bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-lg px-3 py-2">
                Applied {lastOutcome.executed} Move{lastOutcome.executed === 1 ? '' : 's'}
                {lastOutcome.table_released ? ` · Released Broken Table ${lastOutcome.table_released}` : ''}
                {lastOutcome.print_job_id ? ` · Print Job #${String(lastOutcome.print_job_id).slice(0, 8)}` : ''}
              </div>
            )}
          </div>
        )}
      </SatinPanel>
    </div>
  );
}
