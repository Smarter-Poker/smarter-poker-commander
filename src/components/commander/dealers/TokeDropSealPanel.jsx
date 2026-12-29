/**
 * Serialized Toke Drop-Box Seal & Two-Person Count Panel (P6-19)
 *
 * Manages tamper-evident toke drop-box seal swaps and mandatory dual-custody
 * counts via /api/commander/dealers/toke-seals.
 * Uses #SMARTERDESIGN palette strictly (zero baby blue, zero yellow/amber,
 * zero light text on #EF4444, zero em-dashes, Title Case).
 */
import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, Lock, RefreshCw, AlertTriangle } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';

function formatUsd(val) {
  return `$${Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function TokeDropSealPanel({ venueId, currentStaffId = '' }) {
  const [seals, setSeals] = useState([]);
  const [totalCounted, setTotalCounted] = useState(0);
  const [fairness, setFairness] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  const [tableNumber, setTableNumber] = useState('');
  const [removedSeal, setRemovedSeal] = useState('');
  const [replacementSeal, setReplacementSeal] = useState('');
  const [countedAmount, setCountedAmount] = useState('');
  const [verifiedBy, setVerifiedBy] = useState('');
  const [status, setStatus] = useState('verified');
  const [notes, setNotes] = useState('');

  const loadSeals = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setLoadError('');
    try {
      const [sealRes, fairRes] = await Promise.all([
        commanderFetch(`/api/commander/dealers/toke-seals?venue_id=${encodeURIComponent(venueId)}&limit=50`),
        commanderFetch(`/api/commander/dealers/toke-fairness?venue_id=${encodeURIComponent(venueId)}`),
      ]);
      const sealJson = await readJson(sealRes);
      if (apiFailed(sealRes, sealJson)) {
        setLoadError(apiError(sealJson, 'Could Not Load Toke Drop-Box Seals'));
        return;
      }
      const sealData = apiData(sealJson);
      setSeals(asArray(sealData.seals));
      setTotalCounted(asNumber(sealData.total_counted_dollars, 0));

      const fairJson = await readJson(fairRes);
      if (!apiFailed(fairRes, fairJson)) {
        setFairness(apiData(fairJson));
      }
    } catch {
      setLoadError('Network Error Loading Toke Drop-Box Seals');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadSeals();
  }, [loadSeals]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    const cleanRemoved = removedSeal.trim();
    const cleanReplacement = replacementSeal.trim();
    const cleanVerifiedBy = verifiedBy.trim();

    if (!cleanRemoved || !cleanReplacement) {
      setFormError('Both Removed Seal Number And Replacement Seal Number Are Required');
      return;
    }
    if (cleanRemoved.toLowerCase() === cleanReplacement.toLowerCase()) {
      setFormError('Replacement Seal Number Must Differ From Removed Seal Number');
      return;
    }
    if (!cleanVerifiedBy) {
      setFormError('Second Verifier Staff ID Is Required For Dual Custody');
      return;
    }
    if (currentStaffId && cleanVerifiedBy.toLowerCase() === String(currentStaffId).trim().toLowerCase()) {
      setFormError('Dual Custody Required: Verifier Must Be A Different Staff Member');
      return;
    }

    setSubmitting(true);
    try {
      const res = await commanderFetch('/api/commander/dealers/toke-seals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          table_number: tableNumber ? Number(tableNumber) : null,
          removed_seal_number: cleanRemoved,
          replacement_seal_number: cleanReplacement,
          counted_amount_dollars: Number(countedAmount || 0),
          counted_by: currentStaffId || undefined,
          verified_by: cleanVerifiedBy,
          status,
          notes: notes.trim() || null,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setFormError(apiError(json, 'Could Not Record Toke Drop-Box Seal'));
        return;
      }
      setFormSuccess('Toke Drop-Box Seal Count Recorded');
      setTableNumber('');
      setRemovedSeal('');
      setReplacementSeal('');
      setCountedAmount('');
      setVerifiedBy('');
      setNotes('');
      await loadSeals();
    } catch {
      setFormError('Network Error Recording Toke Drop-Box Seal');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SatinPanel depth="raised" className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#445E77] pb-3">
        <div className="flex items-center gap-2">
          <Lock className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          <div>
            <h3 className="text-base font-bold text-[#F2F7FF]">
              Serialized Toke Drop-Box Seals
            </h3>
            <p className="text-xs text-[#BDD0E2]">
              Two-Person Dual-Custody Count &amp; Seal Chain Of Custody
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs font-bold text-[#F2F7FF]">
            Total Logged: {formatUsd(totalCounted)}
          </span>
          <SatinButton variant="secondary" size="sm" onClick={loadSeals} disabled={loading} className="min-h-[44px] px-3 py-2 text-xs font-semibold flex items-center gap-1">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </SatinButton>
        </div>
      </div>

      {fairness && (
        <div
          data-testid="shift-toke-split-summary"
          className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold uppercase tracking-wider text-[#F2F7FF]">
              Shift Toke Split
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[#BDD0E2]">
              <span>
                Verified Pool: <strong className="text-[#F2F7FF] font-mono">{formatUsd(fairness.verified_pool_dollars)}</strong>
              </span>
              <span>
                Total Downs: <strong className="text-[#F2F7FF] font-mono">{asNumber(fairness.total_downs, 0)}</strong>
              </span>
              <span>
                Fairness Index: <strong className="text-[#F2F7FF] font-mono">{asNumber(fairness.fairness_variance_index, 0).toFixed(2)}</strong>
              </span>
            </div>
          </div>
          {asArray(fairness.dealers).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {asArray(fairness.dealers).slice(0, 8).map((d) => (
                <div
                  key={d.dealer_id}
                  className="bg-[#040D18] border border-[#445E77] rounded-lg px-2.5 py-1.5 text-xs text-[#F2F7FF]"
                >
                  <span className="font-bold">{d.dealer_name}</span>
                  <span className="text-[#BDD0E2] ml-1.5">
                    {asNumber(d.total_downs, 0)} Downs ({asNumber(d.high_stakes_downs, 0)} High) · <strong className="text-[#F2F7FF] font-mono">{formatUsd(d.payout_dollars)}</strong>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <div>
            <label htmlFor="toke-seal-table" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Table Number (Optional)
            </label>
            <input
              id="toke-seal-table"
              type="number"
              min="1"
              max="999"
              value={tableNumber}
              onChange={(e) => setTableNumber(e.target.value)}
              placeholder="e.g. 4"
              aria-label="Table Number"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="toke-seal-removed" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Removed Seal Number
            </label>
            <input
              id="toke-seal-removed"
              type="text"
              required
              value={removedSeal}
              onChange={(e) => setRemovedSeal(e.target.value)}
              placeholder="SEAL-OLD-001"
              aria-label="Removed Seal Number"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="toke-seal-replacement" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Replacement Seal Number
            </label>
            <input
              id="toke-seal-replacement"
              type="text"
              required
              value={replacementSeal}
              onChange={(e) => setReplacementSeal(e.target.value)}
              placeholder="SEAL-NEW-002"
              aria-label="Replacement Seal Number"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="toke-seal-amount" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Counted Amount ($)
            </label>
            <input
              id="toke-seal-amount"
              type="number"
              min="0"
              step="0.01"
              required
              value={countedAmount}
              onChange={(e) => setCountedAmount(e.target.value)}
              placeholder="0.00"
              aria-label="Counted Amount Dollars"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="toke-seal-verifier" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Second Verifier Staff ID (Dual Custody)
            </label>
            <input
              id="toke-seal-verifier"
              type="text"
              required
              value={verifiedBy}
              onChange={(e) => setVerifiedBy(e.target.value)}
              placeholder="Verifier Staff UUID"
              aria-label="Second Verifier Staff ID"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label htmlFor="toke-seal-status" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
              Verification Status
            </label>
            <select
              id="toke-seal-status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Verification Status"
              className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
            >
              <option value="verified">Verified</option>
              <option value="disputed">Disputed</option>
              <option value="settled">Settled</option>
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="toke-seal-notes" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
            Count Notes (Optional)
          </label>
          <input
            id="toke-seal-notes"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Shift Note Or Discrepancy Context"
            aria-label="Count Notes"
            className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm text-[#F2F7FF] outline-none focus:border-[#1054AE]"
          />
        </div>

        {formError && (
          <div role="alert" className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}
        {formSuccess && (
          <div className="flex items-center gap-2 text-xs font-bold text-[#F2F7FF]">
            <ShieldCheck className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
            <span>{formSuccess}</span>
          </div>
        )}

        <div className="flex justify-end">
          <SatinButton type="submit" variant="primary" size="md" disabled={submitting} className="min-h-[44px] px-4 py-2 text-xs font-bold">
            {submitting ? 'Recording Seal...' : 'Record Dual-Custody Seal'}
          </SatinButton>
        </div>
      </form>

      {loadError ? (
        <div role="alert" className="text-xs font-bold text-[#EF4444] py-2">
          {loadError}
        </div>
      ) : seals.length === 0 ? (
        <p className="text-xs text-[#BDD0E2] py-2">
          No Toke Drop-Box Seals Recorded Yet For This Venue.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-[#F2F7FF]">
            <thead className="border-b border-[#445E77] text-[#BDD0E2] uppercase">
              <tr>
                <th className="py-2 pr-3">Date</th>
                <th className="py-2 pr-3">Table</th>
                <th className="py-2 pr-3">Removed Seal</th>
                <th className="py-2 pr-3">Replacement Seal</th>
                <th className="py-2 pr-3">Amount</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1B3753]">
              {seals.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3">{row.business_date}</td>
                  <td className="py-2 pr-3">{row.table_number ?? 'Room'}</td>
                  <td className="py-2 pr-3 font-mono">{row.removed_seal_number}</td>
                  <td className="py-2 pr-3 font-mono">{row.replacement_seal_number}</td>
                  <td className="py-2 pr-3 font-bold">{formatUsd(row.counted_amount_dollars)}</td>
                  <td className="py-2 uppercase font-semibold">{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SatinPanel>
  );
}
