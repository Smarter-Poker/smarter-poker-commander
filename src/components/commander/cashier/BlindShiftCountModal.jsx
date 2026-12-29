/**
 * Blind Dual-Cashier Shift-Handoff Drawer Count & Variance Attestation Panel (P4-12)
 *
 * Lazy-loaded via `next/dynamic(..., { ssr: false })` inside `/commander/cashier`.
 * Never reads or displays live uncounted `expected_total_cents` before submission!
 * Enforces outgoing cashier !== incoming cashier separation of duties and requires
 * Manager Override PIN (or explicit flagged escalation) when blind variance !== 0.
 */
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { AlertTriangle, Calculator, CheckCircle2, Loader2, RefreshCw, ShieldCheck, Users, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { SatinInput, SatinSelect, SatinTextarea } from '../shared/SatinForms';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';

const ChipDenomMatrixModal = dynamic(() => import('./ChipDenomMatrixModal'), { ssr: false });

function fmtCentsUsd(cents) {
  const usd = asNumber(cents, 0) / 100;
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function BlindShiftCountModal({
  venueId,
  drawerOverview = null,
  onClose,
  onNotify,
  onSubmitted,
}) {
  const openDrawers = asArray(drawerOverview?.drawers).filter((d) => d.status !== 'closed');
  const [selectedDrawerId, setSelectedDrawerId] = useState(openDrawers[0]?.id || '');
  const [blindCashUsd, setBlindCashUsd] = useState('');
  const [blindChipsUsd, setBlindChipsUsd] = useState('0');
  const [incomingPin, setIncomingPin] = useState('');
  const [notes, setNotes] = useState('');
  const [showDenomMatrix, setShowDenomMatrix] = useState(false);
  const [denominationBreakdown, setDenominationBreakdown] = useState(null);

  const [variancePrompt, setVariancePrompt] = useState(false);
  const [managerPin, setManagerPin] = useState('');
  const [allowFlagged, setAllowFlagged] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [submittedRecord, setSubmittedRecord] = useState(null);

  const [history, setHistory] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const loadHistory = useCallback(async (signal) => {
    if (!venueId || String(venueId) === 'practice') {
      setLoadingHistory(false);
      return;
    }
    setLoadingHistory(true);
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/cashier/blind-shift-count?venue_id=${encodeURIComponent(venueId)}&limit=8`,
        opts,
      );
      const json = await readJson(res);
      if (!signal?.aborted && !apiFailed(res, json)) {
        setHistory(asArray(apiData(json).counts));
      }
    } catch {
      // non-fatal
    } finally {
      if (!signal?.aborted) setLoadingHistory(false);
    }
  }, [venueId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadHistory(ctrl.signal);
    return () => ctrl.abort();
  }, [loadHistory]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, submitting]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting || !venueId) return;

    const cashNum = Number(blindCashUsd);
    const chipsNum = Number(blindChipsUsd || 0);
    if (!Number.isFinite(cashNum) || cashNum < 0 || !Number.isFinite(chipsNum) || chipsNum < 0) {
      setErrorMsg('Enter Valid Non-Negative Blind Cash And Chip Totals');
      return;
    }
    if (!/^\d{4,6}$/.test(incomingPin.trim())) {
      setErrorMsg('Enter Incoming Cashier 4-6 Digit PIN');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const payload = {
        venue_id: venueId,
        ...(selectedDrawerId ? { drawer_id: selectedDrawerId } : {}),
        blind_cash_cents: Math.round((cashNum + Number.EPSILON) * 100),
        blind_chips_cents: Math.round((chipsNum + Number.EPSILON) * 100),
        incoming_pin: incomingPin.trim(),
        ...(denominationBreakdown ? { denomination_breakdown: denominationBreakdown } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(managerPin.trim() ? { manager_pin: managerPin.trim() } : {}),
        ...(allowFlagged ? { allow_flagged_escalation: true } : {}),
      };

      const res = await commanderFetch('/api/commander/cashier/blind-shift-count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await readJson(res);

      if (res.status === 409 && json?.error?.code === 'VARIANCE_MANAGER_OVERRIDE_REQUIRED') {
        setVariancePrompt(true);
        setErrorMsg('Blind Count Variance Detected. Recount, Enter Manager Override PIN, Or Escalate As Flagged.');
        return;
      }

      if (apiFailed(res, json)) {
        setErrorMsg(apiError(json, 'Unable To Record Blind Shift Count'));
        return;
      }

      const record = apiData(json);
      setSubmittedRecord(record);
      setVariancePrompt(false);
      setIncomingPin('');
      setManagerPin('');
      setDenominationBreakdown(null);
      broadcastChange('cashier');
      onNotify?.({
        type: 'success',
        text: `Blind Dual-Cashier Shift Count Attested (${String(record.status || 'attested').toUpperCase()})`,
      });
      loadHistory();
      onSubmitted?.();
    } catch {
      setErrorMsg('Network Error Recording Blind Dual-Cashier Shift Count');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinPanel
      as="section"
      depth="raised"
      aria-labelledby="blind-shift-count-heading"
      data-testid="blind-shift-count-modal"
      className="mt-4 rounded-2xl p-4 space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Users className="w-5 h-5 text-[#1054AE] shrink-0" aria-hidden="true" />
          <div>
            <h3 id="blind-shift-count-heading" className="text-sm font-extrabold text-[#F2F7FF]">
              Blind Dual-Cashier Shift-Handoff Count
            </h3>
            <p className="text-xs text-[#BDD0E2]">
              Expected Balance Remains Sealed Until Both Outgoing And Incoming Cashiers Sign Off
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadHistory()}
            disabled={loadingHistory || submitting}
            aria-label="Refresh Attested Shift Counts"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 ${loadingHistory ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close Blind Shift Count"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" role="alert" className="p-3 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {submittedRecord && (
        <SatinPanel
          depth="inset"
          role="status"
          data-testid="blind-shift-count-result"
          className="p-3.5 space-y-1.5 text-xs"
        >
          <div className="font-bold text-[#F2F7FF] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
            Shift Handoff Recorded · Status: {String(submittedRecord.status || 'attested').toUpperCase()}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[#BDD0E2]">
            <span>Blind Counted: <strong className="text-[#F2F7FF] font-mono">{fmtCentsUsd(submittedRecord.blind_total_cents)}</strong></span>
            <span>Expected Ledger: <strong className="text-[#F2F7FF] font-mono">{fmtCentsUsd(submittedRecord.expected_total_cents)}</strong></span>
            <span>Variance: <strong className="text-[#F2F7FF] font-mono">{fmtCentsUsd(submittedRecord.variance_cents)}</strong></span>
          </div>
          {submittedRecord.attestation_hash && (
            <div className="text-[#BDD0E2] font-mono truncate">
              SHA-256 Attestation: {String(submittedRecord.attestation_hash).slice(0, 24)}...
            </div>
          )}
        </SatinPanel>
      )}

      <form onSubmit={handleSubmit} className="space-y-3 text-xs">
        {openDrawers.length > 0 && (
          <div className="space-y-1">
            <label htmlFor="blind-shift-drawer-select" className="block font-bold text-[#BDD0E2]">
              Target Cage Drawer
            </label>
            <SatinSelect
              id="blind-shift-drawer-select"
              value={selectedDrawerId}
              onChange={(e) => setSelectedDrawerId(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2 text-xs"
            >
              <option value="">Main Room Cage Bank</option>
              {openDrawers.map((d) => (
                <option key={d.id} value={d.id}>
                  Drawer · {d.staff_name || 'Cashier'} ({String(d.status || 'open').toUpperCase()})
                </option>
              ))}
            </SatinSelect>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <SatinButton
            type="button"
            variant="secondary"
            size="sm"
            data-testid="open-chip-denom-matrix"
            onClick={() => setShowDenomMatrix(true)}
            className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1.5"
          >
            <Calculator className="w-4 h-4" aria-hidden="true" />
            Chip-Tray &amp; Bill Matrix
          </SatinButton>
          {denominationBreakdown && (
            <span className="text-xs font-semibold text-[#BDD0E2]" data-testid="denom-matrix-applied-badge">
              Denomination Breakdown Attached
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="blind-shift-cash-usd" className="block font-bold text-[#BDD0E2]">
              Blind Physical Cash ($)
            </label>
            <SatinInput
              id="blind-shift-cash-usd"
              type="number"
              min="0"
              step="0.01"
              value={blindCashUsd}
              onChange={(e) => {
                setBlindCashUsd(e.target.value);
                setDenominationBreakdown(null);
              }}
              placeholder="0.00"
              aria-label="Blind Physical Cash Dollars"
              className="w-full min-h-[44px] px-3 py-2 text-sm font-mono font-bold"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="blind-shift-chips-usd" className="block font-bold text-[#BDD0E2]">
              Blind Chip Racks ($)
            </label>
            <SatinInput
              id="blind-shift-chips-usd"
              type="number"
              min="0"
              step="0.01"
              value={blindChipsUsd}
              onChange={(e) => {
                setBlindChipsUsd(e.target.value);
                setDenominationBreakdown(null);
              }}
              placeholder="0.00"
              aria-label="Blind Chip Racks Dollars"
              className="w-full min-h-[44px] px-3 py-2 text-sm font-mono font-bold"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="blind-shift-incoming-pin" className="block font-bold text-[#BDD0E2]">
              Incoming Cashier PIN
            </label>
            <SatinInput
              id="blind-shift-incoming-pin"
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={incomingPin}
              onChange={(e) => setIncomingPin(e.target.value.replace(/\D/g, ''))}
              placeholder="4-6 Digit PIN"
              className="w-full min-h-[44px] px-3 py-2 text-sm font-mono"
            />
          </div>
        </div>

        {variancePrompt && (
          <SatinPanel depth="inset" className="p-3 space-y-2.5">
            <div className="font-bold text-[#F2F7FF]">
              Variance Resolution · Manager Co-Sign Or Flagged Escalation
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
              <div className="space-y-1">
                <label htmlFor="blind-shift-manager-pin" className="block font-bold text-[#BDD0E2]">
                  Manager Override PIN (Optional If Flagged)
                </label>
                <SatinInput
                  id="blind-shift-manager-pin"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={managerPin}
                  onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="Manager 4-6 Digit PIN"
                  className="w-full min-h-[44px] px-3 py-2 text-sm font-mono"
                />
              </div>
              <SatinChip
                selected={allowFlagged}
                tone="danger"
                onClick={() => setAllowFlagged((v) => !v)}
                className="min-h-[44px] px-3.5 py-2 text-xs font-bold"
              >
                {allowFlagged ? 'Flagged Escalation Enabled' : 'Escalate As Flagged Variance'}
              </SatinChip>
            </div>
          </SatinPanel>
        )}

        <div className="space-y-1">
          <label htmlFor="blind-shift-notes" className="block font-bold text-[#BDD0E2]">
            Handoff Notes (Optional)
          </label>
          <SatinTextarea
            id="blind-shift-notes"
            rows={2}
            maxLength={500}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Shift Handoff Or Variance Explanation"
            className="w-full px-3 py-2 text-xs"
          />
        </div>

        <SatinButton
          type="submit"
          variant="primary"
          size="md"
          disabled={submitting}
          data-testid="submit-blind-shift-count-btn"
          className="w-full min-h-[44px] px-4 py-2.5 text-xs font-bold flex items-center justify-center gap-2"
        >
          {submitting ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
          )}
          {submitting ? 'Verifying Dual-Cashier Attestation...' : 'Attest & Submit Blind Shift Count'}
        </SatinButton>
      </form>

      {history.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <div className="text-xs font-bold text-[#BDD0E2]">Recent Attested Shift Handoffs</div>
          <div className="space-y-1.5">
            {history.slice(0, 4).map((item) => (
              <SatinPanel
                key={item.id}
                depth="inset"
                className="p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <strong className="text-[#F2F7FF]">
                    {item.outgoing_staff_name || 'Outgoing'} To {item.incoming_staff_name || 'Incoming'}
                  </strong>
                  <span className="text-[#BDD0E2] ml-2">
                    {item.business_date} · {String(item.status || 'attested').toUpperCase()}
                  </span>
                </div>
                <div className="font-mono text-[#F2F7FF]">
                  Counted {fmtCentsUsd(item.blind_total_cents)} · Variance {fmtCentsUsd(item.variance_cents)}
                </div>
              </SatinPanel>
            ))}
          </div>
        </div>
      )}
      {showDenomMatrix && (
        <ChipDenomMatrixModal
          initialChips={denominationBreakdown?.chips || null}
          initialBills={denominationBreakdown?.bills || null}
          onApply={(matrix) => {
            setDenominationBreakdown({ chips: matrix.chips, bills: matrix.bills });
            setBlindCashUsd(Number(matrix.bills_total_dollars || 0).toFixed(2));
            setBlindChipsUsd(Number(matrix.chips_total_dollars || 0).toFixed(2));
            setShowDenomMatrix(false);
          }}
          onClose={() => setShowDenomMatrix(false)}
        />
      )}
    </SatinPanel>
  );
}
