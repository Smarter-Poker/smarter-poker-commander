/**
 * Abandoned Table-Chip Seal-Bag & Lost-Property Custody Registry Panel
 * (Phase 3 - Item #25 / P4-04)
 *
 * Wired to GET/POST `/api/commander/custody/abandoned-chip-bags`:
 *  - `seal_bag`: dual-staff witness picker, penny-exact denomination breakdown conservation check, 90-day dormancy window
 *  - `claim_bag`: government photo ID verification & patron release
 *  - `mark_escheated`: manager-gated >90-day statutory dormancy escheatment
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ShieldCheck,
  PlusCircle,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Package,
} from 'lucide-react';
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import { computeDenominationBreakdownCents } from '../../../lib/commander/abandonedChipCustody';

const SEAL_DENOMS = [1, 5, 25, 100, 500, 1000];

const ITEM_TYPE_OPTIONS = [
  { id: 'abandoned_chips', label: 'Abandoned Table Chips' },
  { id: 'left_property', label: 'Left Property Only' },
  { id: 'mixed_chips_and_property', label: 'Chips & Left Property' },
];

function fmtCentsUsd(cents) {
  const n = asNumber(cents, 0) / 100;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function AbandonedChipBagsPanel({ venueId }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Seal Bag Form State
  const [showSealForm, setShowSealForm] = useState(false);
  const [sealBagNumber, setSealBagNumber] = useState('');
  const [itemType, setItemType] = useState('abandoned_chips');
  const [tableNumber, setTableNumber] = useState('');
  const [seatNumber, setSeatNumber] = useState('');
  const [patronName, setPatronName] = useState('');
  const [propertyDesc, setPropertyDesc] = useState('');
  const [witnessStaffId, setWitnessStaffId] = useState('');
  const [witnessOptions, setWitnessOptions] = useState([]);
  const [denomCounts, setDenomCounts] = useState({});
  const [declaredDollars, setDeclaredDollars] = useState('');

  // Claim / Escheat Bag Selection State
  const [activeBag, setActiveBag] = useState(null);
  const [govIdVerified, setGovIdVerified] = useState(false);
  const [claimPatronName, setClaimPatronName] = useState('');
  const [claimNotes, setClaimNotes] = useState('');

  const currentStaff = getStaffData();
  const currentStaffId = String(currentStaff?.id || '');
  const isManager = hasRole(currentStaff, MANAGER_ROLES);

  const loadBags = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/custody/abandoned-chip-bags?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Abandoned Chip Seal-Bag Custody'));
        return;
      }
      setData(asObject(apiData(json)));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load Abandoned Chip Seal-Bag Registry');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId]);

  const loadWitnessStaff = useCallback(async (signal = undefined) => {
    if (!venueId || String(venueId) === 'practice') return;
    try {
      const res = await commanderFetch(
        `/api/commander/staff?venue_id=${encodeURIComponent(venueId)}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted || apiFailed(res, json)) return;
      const payload = apiData(json);
      const list = Array.isArray(json?.data)
        ? json.data
        : asArray(payload.staff).length > 0
          ? asArray(payload.staff)
          : asArray(json?.staff);
      setWitnessOptions(
        list.filter((s) => s && s.id && s.is_active !== false && String(s.id) !== currentStaffId)
      );
    } catch {
      // Direct witness UUID fallback remains available
    }
  }, [venueId, currentStaffId]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadBags(ctrl.signal);
    loadWitnessStaff(ctrl.signal);
    return () => ctrl.abort();
  }, [loadBags, loadWitnessStaff]);

  const denomComputation = useMemo(() => {
    const map = {};
    for (const d of SEAL_DENOMS) {
      const cnt = Math.max(0, Math.trunc(Number(denomCounts[d]) || 0));
      if (cnt > 0) map[String(d)] = cnt;
    }
    return computeDenominationBreakdownCents(map);
  }, [denomCounts]);

  const hasChips = itemType === 'abandoned_chips' || itemType === 'mixed_chips_and_property';
  const computedCents = denomComputation.total_cents;
  const explicitDeclaredCents = declaredDollars.trim() !== ''
    ? Math.max(0, Math.round((Number(declaredDollars) || 0) * 100))
    : computedCents;
  const denomMismatch = hasChips
    && declaredDollars.trim() !== ''
    && Object.keys(denomComputation.normalized).length > 0
    && explicitDeclaredCents !== computedCents;

  const handleSealBag = async (e) => {
    e.preventDefault();
    if (busyAction) return;
    if (!sealBagNumber.trim()) {
      setErrorMsg('Enter A Tamper-Evident Seal Bag Number');
      return;
    }
    if (!witnessStaffId.trim()) {
      setErrorMsg('Select Or Enter A Distinct 2nd Witness Staff Member');
      return;
    }
    if (denomMismatch) {
      setErrorMsg('Denomination Breakdown Total Must Match Declared Bag Value');
      return;
    }

    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/custody/abandoned-chip-bags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'seal_bag',
          seal_bag_number: sealBagNumber.trim().toUpperCase(),
          item_type: itemType,
          table_number: tableNumber ? Number(tableNumber) : undefined,
          seat_number: seatNumber ? Number(seatNumber) : undefined,
          patron_name: patronName.trim() || undefined,
          property_description: propertyDesc.trim() || undefined,
          witness_staff_id: witnessStaffId.trim(),
          amount_cents: hasChips ? explicitDeclaredCents : 0,
          denomination_breakdown: hasChips ? denomComputation.normalized : {},
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Seal Abandoned Chip Bag'));
        return;
      }
      setStatusMsg(`Sealed Custody Bag ${sealBagNumber.trim().toUpperCase()} Into Vault`);
      setSealBagNumber('');
      setTableNumber('');
      setSeatNumber('');
      setPatronName('');
      setPropertyDesc('');
      setWitnessStaffId('');
      setDenomCounts({});
      setDeclaredDollars('');
      setShowSealForm(false);
      await loadBags();
    } catch {
      setErrorMsg('Network Error Sealing Abandoned Chip Bag');
    } finally {
      setBusyAction(false);
    }
  };

  const handleBagTransition = async (payload, okText) => {
    if (busyAction) return;
    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/custody/abandoned-chip-bags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, ...payload }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Custody Bag Update'));
        return;
      }
      setStatusMsg(okText);
      setActiveBag(null);
      setGovIdVerified(false);
      setClaimPatronName('');
      setClaimNotes('');
      await loadBags();
    } catch {
      setErrorMsg('Network Error Updating Custody Seal Bag');
    } finally {
      setBusyAction(false);
    }
  };

  const summary = asObject(data?.summary);
  const allBags = asArray(data?.bags);
  const visibleBags = allBags.filter((b) => {
    if (statusFilter === 'sealed') return b.status === 'sealed_in_vault';
    if (statusFilter === 'dormant') return Boolean(b.is_dormant_eligible);
    if (statusFilter === 'claimed') return b.status === 'claimed_by_patron';
    if (statusFilter === 'escheated') return b.status === 'escheated_expired';
    return true;
  });

  return (
    <SatinPanel depth="raised" data-testid="abandoned-chip-bags-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Package className="w-4 h-4 text-[#0C55C0]" />
            Abandoned Table-Chip Seal-Bag &amp; Lost-Property Custody ({asNumber(summary.total_bags, allBags.length)})
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Tamper-Evident Dual-Witness Vault Sealing, Denomination Conservation, Patron Photo ID Release, And 90-Day Dormancy Escheatment.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setShowSealForm((v) => !v)}
            data-testid="abandoned-bag-toggle-seal-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <PlusCircle className="w-4 h-4" />
            {showSealForm ? 'Close Seal Form' : 'Seal Custody Bag'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadBags()}
            disabled={loading}
            aria-label="Refresh Custody Seal Bags"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} />
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">Sealed In Vault</div>
          <div className="text-lg font-bold text-[#F2F7FF]">{asNumber(summary.sealed_in_vault_count, 0)}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">Vault Held Value</div>
          <div className="text-lg font-bold text-[#F2F7FF]">{fmtCentsUsd(summary.sealed_total_cents)}</div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">&gt;90d Escheat Ready</div>
          <div className={`text-lg font-bold ${asNumber(summary.dormant_eligible_count, 0) > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {asNumber(summary.dormant_eligible_count, 0)}
          </div>
        </SatinPanel>
        <SatinPanel depth="inset" className="p-2.5">
          <div className="text-[#BDD0E2]">Claimed / Escheated</div>
          <div className="text-lg font-bold text-[#F2F7FF]">
            {asNumber(summary.claimed_count, 0)} / {asNumber(summary.escheated_count, 0)}
          </div>
        </SatinPanel>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Custody Bag Status Filter">
        {[
          { id: 'all', label: 'All Bags' },
          { id: 'sealed', label: 'Sealed In Vault' },
          { id: 'dormant', label: '>90d Dormant' },
          { id: 'claimed', label: 'Claimed' },
          { id: 'escheated', label: 'Escheated' },
        ].map((f) => (
          <SatinChip
            key={f.id}
            selected={statusFilter === f.id}
            onClick={() => setStatusFilter(f.id)}
            className="min-h-[44px] px-3 text-xs font-semibold"
          >
            {f.label}
          </SatinChip>
        ))}
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}
      {statusMsg && (
        <SatinPanel depth="inset" className="p-2.5 border border-[#0C55C0] text-xs text-[#F2F7FF] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" />
          <span>{statusMsg}</span>
        </SatinPanel>
      )}

      {showSealForm && (
        <form onSubmit={handleSealBag} className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3 text-xs">
          <div className="font-bold text-[#F2F7FF]">Seal Abandoned Table Chips Or Left Property (Dual-Witness Required)</div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={sealBagNumber}
              onChange={(e) => setSealBagNumber(e.target.value)}
              placeholder="Seal Bag # (e.g. SEAL-9042)"
              aria-label="Seal Bag Number"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
            />
            <select
              value={itemType}
              onChange={(e) => setItemType(e.target.value)}
              aria-label="Custody Item Type"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            >
              {ITEM_TYPE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>
            <input
              type="text"
              value={patronName}
              onChange={(e) => setPatronName(e.target.value)}
              placeholder="Known Patron Name (Optional)"
              aria-label="Known Patron Name"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="number"
              min="1"
              value={tableNumber}
              onChange={(e) => setTableNumber(e.target.value)}
              placeholder="Table # (Optional)"
              aria-label="Origin Table Number"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
            <input
              type="number"
              min="1"
              max="12"
              value={seatNumber}
              onChange={(e) => setSeatNumber(e.target.value)}
              placeholder="Seat # (Optional)"
              aria-label="Origin Seat Number"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
            <input
              type="text"
              value={propertyDesc}
              onChange={(e) => setPropertyDesc(e.target.value)}
              placeholder="Property / Bag Description"
              aria-label="Property Or Bag Description"
              className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
            />
          </div>

          {hasChips && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#BDD0E2]">Chip Denomination Breakdown</span>
                <span className={`font-bold ${denomMismatch ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                  Counted Total: {fmtCentsUsd(computedCents)}
                  {denomMismatch ? ` (Declared ${fmtCentsUsd(explicitDeclaredCents)} Mismatch)` : ''}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                {SEAL_DENOMS.map((d) => (
                  <label key={d} className="space-y-1">
                    <span className="text-[#BDD0E2] font-semibold">${d} Chips</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={denomCounts[d] ?? ''}
                      onChange={(e) =>
                        setDenomCounts((prev) => ({
                          ...prev,
                          [d]: e.target.value,
                        }))
                      }
                      placeholder="0"
                      aria-label={`$${d} Chip Count`}
                      className="w-full px-2.5 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
                    />
                  </label>
                ))}
              </div>
              <input
                type="number"
                min="0"
                step="0.01"
                value={declaredDollars}
                onChange={(e) => setDeclaredDollars(e.target.value)}
                placeholder="Optional Cross-Check Declared Total ($) - Leave Blank To Use Denomination Sum"
                aria-label="Declared Seal Total Dollars"
                className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {witnessOptions.length > 0 && (
              <select
                value={witnessOptions.some((w) => String(w.id) === witnessStaffId) ? witnessStaffId : ''}
                onChange={(e) => setWitnessStaffId(e.target.value)}
                aria-label="Pick Witness Staff Member"
                className="min-h-[44px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
              >
                <option value="">Select 2nd Witness From Active Venue Staff...</option>
                {witnessOptions.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.display_name || w.name || 'Staff'} ({String(w.role || 'staff').toUpperCase()})
                  </option>
                ))}
              </select>
            )}
            <input
              type="text"
              value={witnessStaffId}
              onChange={(e) => setWitnessStaffId(e.target.value)}
              placeholder="Or Enter 2nd Witness Staff UUID..."
              aria-label="Witness Staff UUID For Seal Bag"
              className="flex-1 min-w-[200px] px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF] font-mono"
            />
          </div>

          <div className="flex justify-end gap-2">
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setShowSealForm(false)}
              className="min-h-[44px] px-3 text-xs"
            >
              Cancel
            </SatinButton>
            <SatinButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={busyAction || denomMismatch}
              className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
            >
              {busyAction ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Confirm Dual-Witness Vault Seal
            </SatinButton>
          </div>
        </form>
      )}

      {visibleBags.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
          Zero Abandoned Chip Seal Bags Match The Selected View.
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {visibleBags.map((b) => (
            <SatinPanel key={b.id} depth="row" className="p-3 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-[#F2F7FF] font-mono">{b.seal_bag_number}</span>
                  <span className="text-[#BDD0E2] ml-2">
                    {fmtCentsUsd(b.amount_cents)}
                    {b.table_number ? ` · Table #${b.table_number}${b.seat_number ? ` Seat ${b.seat_number}` : ''}` : ''}
                    {b.patron_name ? ` · ${b.patron_name}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded font-semibold uppercase ${
                      b.is_dormant_eligible
                        ? 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                        : b.status === 'sealed_in_vault'
                          ? 'bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]'
                          : 'bg-[#040D18] border border-[#1E3A5F] text-[#BDD0E2]'
                    }`}
                  >
                    {b.is_dormant_eligible ? '>90d Dormant Ready' : String(b.status || '').replace(/_/g, ' ')}
                  </span>
                  {b.status === 'sealed_in_vault' && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setActiveBag(activeBag?.id === b.id ? null : b);
                        setGovIdVerified(false);
                        setClaimPatronName(b.patron_name || '');
                        setClaimNotes('');
                      }}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      {activeBag?.id === b.id ? 'Close' : 'Claim / Escheat'}
                    </SatinButton>
                  )}
                </div>
              </div>
              <div className="text-[#BDD0E2]">
                Sealed By {b.sealed_by_name || 'Staff'} · Witness {b.witness_name || 'Cage Witness'}
                {b.property_description ? ` · ${b.property_description}` : ''}
              </div>

              {activeBag?.id === b.id && b.status === 'sealed_in_vault' && (
                <SatinPanel depth="inset" className="p-3 space-y-2.5 border border-[#0C55C0]">
                  <div className="font-bold text-[#F2F7FF]">Release Or Escheat Seal Bag {b.seal_bag_number}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={claimPatronName}
                      onChange={(e) => setClaimPatronName(e.target.value)}
                      placeholder="Claiming Patron Full Name"
                      aria-label="Claiming Patron Full Name"
                      className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
                    />
                    <input
                      type="text"
                      value={claimNotes}
                      onChange={(e) => setClaimNotes(e.target.value)}
                      placeholder="Government Photo ID / Release Notes"
                      aria-label="Claim Verification Notes"
                      className="px-3 py-2 rounded-lg bg-[#040D18] border border-[#1E3A5F] text-[#F2F7FF]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SatinButton
                      variant={govIdVerified ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => setGovIdVerified((v) => !v)}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      Active Government Photo ID: {govIdVerified ? 'Verified' : 'Required'}
                    </SatinButton>
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={!govIdVerified || busyAction}
                      onClick={() =>
                        handleBagTransition(
                          {
                            action: 'claim_bag',
                            bag_id: b.id,
                            government_id_verified: govIdVerified,
                            patron_name: claimPatronName.trim() || undefined,
                            claim_notes: claimNotes.trim() || undefined,
                          },
                          `Released Sealed Bag ${b.seal_bag_number} To Verified Patron`
                        )
                      }
                      className="min-h-[44px] px-4 text-xs font-semibold"
                    >
                      Release Claimed Bag
                    </SatinButton>
                    {isManager && (
                      <SatinButton
                        variant="danger"
                        size="sm"
                        disabled={!b.is_dormant_eligible || busyAction}
                        onClick={() =>
                          handleBagTransition(
                            {
                              action: 'mark_escheated',
                              bag_id: b.id,
                              claim_notes: claimNotes.trim() || '90-Day Statutory Dormancy Escheatment Completed',
                            },
                            `Marked Bag ${b.seal_bag_number} As Escheated`
                          )
                        }
                        className="min-h-[44px] px-3.5 text-xs font-semibold"
                      >
                        {b.is_dormant_eligible
                          ? 'Mark >90d Escheated'
                          : `Dormant In ${asNumber(b.days_until_dormant, 0)}d`}
                      </SatinButton>
                    )}
                  </div>
                </SatinPanel>
              )}
            </SatinPanel>
          ))}
        </div>
      )}
    </SatinPanel>
  );
}
