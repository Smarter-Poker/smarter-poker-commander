/**
 * Day 2+ Start Next Day & Cryptographic Seat Redraw Modal (P6-07)
 *
 * Calls POST /api/commander/tournaments/[id]/resume-day
 * Displays pre-draw table capacity & bagged survivor readiness preview,
 * optional BAG1.<hmac> tamper-seal QR token verification, seat-sync confirmation,
 * and post-draw live table/seat/chips assignment summary + print job receipt.
 */
import { useState, useEffect, useMemo } from 'react';
import {
  Play,
  LayoutGrid,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Printer,
  Loader2,
  X,
} from 'lucide-react';
import { SatinDialog, SatinPanel, SatinButton } from '../shared/Satin';
import { SatinInput, SatinTextarea } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';

export default function ResumeDayModal({
  open = false,
  onClose,
  tournamentId,
  tournament = null,
  stats = null,
  tableSetup = null,
  entries = [],
  onResumed,
}) {
  const currentDay = Number(tournament?.current_day) || 1;
  const totalDays = Number(tournament?.total_days) || null;
  const defaultTargetDay = totalDays ? Math.min(totalDays, currentDay + 1) : currentDay + 1;

  const [targetDay, setTargetDay] = useState(String(defaultTargetDay));
  const [bagSealText, setBagSealText] = useState('');
  const [confirmSeatSync, setConfirmSeatSync] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [resumeResult, setResumeResult] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const nextDay = totalDays ? Math.min(totalDays, currentDay + 1) : currentDay + 1;
    setTargetDay(String(nextDay));
    setBagSealText('');
    setConfirmSeatSync(false);
    setErrorMsg('');
    setResumeResult(null);
    return undefined;
  }, [open, currentDay, totalDays]);

  const baggedEntries = useMemo(
    () => asArray(entries).filter((e) => String(e?.status || '').toLowerCase() === 'bagged'),
    [entries]
  );

  const baggedCount = Number(stats?.players_bagged) || baggedEntries.length;
  const assignedTables = asArray(tableSetup?.assigned_tables);
  const assignedTableCount = Number(tableSetup?.assigned_count ?? assignedTables.length) || 0;
  const totalCapacity = assignedTables.reduce(
    (sum, t) => sum + Math.min(12, Math.max(2, Number(t?.max_seats) || 9)),
    0
  );

  if (!open) return null;

  const parsedSealTokens = bagSealText
    .split(/[\r\n,]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const capacityInsufficient = assignedTableCount < 1 || (totalCapacity > 0 && totalCapacity < baggedCount);

  const handleStartNextDay = async (e) => {
    e.preventDefault();
    if (submitting || !tournamentId) return;
    if (assignedTableCount < 1) {
      setErrorMsg('Assign Tournament Tables First Before Running The Next-Day Seat Draw');
      return;
    }
    if (!confirmSeatSync) {
      setErrorMsg('Confirm Balanced Random Redraw & Print Station Seat-Card Sync Before Starting');
      return;
    }

    const dayNum = Math.max(1, parseInt(targetDay, 10) || defaultTargetDay);
    const bodyPayload = {
      day: dayNum,
      ...(parsedSealTokens.length > 0 ? { bag_seal_tokens: parsedSealTokens } : {}),
    };

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/tournaments/${encodeURIComponent(String(tournamentId))}/resume-day`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
        }
      );
      const json = await readJson(res);
      const payload = apiData(json);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, payload?.message || 'Resume Tournament Day'));
        if (asArray(payload?.assignments).length > 0) {
          setResumeResult(payload);
          if (typeof onResumed === 'function') onResumed(payload, false);
        }
        return;
      }
      setResumeResult(payload);
      if (typeof onResumed === 'function') {
        onResumed(payload, true);
      }
    } catch {
      setErrorMsg('Network Error Starting Next Tournament Day');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinDialog
      id="td-resume-day-modal"
      open={open}
      disableEscape={submitting}
      onDismiss={submitting ? undefined : onClose}
      labelledBy="td-resume-day-modal-title"
      sheetClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="td-resume-day-modal-title" className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Play className="w-5 h-5 text-[#0C55C0]" aria-hidden="true" />
            Start Next Day &amp; Redraw Seats (Day {targetDay})
          </h2>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            {tournament?.name || 'Multi-Day Tournament'} | Balanced Cryptographic Seat Draw &amp; Print Station Sync
          </p>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={onClose}
          aria-label="Close Start Next Day Modal"
          className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      {resumeResult ? (
        <div className="space-y-3 text-xs" data-testid="resume-day-result-summary">
          <SatinPanel depth="inset" className="p-4 border border-[#1054AE] space-y-2">
            <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              {resumeResult.message || `Day ${resumeResult.day} Started`}
            </div>
            <div className="flex flex-wrap gap-3 text-[#BDD0E2]">
              <span>Players Seated: <strong className="text-[#F2F7FF]">{resumeResult.players_returned ?? 0}</strong></span>
              <span>Tables Used: <strong className="text-[#F2F7FF]">{asArray(resumeResult.tables_used).length}</strong></span>
              {resumeResult.print_job_id && (
                <span className="inline-flex items-center gap-1 text-[#F2F7FF]">
                  <Printer className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                  Print Job Queued
                </span>
              )}
            </div>
          </SatinPanel>

          {asArray(resumeResult.assignments).length > 0 && (
            <SatinPanel depth="inset" className="p-3 space-y-2 max-h-64 overflow-y-auto">
              <div className="font-bold text-[#F2F7FF]">Drawn Day {resumeResult.day} Seat Assignments</div>
              <div className="space-y-1.5">
                {asArray(resumeResult.assignments).map((a) => (
                  <div
                    key={a.entry_id || `${a.table_number}-${a.seat_number}`}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0A1829] border border-[#1E3A5F]"
                  >
                    <span className="font-semibold text-[#F2F7FF] truncate">{a.player_name || 'Player'}</span>
                    <span className="font-mono text-[#BDD0E2] shrink-0">
                      Table {a.table_number} Seat {a.seat_number} | {Number(a.chips || 0).toLocaleString()} Chips
                    </span>
                  </div>
                ))}
              </div>
            </SatinPanel>
          )}

          <div className="flex justify-end">
            <SatinButton
              variant="primary"
              size="sm"
              onClick={onClose}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              Done
            </SatinButton>
          </div>
        </div>
      ) : (
        <form onSubmit={handleStartNextDay} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <SatinPanel depth="row" className="p-3 space-y-1">
              <div className="text-[#BDD0E2]">Bagged Survivors</div>
              <div className="text-base font-bold text-[#F2F7FF]">{baggedCount.toLocaleString()}</div>
            </SatinPanel>

            <SatinPanel depth="row" className="p-3 space-y-1">
              <div className="text-[#BDD0E2]">Assigned Tables</div>
              <div className="text-base font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <LayoutGrid className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                {assignedTableCount}
              </div>
            </SatinPanel>

            <SatinPanel depth="row" className="p-3 space-y-1">
              <div className="text-[#BDD0E2]">Available Chairs</div>
              <div className="text-base font-bold text-[#F2F7FF]">
                {totalCapacity > 0 ? totalCapacity.toLocaleString() : (assignedTableCount * 9).toLocaleString()}
              </div>
            </SatinPanel>
          </div>

          {assignedTables.length > 0 && (
            <SatinPanel depth="inset" className="p-3 space-y-1.5">
              <div className="font-bold text-[#F2F7FF]">Assigned Table Redraw Pool Preview</div>
              <div className="flex flex-wrap gap-1.5">
                {assignedTables.map((tbl) => {
                  const perTable = assignedTables.length > 0
                    ? Math.ceil(baggedCount / assignedTables.length)
                    : 0;
                  const maxSeats = Math.min(12, Math.max(2, Number(tbl.max_seats) || 9));
                  return (
                    <span
                      key={tbl.table_number}
                      className="px-2.5 py-1 rounded-lg bg-[#102238] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
                    >
                      Table {tbl.table_number} (~{Math.min(maxSeats, perTable)} / {maxSeats} Seats)
                    </span>
                  );
                })}
              </div>
            </SatinPanel>
          )}

          {capacityInsufficient && (
            <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>
                {assignedTableCount < 1
                  ? 'Zero Tables Are Assigned. Bag-And-Tag Released Yesterday Tables Back To The Room; Assign Tables First.'
                  : `Assigned Tables Hold ${totalCapacity} Seats For ${baggedCount} Bagged Survivors. Assign More Tables Before Drawing.`}
              </span>
            </SatinPanel>
          )}

          {errorMsg && (
            <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </SatinPanel>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label htmlFor="resume-target-day" className="block font-semibold text-[#BDD0E2]">
                Target Tournament Day
              </label>
              <SatinInput
                id="resume-target-day"
                type="number"
                min={currentDay + 1}
                max={totalDays || 14}
                value={targetDay}
                onChange={(e) => setTargetDay(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 text-xs"
              />
            </div>

            <div className="space-y-1">
              <div className="font-semibold text-[#BDD0E2]">Print Station Queue</div>
              <div className="min-h-[44px] px-3 py-2 rounded-xl bg-[#0D192E] border border-[#1E3A5F] text-[#F2F7FF] flex items-center gap-2">
                <Printer className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                <span>Queues {baggedCount} Day {targetDay} Seat Cards Automatically</span>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="resume-bag-seals" className="font-semibold text-[#BDD0E2] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
              Scanned BAG1 Tamper-Seal Tokens (Optional, One Per Line)
            </label>
            <SatinTextarea
              id="resume-bag-seals"
              rows={2}
              value={bagSealText}
              onChange={(e) => setBagSealText(e.target.value)}
              placeholder="Scan BAG1.[entry_id].[hmac] Chip-Bag Seal Barcodes To Cryptographically Verify Unbagging..."
              className="w-full px-3 py-2 text-xs font-mono"
            />
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] cursor-pointer">
            <input
              type="checkbox"
              checked={confirmSeatSync}
              onChange={(e) => setConfirmSeatSync(e.target.checked)}
              data-testid="resume-day-confirm-checkbox"
              className="mt-0.5 w-5 h-5 accent-[#1054AE]"
            />
            <span className="text-[#F2F7FF] leading-relaxed">
              Confirm Balanced Cryptographic Seat Redraw Across Assigned Tables, Live Table Tablet Seat Sync, And Automatic Seat-Card Queuing To The Floor Print Station.
            </span>
          </label>

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <SatinButton
              variant="secondary"
              size="sm"
              disabled={submitting}
              onClick={onClose}
              className="min-h-[44px] px-4 text-xs font-semibold"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting || assignedTableCount < 1 || !confirmSeatSync}
              data-testid="resume-day-submit-btn"
              className="min-h-[44px] px-4 text-xs font-bold flex items-center gap-1.5"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Play className="w-4 h-4" aria-hidden="true" />}
              Start Next Day
            </SatinButton>
          </div>
        </form>
      )}
    </SatinDialog>
  );
}
