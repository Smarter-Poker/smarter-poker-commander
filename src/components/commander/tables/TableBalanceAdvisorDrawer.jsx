/**
 * AI Cash-Game Table-Balance Advisor Drawer (P6-08)
 *
 * Calls GET /api/commander/ai/table-balance/[venueId]
 * Surfaces live cash-game spread imbalances (>= 2 player delta across matching
 * game_type + stakes tables), priority urgency badges, per-game occupancy summary,
 * 1-tap refresh, and 1-tap Jump To Table / Open Seat Move workflow integration.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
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
  initialTab = 'advisor',
  onClose,
  venueId,
  venueName = 'Club Commander',
  tables = [],
  games = [],
  sessions = {},
  onSolveTableBreak,
  onBreakExecuted,
  onJumpToTable,
  onOpenSeatMove,
}) {
  const [activeTab, setActiveTab] = useState(initialTab === 'break_solver' ? 'break_solver' : 'advisor');
  const [suggestions, setSuggestions] = useState([]);
  const [tableSummary, setTableSummary] = useState([]);
  const [generatedAt, setGeneratedAt] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // BB-Fair Table-Break Solver state
  const [sourceTableNumber, setSourceTableNumber] = useState('');
  const [sourceButtonSeat, setSourceButtonSeat] = useState(1);
  const [solverBusy, setSolverBusy] = useState(false);
  const [solverError, setSolverError] = useState('');
  const [solverPlan, setSolverPlan] = useState(null);
  const [solverExecutedResult, setSolverExecutedResult] = useState(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab === 'break_solver' ? 'break_solver' : 'advisor');
    }
  }, [open, initialTab]);

  const breakableTables = useMemo(() => {
    const activeByTableId = new Map(
      asArray(games).filter((g) => g && g.status !== 'closed').map((g) => [String(g.table_id), g])
    );
    return asArray(tables)
      .map((tbl) => {
        const tNum = Number(tbl?.table_number ?? tbl?.number ?? 0);
        if (!Number.isInteger(tNum) || tNum <= 0) return null;
        const tblSessions = asArray(sessions?.[tNum]);
        const occupiedSeats = tblSessions.length > 0
          ? tblSessions
          : asArray(tbl?.seats).filter((s) => s?.status === 'occupied');
        const game = activeByTableId.get(String(tbl.id)) || null;
        return {
          id: tbl.id,
          table_number: tNum,
          max_seats: Number(tbl.max_seats || game?.max_players || 9) || 9,
          status: tbl.status,
          game_type: game?.game_type || tbl.game_type || '',
          stakes: game?.stakes || tbl.stakes || '',
          tournament_id: tbl.tournament_id || null,
          occupiedSeats,
        };
      })
      .filter((entry) => entry && entry.status !== 'maintenance')
      .sort((a, b) => a.table_number - b.table_number);
  }, [tables, games, sessions]);

  useEffect(() => {
    if (!open) return;
    if (!sourceTableNumber) {
      const firstSeated = breakableTables.find((t) => t.occupiedSeats.length > 0) || breakableTables[0];
      if (firstSeated) setSourceTableNumber(String(firstSeated.table_number));
    }
  }, [open, breakableTables, sourceTableNumber]);

  const runTableBreakSolver = async (dryRun) => {
    const srcNum = Number(sourceTableNumber);
    if (!Number.isInteger(srcNum) || srcNum <= 0) {
      setSolverError('Select A Source Table To Break');
      return;
    }
    const srcTable = breakableTables.find((t) => t.table_number === srcNum);
    if (!srcTable) {
      setSolverError('Selected Source Table Could Not Be Found');
      return;
    }

    const sourceSeats = srcTable.occupiedSeats.map((s) => ({
      entry_id: s.entry_id || null,
      player_id: s.player_id || null,
      member_id: s.member_id || null,
      player_name: s.player_name || 'Player',
      table_number: srcNum,
      seat_number: Number(s.seat_number),
      current_chips: s.current_chips ?? null,
    })).filter((s) => Number.isInteger(s.seat_number) && s.seat_number > 0);

    const sameGameKey = `${String(srcTable.game_type || '').toLowerCase()}|${String(srcTable.stakes || '').replace(/[$\s]/g, '').toLowerCase()}`;
    const candidateDestTables = breakableTables.filter((t) => {
      if (t.table_number === srcNum) return false;
      if (srcTable.tournament_id && t.tournament_id) {
        return String(t.tournament_id) === String(srcTable.tournament_id);
      }
      const key = `${String(t.game_type || '').toLowerCase()}|${String(t.stakes || '').replace(/[$\s]/g, '').toLowerCase()}`;
      return sameGameKey === '|' || key === sameGameKey || t.occupiedSeats.length > 0;
    });

    const destPool = candidateDestTables.length > 0
      ? candidateDestTables
      : breakableTables.filter((t) => t.table_number !== srcNum);

    const destinationOpenSeats = [];
    for (const dest of destPool) {
      const occupiedNums = new Set(dest.occupiedSeats.map((s) => Number(s.seat_number)));
      for (let s = 1; s <= dest.max_seats; s += 1) {
        if (!occupiedNums.has(s)) {
          destinationOpenSeats.push({
            table_number: dest.table_number,
            seat_number: s,
            max_seats: dest.max_seats,
          });
        }
      }
    }

    setSolverBusy(true);
    setSolverError('');
    if (dryRun) setSolverExecutedResult(null);
    try {
      const reqPayload = {
        venue_id: venueId,
        venue_name: venueName,
        mode: 'table_break',
        dry_run: Boolean(dryRun),
        tournament_id: srcTable.tournament_id || undefined,
        source_table_number: srcNum,
        source_button_seat: Number(sourceButtonSeat) || 1,
        max_seats: srcTable.max_seats,
        source_seats: sourceSeats,
        destination_open_seats: destinationOpenSeats,
      };
      const res = typeof onSolveTableBreak === 'function'
        ? await onSolveTableBreak(reqPayload)
        : await commanderFetch('/api/commander/floor/table-break-solver', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(reqPayload),
          });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setSolverError(apiError(res, json, 'BB-Fair Table-Break Solver'));
        return;
      }
      const data = apiData(json);
      setSolverPlan(data);
      if (!dryRun) {
        setSolverExecutedResult(data);
        if (typeof onBreakExecuted === 'function') {
          await onBreakExecuted(data);
        }
      }
    } catch {
      setSolverError('Connection Error Running BB-Fair Table-Break Solver');
    } finally {
      setSolverBusy(false);
    }
  };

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

      <div className="flex flex-wrap items-center gap-2 border-b border-[#1E3A5F] pb-3" role="tablist" aria-label="Floor Table Solver Modes">
        <SatinButton
          variant={activeTab === 'advisor' ? 'primary' : 'secondary'}
          size="sm"
          role="tab"
          aria-selected={activeTab === 'advisor'}
          onClick={() => setActiveTab('advisor')}
          className="min-h-[44px] px-3.5 text-xs font-bold"
        >
          AI Cash Table Balance
        </SatinButton>
        <SatinButton
          variant={activeTab === 'break_solver' ? 'primary' : 'secondary'}
          size="sm"
          role="tab"
          aria-selected={activeTab === 'break_solver'}
          data-testid="tab-bb-fair-break-solver"
          onClick={() => setActiveTab('break_solver')}
          className="min-h-[44px] px-3.5 text-xs font-bold"
        >
          BB-Fair Table-Break Solver
        </SatinButton>
      </div>

      {activeTab === 'break_solver' ? (
        <div className="space-y-3.5 text-xs" data-testid="bb-fair-table-break-solver-panel">
          <SatinPanel depth="inset" className="p-3.5 space-y-3">
            <div className="font-bold text-[#F2F7FF]">
              Big-Blind-Fair Table-Break Solver
            </div>
            <p className="text-[#BDD0E2]">
              Computes Deterministic Seat Assignments Minimizing Big-Blind Distance Penalty, Generates Move Slips, And Automatically Reroutes Active KDS Tickets.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 font-semibold text-[#BDD0E2]">
                <span>Breaking Source Table</span>
                <select
                  aria-label="Breaking Source Table"
                  value={sourceTableNumber}
                  onChange={(e) => {
                    setSourceTableNumber(e.target.value);
                    setSolverPlan(null);
                    setSolverExecutedResult(null);
                  }}
                  className="min-h-[44px] rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-xs text-[#F2F7FF]"
                >
                  <option value="">Select Source Table</option>
                  {breakableTables.map((tbl) => (
                    <option key={tbl.id || tbl.table_number} value={String(tbl.table_number)}>
                      Table {tbl.table_number} ({tbl.occupiedSeats.length}/{tbl.max_seats} Seated{tbl.stakes ? ` · ${tbl.stakes}` : ''})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 font-semibold text-[#BDD0E2]">
                <span>Source Dealer Button Seat</span>
                <select
                  aria-label="Source Dealer Button Seat"
                  value={sourceButtonSeat}
                  onChange={(e) => setSourceButtonSeat(Number(e.target.value) || 1)}
                  className="min-h-[44px] rounded-xl border border-[#445E77] bg-[#040D18] px-3 text-xs text-[#F2F7FF]"
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((s) => (
                    <option key={s} value={s}>
                      Button At Seat {s}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <SatinButton
                variant="secondary"
                size="sm"
                disabled={solverBusy || !sourceTableNumber}
                data-testid="preview-bb-fair-break-btn"
                onClick={() => runTableBreakSolver(true)}
                className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
              >
                {solverBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : null}
                Preview BB-Fair Break Plan
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={solverBusy || !sourceTableNumber || !asArray(solverPlan?.moves).length}
                data-testid="execute-bb-fair-break-btn"
                onClick={() => runTableBreakSolver(false)}
                className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
              >
                {solverBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <ArrowRightLeft className="w-3.5 h-3.5" aria-hidden="true" />}
                Execute Atomic Table Break
              </SatinButton>
            </div>
          </SatinPanel>

          {solverError && (
            <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>{solverError}</span>
            </SatinPanel>
          )}

          {solverExecutedResult && (
            <SatinPanel depth="inset" className="p-3 border border-[#1054AE] text-xs text-[#F2F7FF] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
              <span>
                Executed {asArray(solverExecutedResult.moves).length} Atomic Seat Move(s) And Rerouted {asArray(solverExecutedResult.rerouted_service_requests).length} Open KDS Ticket(s).
              </span>
            </SatinPanel>
          )}

          {solverPlan && (
            <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-[#F2F7FF]">
                  Computed Seat Move Plan ({asArray(solverPlan.moves).length} Move{asArray(solverPlan.moves).length === 1 ? '' : 's'})
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-[#102238] border border-[#1054AE] text-[#F2F7FF] font-mono">
                  Total BB Penalty: {Number(solverPlan.total_penalty || 0)}
                </span>
              </div>
              {asArray(solverPlan.moves).length === 0 ? (
                <p className="text-[#BDD0E2]">No Seated Players Require Reassignment On This Source Table.</p>
              ) : (
                <div className="space-y-1.5">
                  {asArray(solverPlan.moves).map((mv, idx) => (
                    <SatinPanel key={`${mv.from_table}-${mv.from_seat}-${idx}`} depth="row" className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#F2F7FF]">
                        {mv.player_name || 'Player'}: Table {mv.from_table} Seat {mv.from_seat} To Table {mv.to_table} Seat {mv.to_seat}
                      </span>
                      <span className="font-mono text-[#BDD0E2]">
                        BB Delta: {Number(mv.bb_penalty || 0)}
                      </span>
                    </SatinPanel>
                  ))}
                </div>
              )}
            </SatinPanel>
          )}
        </div>
      ) : (
      <>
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
      </>
      )}
    </SatinDialog>
  );
}
