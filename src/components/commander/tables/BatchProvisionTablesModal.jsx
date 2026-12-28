/**
 * 1-Click Batch Table Provisioning Modal (Phase 5 - P5-08)
 *
 * Lazy-loaded via next/dynamic(..., { ssr: false }) from pages/commander/tables.js.
 * Calls POST /api/commander/tables/provision-tables ({ venue_id, count, max_seats }).
 */
import { useState, useMemo } from 'react';
import { Table2, Loader2, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiError, readJson } from '../../../lib/commander/apiShape';

const COUNT_PRESETS = [5, 10, 15, 20, 30, 50];
const MAX_SEATS_PRESETS = [6, 8, 9, 10];

export default function BatchProvisionTablesModal({
  open = true,
  venueId,
  existingTables = [],
  onClose,
  onProvisioned,
  onToast,
}) {
  const existingNumbers = useMemo(() => {
    const set = new Set();
    for (const t of Array.isArray(existingTables) ? existingTables : []) {
      const n = Number(t?.table_number ?? t?.number);
      if (Number.isInteger(n) && n > 0) set.add(n);
    }
    return set;
  }, [existingTables]);

  const defaultTargetCount = Math.max(10, existingNumbers.size + 5);
  const [targetCount, setTargetCount] = useState(String(Math.min(200, defaultTargetCount)));
  const [maxSeats, setMaxSeats] = useState(9);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [resultSummary, setResultSummary] = useState(null);

  const parsedCount = Number.parseInt(targetCount, 10);
  const validCount = Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= 200;

  const missingToCreate = useMemo(() => {
    if (!validCount) return 0;
    let missing = 0;
    for (let i = 1; i <= parsedCount; i += 1) {
      if (!existingNumbers.has(i)) missing += 1;
    }
    return missing;
  }, [validCount, parsedCount, existingNumbers]);

  const handleProvision = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (!venueId || submitting) return;
    if (!validCount) {
      setErrorText('Target Table Count Must Be Between 1 And 200');
      return;
    }
    if (!Number.isInteger(maxSeats) || maxSeats < 2 || maxSeats > 10) {
      setErrorText('Max Seats Must Be Between 2 And 10');
      return;
    }
    setSubmitting(true);
    setErrorText('');
    setResultSummary(null);
    try {
      const res = await commanderFetch('/api/commander/tables/provision-tables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          count: parsedCount,
          max_seats: maxSeats,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        const msg = apiError(res, json, 'Could Not Provision Tables');
        setErrorText(msg);
        onToast?.({ type: 'error', text: msg });
        return;
      }
      const created = Number(json?.created || 0);
      const msg = json?.message || (created > 0 ? `Provisioned ${created} Tables` : 'All Requested Tables Already Exist');
      setResultSummary({ created, existing: Number(json?.existing || existingNumbers.size), message: msg });
      onToast?.({ type: 'success', text: msg });
      await onProvisioned?.({ created, total: parsedCount, maxSeats });
      if (created > 0) {
        onClose?.();
      }
    } catch {
      const msg = 'Network Error Provisioning Tables';
      setErrorText(msg);
      onToast?.({ type: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <SatinDialog
      id="batch-provision-tables"
      open={open}
      onDismiss={() => { if (!submitting) onClose?.(); }}
      labelledBy="batch-provision-tables-title"
      sheetClassName="w-full max-w-md p-5 space-y-4"
    >
      <form onSubmit={handleProvision} className="space-y-4" data-testid="batch-provision-tables-modal">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Table2 className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            <div>
              <h2 id="batch-provision-tables-title" className="text-base font-bold text-[#F2F7FF]">
                Batch Provision Tables
              </h2>
              <p className="text-xs text-[#BDD0E2]">
                Create Missing Tables 1 Through N In One Atomic Floor Setup Step
              </p>
            </div>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close Batch Provision Tables"
            className="min-h-[44px] min-w-[44px] p-2 justify-center"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </SatinButton>
        </div>

        <SatinPanel depth="inset" className="rounded-xl p-3.5 space-y-3">
          <div>
            <p className="text-xs font-semibold text-[#BDD0E2] mb-2">Quick Room Size Presets</p>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Room Table Count Presets">
              {COUNT_PRESETS.map((preset) => (
                <SatinChip
                  key={preset}
                  selected={parsedCount === preset}
                  onClick={() => { setTargetCount(String(preset)); setErrorText(''); }}
                  data-testid={`batch-provision-preset-${preset}`}
                  className="min-h-[44px] justify-center text-xs font-bold"
                >
                  {preset} Tables
                </SatinChip>
              ))}
            </div>
          </div>

          <label className="block text-xs font-semibold text-[#BDD0E2]">
            Target Room Table Count (1 To 200)
            <input
              type="number"
              min={1}
              max={200}
              inputMode="numeric"
              value={targetCount}
              onChange={(e) => { setTargetCount(e.target.value); setErrorText(''); }}
              data-testid="batch-provision-count-input"
              className="mt-1 w-full min-h-[44px] rounded-lg bg-[#040D18] border border-[#445E77] px-3 text-sm font-bold text-[#F2F7FF]"
            />
          </label>

          <div>
            <p className="text-xs font-semibold text-[#BDD0E2] mb-2">Seats Per New Table</p>
            <div className="grid grid-cols-4 gap-2" role="group" aria-label="Max Seats Per Table">
              {MAX_SEATS_PRESETS.map((seats) => (
                <SatinChip
                  key={seats}
                  selected={maxSeats === seats}
                  onClick={() => setMaxSeats(seats)}
                  data-testid={`batch-provision-seats-${seats}`}
                  className="min-h-[44px] justify-center text-xs font-bold"
                >
                  {seats}-Max
                </SatinChip>
              ))}
            </div>
          </div>
        </SatinPanel>

        <SatinPanel depth="inset" className="rounded-xl p-3 text-xs text-[#BDD0E2] flex items-center justify-between gap-2">
          <span>Existing Tables: <strong className="text-[#F2F7FF]">{existingNumbers.size}</strong></span>
          <span>New Tables To Create: <strong className="text-[#F2F7FF]">{missingToCreate}</strong></span>
        </SatinPanel>

        {errorText && (
          <div
            role="alert"
            className="rounded-lg px-3 py-2 bg-[#EF4444]/15 border border-[#EF4444]/50 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{errorText}</span>
          </div>
        )}

        {resultSummary && (
          <div
            role="status"
            className="rounded-lg px-3 py-2 bg-[#1054AE]/15 border border-[#1054AE]/50 text-xs font-semibold text-[#F2F7FF] flex items-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{resultSummary.message}</span>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <SatinButton
            variant="secondary"
            disabled={submitting}
            onClick={onClose}
            className="flex-1 min-h-[44px] justify-center text-sm font-semibold"
          >
            Cancel
          </SatinButton>
          <SatinButton
            variant="primary"
            type="submit"
            disabled={submitting || !validCount}
            data-testid="batch-provision-submit-btn"
            className="flex-1 min-h-[44px] justify-center gap-2 text-sm font-bold"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {submitting
              ? 'Provisioning...'
              : missingToCreate > 0
                ? `Provision ${missingToCreate} Tables`
                : 'Verify Room Tables'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
