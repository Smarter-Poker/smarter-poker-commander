/**
 * 1-Click Mid-Shift & Post-Outage Room Integrity Self-Audit Panel (P2-17)
 *
 * Calls `/api/commander/floor/integrity-audit` and displays live room invariants:
 *   - Unbilled Seated Cash Players
 *   - Tournament Chip Conservation Drift
 *   - Open Cashier Drawer Ledger Drift
 *   - Open Duress Alerts & Active Financial Holds
 */
import { useState, useCallback } from 'react';
import { ShieldCheck, AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson, apiFailed, apiError } from '../../../lib/commander/apiShape';
import { SatinButton, SatinPanel } from './Satin';

export default function RoomIntegritySelfAuditPanel({
  venueId,
  compact = false,
  onNotify = null,
}) {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  const runSelfAudit = useCallback(async () => {
    if (!venueId || running) return;
    setRunning(true);
    setError('');
    try {
      const res = await commanderFetch(`/api/commander/floor/integrity-audit?venue_id=${encodeURIComponent(venueId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Room Integrity Self-Audit');
        setError(msg);
        if (onNotify) onNotify({ type: 'error', text: msg, msg });
        return;
      }
      const data = apiData(json);
      setReport(data);
      if (onNotify) {
        const okMsg = data.healthy
          ? 'Room Integrity Self-Audit Passed With Zero Drift'
          : 'Room Integrity Self-Audit Found Items Requiring Review';
        onNotify({ type: data.healthy ? 'success' : 'error', text: okMsg, msg: okMsg });
      }
    } catch {
      const msg = 'Could Not Run Room Integrity Self-Audit';
      setError(msg);
      if (onNotify) onNotify({ type: 'error', text: msg, msg });
    } finally {
      setRunning(false);
    }
  }, [venueId, running, onNotify]);

  return (
    <SatinPanel
      depth="raised"
      data-testid="room-integrity-self-audit-panel"
      className={`rounded-xl ${compact ? 'p-3' : 'p-4'} space-y-3`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck size={17} className="text-[#F2F7FF] shrink-0" aria-hidden="true" />
          <div>
            <h3 className="text-sm font-bold text-[#F2F7FF]">Room Integrity Self-Audit</h3>
            <p className="text-xs text-[#9FB3C8]">
              Verify Seated Time Clocks, Tournament Chip Conservation, Open Cage Drawers, And Active Holds.
            </p>
          </div>
        </div>
        <SatinButton
          type="button"
          variant="primary"
          size="sm"
          disabled={running || !venueId}
          data-testid="run-room-integrity-audit-btn"
          onClick={runSelfAudit}
          className="px-3.5 min-h-[44px] text-xs font-bold inline-flex items-center gap-1.5"
        >
          {running ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw size={14} aria-hidden="true" />
          )}
          <span>{running ? 'Auditing Room...' : 'Run Room Integrity Self-Audit'}</span>
        </SatinButton>
      </div>

      {error && (
        <div
          role="alert"
          className="px-3 py-2 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2"
        >
          <AlertTriangle size={14} className="text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <div className="space-y-2.5" data-testid="room-integrity-audit-results">
          <div
            className={`px-3 py-2 rounded-lg border text-xs font-bold flex flex-wrap items-center justify-between gap-2 ${
              report.healthy
                ? 'bg-[#1054AE]/15 border-[#1054AE]/50 text-[#F2F7FF]'
                : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#FCA5A5]'
            }`}
          >
            <span>
              {report.healthy
                ? 'All Room Ledgers, Clocks, And Tournament Stacks Verified Healthy'
                : 'Attention Required: Drift Or Open Alert Detected'}
            </span>
            {report.checked_at && (
              <span className="text-[11px] font-normal text-[#BDD0E2]">
                Checked {new Date(report.checked_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
            <SatinPanel depth="inset" className="rounded-lg p-2">
              <div className="text-[11px] text-[#9FB3C8]">Unbilled Seats</div>
              <div className={`text-sm font-bold ${(report.unbilled_seated_players?.length || 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {report.unbilled_seated_players?.length || 0}
              </div>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-2">
              <div className="text-[11px] text-[#9FB3C8]">MTT Chip Drift</div>
              <div className={`text-sm font-bold ${(report.tournament_chip_drift?.length || 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {report.tournament_chip_drift?.length || 0}
              </div>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-2">
              <div className="text-[11px] text-[#9FB3C8]">Drawer Drift</div>
              <div className={`text-sm font-bold ${(report.open_drawer_ledger_drift?.length || 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {report.open_drawer_ledger_drift?.length || 0}
              </div>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-2">
              <div className="text-[11px] text-[#9FB3C8]">Open Duress</div>
              <div className={`text-sm font-bold ${(report.open_duress_alerts_count || 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                {report.open_duress_alerts_count || 0}
              </div>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-2">
              <div className="text-[11px] text-[#9FB3C8]">Active Holds</div>
              <div className="text-sm font-bold text-[#F2F7FF]">
                {report.active_financial_holds_count || 0}
              </div>
            </SatinPanel>
          </div>
        </div>
      )}
    </SatinPanel>
  );
}
