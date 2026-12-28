/**
 * AI Cash-Game Table-Balance Advisor Drawer (P6-08)
 *
 * Calls GET /api/commander/ai/table-balance/[venueId]
 * Surfaces live cash-game spread imbalances (>= 2 player delta across matching
 * game_type + stakes tables), priority urgency badges, per-game occupancy summary,
 * 1-tap refresh, and 1-tap Jump To Table / Open Seat Move workflow integration.
 */
import { useState, useEffect, useCallback } from 'react';
import {
  ArrowRightLeft,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  X,
  Users,
} from 'lucide-react';
import { SatinDialog, SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';

export default function TableBalanceAdvisorDrawer({
  open = false,
  onClose,
  venueId,
  onJumpToTable,
  onOpenSeatMove,
}) {
  const [suggestions, setSuggestions] = useState([]);
  const [tableSummary, setTableSummary] = useState([]);
  const [generatedAt, setGeneratedAt] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadRecommendations = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/ai/table-balance/${encodeURIComponent(String(venueId))}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'AI Cash Table Balance Advisor'));
        return;
      }
      const payload = apiData(json);
      setSuggestions(asArray(payload.suggestions));
      setTableSummary(asArray(payload.table_summary));
      setGeneratedAt(payload.generated_at || '');
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load AI Table-Balance Recommendations');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!open || !venueId) return undefined;
    const ctrl = new AbortController();
    loadRecommendations(ctrl.signal);
    return () => {
      ctrl.abort();
    };
  }, [open, venueId, loadRecommendations]);

  if (!open) return null;

  return (
    <SatinDialog
      id="cash-table-balance-advisor-drawer"
      open={open}
      onDismiss={onClose}
      labelledBy="table-balance-advisor-title"
      sheetClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="table-balance-advisor-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <ArrowRightLeft className="w-5 h-5 text-[#0C55C0]" aria-hidden="true" />
            AI Cash-Game Table-Balance Advisor
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Detects Live Spread Imbalances Across Same-Game &amp; Same-Stakes Cash Tables And Recommends Optimal Seat Moves.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => loadRecommendations()}
            aria-label="Refresh Table Balance Advisor"
            data-testid="table-balance-refresh-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close Table Balance Advisor"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {loading && suggestions.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2] flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          <span>Scanning Live Cash Games &amp; Seat Occupancy...</span>
        </SatinPanel>
      ) : suggestions.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#F2F7FF] flex items-center gap-2 border border-[#1054AE]">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
          <span>All Running Same-Stakes Cash Tables Are Balanced Within 1 Player.</span>
        </SatinPanel>
      ) : (
        <div className="space-y-2.5 text-xs" data-testid="table-balance-suggestions-list">
          {suggestions.map((sug, idx) => {
            const isHigh = String(sug.priority || '').toLowerCase() === 'high';
            return (
              <SatinPanel
                key={`${sug.fromTable?.id || idx}-${sug.toTable?.id || idx}-${sug.player?.seat || idx}`}
                depth="row"
                className="p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
                    <span>
                      Move {sug.player?.name || 'Player'} (Seat {sug.player?.seat || '?'})
                    </span>
                    <span className="font-mono text-[#BDD0E2]">
                      Table {sug.fromTable?.number} ({sug.fromTable?.current_players}) To Table {sug.toTable?.number} ({sug.toTable?.current_players})
                    </span>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-bold uppercase ${
                      isHigh
                        ? 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                        : 'bg-[#102238] border border-[#1054AE] text-[#F2F7FF]'
                    }`}
                  >
                    {isHigh ? 'High Priority' : 'Medium Priority'}
                  </span>
                </div>

                <div className="text-[#BDD0E2] flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{sug.reason}</span>
                  {Number.isFinite(Number(sug.player?.time_at_table)) && (
                    <span>Seated {sug.player.time_at_table}m</span>
                  )}
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  {typeof onJumpToTable === 'function' && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        onJumpToTable(sug);
                        onClose?.();
                      }}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      Jump To Table {sug.fromTable?.number}
                    </SatinButton>
                  )}
                  {typeof onOpenSeatMove === 'function' && (
                    <SatinButton
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        onOpenSeatMove(sug);
                        onClose?.();
                      }}
                      data-testid="table-balance-open-move-btn"
                      className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      Open Seat / Move
                    </SatinButton>
                  )}
                </div>
              </SatinPanel>
            );
          })}
        </div>
      )}

      {tableSummary.length > 0 && (
        <SatinPanel depth="inset" className="p-3.5 space-y-2 text-xs">
          <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <Users className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Live Cash Game Spread Summary
          </div>
          <div className="space-y-1.5">
            {tableSummary.map((group) => (
              <div key={group.game} className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-[#1E3A5F] last:border-b-0">
                <span className="font-semibold text-[#F2F7FF]">{String(group.game || '').replace(/_/g, ' ')}</span>
                <div className="flex flex-wrap gap-1.5">
                  {asArray(group.tables).map((t) => (
                    <span key={t.table_number} className="px-2 py-0.5 rounded bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2] font-mono">
                      T{t.table_number}: {t.players}/{t.max || 9}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {generatedAt && (
            <div className="text-[11px] text-[#9FB3C8]">
              Updated {new Date(generatedAt).toLocaleTimeString('en-US')}
            </div>
          )}
        </SatinPanel>
      )}
    </SatinDialog>
  );
}
