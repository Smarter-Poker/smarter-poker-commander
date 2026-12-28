/**
 * Cashier Financial Holds Full Write, Offset & Dual-Custody Waive Console (P5-01)
 *
 * Mounted dynamically (`ssr: false`) inside `CageComplianceDrawer.jsx`
 * and `pages/commander/reports/loss-prevention.js`.
 *
 * Endpoints:
 *  - GET   /api/commander/cashier/financial-holds?venue_id=...&status=...
 *  - POST  /api/commander/cashier/financial-holds
 *  - PATCH /api/commander/cashier/financial-holds (dual-custody `approver_pin` required for `waived_dual_custody`)
 */
import { useState, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import {
  Lock,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
const DisputeEvidenceExportButton = dynamic(
  () => import('./DisputeEvidenceExportButton'),
  { ssr: false }
);
import { SatinPanel, SatinButton, SatinChip } from '../shared/Satin';
import { SatinInput, SatinSelect } from '../shared/SatinForms';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, apiError, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, MANAGER_ROLES } from '../../../lib/commander/roleGuard';
import {
  VALID_FINANCIAL_HOLD_TYPES,
  VALID_FINANCIAL_HOLD_RESOLUTIONS,
} from '../../../lib/commander/financialHolds';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIN_RE = /^\d{4,6}$/;

const HOLD_TYPE_LABELS = {
  overdue_marker: 'Overdue Marker',
  nsf_return: 'NSF / Returned ACH',
  chargeback: 'Card Chargeback',
  disputed_settlement: 'Disputed Settlement',
};

const RESOLUTION_LABELS = {
  settled: 'Settled In Full',
  offset_at_cage: 'Offset At Cashier Cage',
  waived_dual_custody: 'Waived (Dual Custody)',
};

const STATUS_FILTERS = [
  { id: 'active', label: 'Active Holds' },
  { id: 'all', label: 'All Holds' },
  { id: 'settled', label: 'Settled' },
  { id: 'offset_at_cage', label: 'Cage Offset' },
  { id: 'waived_dual_custody', label: 'Waived' },
];

function fmtCentsUsd(cents) {
  const n = asNumber(cents, 0) / 100;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtTimestamp(iso) {
  if (!iso) return 'Recorded';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Recorded' : d.toLocaleString('en-US');
}

export default function FinancialHoldsConsolePanel({
  venueId,
  selectedPlayer = null,
  onChanged = null,
}) {
  const [holds, setHolds] = useState([]);
  const [activeCount, setActiveCount] = useState(0);
  const [statusFilter, setStatusFilter] = useState('active');
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Place Hold Form State
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [holdType, setHoldType] = useState(VALID_FINANCIAL_HOLD_TYPES[0]);
  const [amountInput, setAmountInput] = useState('');
  const [memberIdInput, setMemberIdInput] = useState(
    selectedPlayer?.id && UUID_RE.test(String(selectedPlayer.id)) ? String(selectedPlayer.id) : ''
  );
  const [playerNameInput, setPlayerNameInput] = useState(selectedPlayer?.player_name || '');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [memberQuery, setMemberQuery] = useState('');
  const [memberResults, setMemberResults] = useState([]);
  const [memberSearching, setMemberSearching] = useState(false);

  // Row Resolution / Dual-Custody Waive State
  const [resolvingHoldId, setResolvingHoldId] = useState(null);
  const [resolutionChoice, setResolutionChoice] = useState(VALID_FINANCIAL_HOLD_RESOLUTIONS[0]);
  const [resolvedAmountInput, setResolvedAmountInput] = useState('');
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [approverPin, setApproverPin] = useState('');
  const [soloOwnerSelfApprove, setSoloOwnerSelfApprove] = useState(false);

  const staffData = getStaffData();
  const staffRole = String(staffData?.role || '').trim().toLowerCase();
  const isOwner = staffRole === 'owner';
  const canExportDisputePacket = hasRole(staffData, MANAGER_ROLES);

  useEffect(() => {
    if (selectedPlayer?.id && UUID_RE.test(String(selectedPlayer.id)) && !memberIdInput) {
      setMemberIdInput(String(selectedPlayer.id));
    }
    if (selectedPlayer?.player_name && !playerNameInput) {
      setPlayerNameInput(selectedPlayer.player_name);
    }
  }, [selectedPlayer?.id, selectedPlayer?.player_name, memberIdInput, playerNameInput]);

  const loadHolds = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        status: statusFilter,
      });
      const res = await commanderFetch(
        `/api/commander/cashier/financial-holds?${qs.toString()}`,
        signal ? { signal } : {}
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Cashier Financial Holds'));
        return;
      }
      const data = apiData(json);
      const list = asArray(data.holds);
      setHolds(list);
      setActiveCount(asNumber(data.active_count, list.filter((h) => h?.status === 'active').length));
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load Cashier Financial Holds');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, statusFilter]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadHolds(ctrl.signal);
    return () => ctrl.abort();
  }, [loadHolds]);

  const handleSearchMembers = async (e) => {
    e.preventDefault();
    const q = memberQuery.trim();
    if (!q || !venueId || memberSearching) return;
    setMemberSearching(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch(
        `/api/commander/members?venue_id=${encodeURIComponent(String(venueId))}&search=${encodeURIComponent(q)}&limit=6`
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Search Members'));
        return;
      }
      const payload = apiData(json);
      const list = Array.isArray(json?.data)
        ? json.data
        : asArray(payload.members).length > 0
          ? asArray(payload.members)
          : asArray(json?.members);
      setMemberResults(list.filter((m) => m && m.id));
    } catch {
      setErrorMsg('Network Error Searching Venue Members');
    } finally {
      setMemberSearching(false);
    }
  };

  const handlePlaceHold = async (e) => {
    e.preventDefault();
    if (busyAction || !venueId) return;

    const cleanMemberId = memberIdInput.trim();
    if (!UUID_RE.test(cleanMemberId)) {
      setErrorMsg('Select Or Enter A Valid Member UUID To Place A Financial Hold');
      return;
    }
    const parsedDollars = Number(amountInput);
    if (!Number.isFinite(parsedDollars) || parsedDollars < 0) {
      setErrorMsg('Enter A Valid Non-Negative Hold Dollar Amount');
      return;
    }
    const cleanReason = reasonInput.trim();
    if (!cleanReason) {
      setErrorMsg('Enter A Hold Reason Before Saving');
      return;
    }

    const reasonWithPatron = playerNameInput.trim()
      ? `${playerNameInput.trim()}: ${cleanReason}`.slice(0, 500)
      : cleanReason.slice(0, 500);
    const amountCents = Math.round(parsedDollars * 100);

    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/cashier/financial-holds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          hold_type: holdType,
          member_id: cleanMemberId,
          player_name: playerNameInput.trim() || undefined,
          amount: parsedDollars,
          amount_cents: amountCents,
          source_ref: referenceNumber.trim() || undefined,
          reference_number: referenceNumber.trim() || undefined,
          reason: reasonWithPatron,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Place Financial Hold'));
        return;
      }
      setStatusMsg(`Placed ${HOLD_TYPE_LABELS[holdType] || 'Financial Hold'} (${fmtCentsUsd(amountCents)})`);
      setAmountInput('');
      setReferenceNumber('');
      setReasonInput('');
      setShowCreateForm(false);
      await loadHolds();
      if (typeof onChanged === 'function') onChanged();
    } catch {
      setErrorMsg('Network Error Placing Cashier Financial Hold');
    } finally {
      setBusyAction(false);
    }
  };

  const openResolveRow = (hold) => {
    if (resolvingHoldId === hold.id) {
      setResolvingHoldId(null);
      return;
    }
    setResolvingHoldId(hold.id);
    setResolutionChoice('settled');
    setResolvedAmountInput(((asNumber(hold.amount_cents, 0)) / 100).toFixed(2));
    setResolutionNotes('');
    setApproverPin('');
    setSoloOwnerSelfApprove(false);
    setErrorMsg('');
  };

  const handleResolveHold = async (hold) => {
    if (busyAction || !hold?.id) return;

    const isWaive = resolutionChoice === 'waived_dual_custody';
    const cleanPin = approverPin.replace(/\D/g, '');
    if (isWaive && !PIN_RE.test(cleanPin) && !(isOwner && soloOwnerSelfApprove)) {
      setErrorMsg('Enter A 4-6 Digit Second Distinct Manager Or Owner PIN For Dual-Custody Waive');
      return;
    }
    if (isWaive && !resolutionNotes.trim()) {
      setErrorMsg('Enter Resolution Notes Explaining Why This Hold Is Waived');
      return;
    }

    const parsedResolved = resolvedAmountInput.trim() !== '' ? Number(resolvedAmountInput) : null;
    if (parsedResolved !== null && (!Number.isFinite(parsedResolved) || parsedResolved < 0)) {
      setErrorMsg('Enter A Valid Non-Negative Resolved Amount');
      return;
    }

    const noteParts = [];
    if (parsedResolved !== null) {
      noteParts.push(`Resolved Amount $${parsedResolved.toFixed(2)}`);
    }
    if (resolutionNotes.trim()) {
      noteParts.push(resolutionNotes.trim());
    }
    const composedNotes = noteParts.join(' - ').slice(0, 1000) || null;

    setBusyAction(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/cashier/financial-holds', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          hold_id: hold.id,
          status: resolutionChoice,
          resolved_amount: parsedResolved ?? undefined,
          resolution_notes: composedNotes,
          ...(isWaive && cleanPin ? { approver_pin: cleanPin } : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Resolve Financial Hold'));
        return;
      }
      setStatusMsg(`Financial Hold Marked As ${RESOLUTION_LABELS[resolutionChoice] || resolutionChoice}`);
      setResolvingHoldId(null);
      setApproverPin('');
      setResolutionNotes('');
      await loadHolds();
      if (typeof onChanged === 'function') onChanged();
    } catch {
      setErrorMsg('Network Error Updating Cashier Financial Hold');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <SatinPanel depth="raised" data-testid="financial-holds-console-panel" className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-[#F2F7FF] flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Cashier Financial Holds Console ({activeCount} Active)
          </h2>
          <p className="text-xs text-[#BDD0E2]">
            Place Overdue Marker, NSF Return, Chargeback, Or Disputed Settlement Holds, Offset Balances At The Cage, Or Waive Under Two-Person Supervisor Dual Custody.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setShowCreateForm((v) => !v)}
            data-testid="financial-holds-toggle-create-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <PlusCircle className="w-4 h-4" aria-hidden="true" />
            {showCreateForm ? 'Close Hold Form' : 'Place Financial Hold'}
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadHolds()}
            disabled={loading}
            aria-label="Refresh Financial Holds"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Financial Hold Status Filter">
        {STATUS_FILTERS.map((f) => (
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
        <SatinPanel depth="inset" role="alert" className="p-2.5 border border-[#EF4444] text-xs text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {statusMsg && (
        <SatinPanel depth="inset" role="status" className="p-2.5 border border-[#0C55C0] text-xs text-[#F2F7FF] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
          <span>{statusMsg}</span>
        </SatinPanel>
      )}

      {showCreateForm && (
        <div className="p-3.5 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-3 text-xs">
          <div className="font-bold text-[#F2F7FF]">Place New Cashier Financial Hold</div>

          <form onSubmit={handleSearchMembers} className="flex flex-wrap items-center gap-2">
            <SatinInput
              type="text"
              value={memberQuery}
              onChange={(e) => setMemberQuery(e.target.value)}
              placeholder="Search Venue Member By Name Or Card Number..."
              aria-label="Search Venue Member For Hold"
              className="flex-1 min-w-[200px] min-h-[44px] px-3 py-2 text-xs"
            />
            <SatinButton
              type="submit"
              variant="secondary"
              size="sm"
              disabled={!memberQuery.trim() || memberSearching}
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              {memberSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Search className="w-3.5 h-3.5" aria-hidden="true" />}
              Find Member
            </SatinButton>
          </form>

          {memberResults.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {memberResults.map((m) => {
                const fullName = `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.member_number || 'Member';
                return (
                  <SatinButton
                    key={m.id}
                    variant={memberIdInput === String(m.id) ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => {
                      setMemberIdInput(String(m.id));
                      setPlayerNameInput(fullName);
                    }}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center justify-between gap-2"
                  >
                    <span className="truncate">{fullName}</span>
                    {m.member_number && <span className="font-mono text-[#BDD0E2]">#{m.member_number}</span>}
                  </SatinButton>
                );
              })}
            </div>
          )}

          <form onSubmit={handlePlaceHold} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <SatinSelect
                value={holdType}
                onChange={(e) => setHoldType(e.target.value)}
                aria-label="Financial Hold Type"
                className="min-h-[44px] px-3 py-2 text-xs"
              >
                {VALID_FINANCIAL_HOLD_TYPES.map((ht) => (
                  <option key={ht} value={ht}>{HOLD_TYPE_LABELS[ht] || ht}</option>
                ))}
              </SatinSelect>

              <SatinInput
                type="number"
                min="0"
                step="0.01"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="Hold Amount ($)"
                aria-label="Hold Dollar Amount"
                className="min-h-[44px] px-3 py-2 text-xs"
              />

              <SatinInput
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Marker / ACH Reference #"
                aria-label="Hold Reference Number"
                className="min-h-[44px] px-3 py-2 text-xs font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <SatinInput
                type="text"
                value={memberIdInput}
                onChange={(e) => setMemberIdInput(e.target.value)}
                placeholder="Member UUID (Required)"
                aria-label="Hold Member UUID"
                className="min-h-[44px] px-3 py-2 text-xs font-mono"
              />
              <SatinInput
                type="text"
                value={playerNameInput}
                onChange={(e) => setPlayerNameInput(e.target.value)}
                placeholder="Patron Display Name (Optional)"
                aria-label="Patron Display Name"
                className="min-h-[44px] px-3 py-2 text-xs"
              />
            </div>

            <SatinInput
              type="text"
              value={reasonInput}
              onChange={(e) => setReasonInput(e.target.value)}
              placeholder="Hold Reason And Cage Notes (Required)"
              aria-label="Financial Hold Reason"
              maxLength={500}
              className="w-full min-h-[44px] px-3 py-2 text-xs"
            />

            <div className="flex justify-end gap-2">
              <SatinButton
                variant="ghost"
                size="sm"
                onClick={() => setShowCreateForm(false)}
                className="min-h-[44px] px-3 text-xs"
              >
                Cancel
              </SatinButton>
              <SatinButton
                type="submit"
                variant="primary"
                size="sm"
                disabled={busyAction}
                data-testid="financial-holds-submit-create-btn"
                className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
              >
                {busyAction ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Lock className="w-4 h-4" aria-hidden="true" />}
                Activate Financial Hold
              </SatinButton>
            </div>
          </form>
        </div>
      )}

      {loading && holds.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2] flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" aria-hidden="true" />
          <span>Loading Cashier Financial Holds...</span>
        </SatinPanel>
      ) : holds.length === 0 ? (
        <SatinPanel depth="inset" className="p-4 text-xs text-[#BDD0E2]">
          Zero Cashier Financial Holds Match The Selected Filter.
        </SatinPanel>
      ) : (
        <div className="space-y-2">
          {holds.map((hold) => {
            const isActive = hold.status === 'active';
            const isExpanded = resolvingHoldId === hold.id;
            const typeLabel = HOLD_TYPE_LABELS[hold.hold_type]
              || String(hold.hold_type || 'financial_hold').replace(/_/g, ' ');
            const statusLabel = isActive
              ? 'Active Hold'
              : (RESOLUTION_LABELS[hold.status] || String(hold.status || '').replace(/_/g, ' '));

            return (
              <SatinPanel key={hold.id} depth="row" className="p-3 space-y-2 text-xs" data-testid="financial-hold-row">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="font-bold text-[#F2F7FF]">
                      {typeLabel}
                      <span className={`ml-2 font-mono ${isActive ? 'text-[#EF4444]' : 'text-[#BDD0E2]'}`}>
                        {fmtCentsUsd(hold.amount_cents)}
                      </span>
                      {hold.source_ref && (
                        <span className="ml-2 font-mono text-[#BDD0E2]">Ref: {hold.source_ref}</span>
                      )}
                    </div>
                    <div className="text-[#BDD0E2]">
                      {hold.reason || 'Active Cage Hold'}
                    </div>
                    <div className="text-[#BDD0E2]">
                      Created {fmtTimestamp(hold.created_at)}
                      {hold.member_id ? ` · Member ${String(hold.member_id).slice(0, 8)}` : ''}
                      {hold.resolved_at ? ` · Resolved ${fmtTimestamp(hold.resolved_at)}` : ''}
                    </div>
                    {hold.resolution_notes && (
                      <div className="text-[#F2F7FF]">Resolution Notes: {hold.resolution_notes}</div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2.5 py-1 rounded font-semibold uppercase ${
                        isActive
                          ? 'bg-[#0D192E] border border-[#EF4444] text-[#EF4444]'
                          : 'bg-[#102238] border border-[#0C55C0] text-[#F2F7FF]'
                      }`}
                    >
                      {statusLabel}
                    </span>
                    {canExportDisputePacket && (
                      <DisputeEvidenceExportButton
                        venueId={venueId}
                        transactionId={hold.source_ref || ''}
                        holdLabel={typeLabel}
                      />
                    )}
                    {isActive && (
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={() => openResolveRow(hold)}
                        data-testid="financial-hold-open-resolve-btn"
                        className="min-h-[44px] px-3 text-xs font-semibold"
                      >
                        {isExpanded ? 'Close' : 'Resolve / Waive'}
                      </SatinButton>
                    )}
                  </div>
                </div>

                {isActive && isExpanded && (
                  <SatinPanel depth="inset" className="p-3 space-y-2.5 border border-[#0C55C0]">
                    <div className="font-bold text-[#F2F7FF]">Settle, Offset At Cage, Or Dual-Custody Waive Hold</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <SatinSelect
                        value={resolutionChoice}
                        onChange={(e) => setResolutionChoice(e.target.value)}
                        aria-label="Hold Resolution Type"
                        className="min-h-[44px] px-3 py-2 text-xs"
                      >
                        {VALID_FINANCIAL_HOLD_RESOLUTIONS.map((resKey) => (
                          <option key={resKey} value={resKey}>{RESOLUTION_LABELS[resKey] || resKey}</option>
                        ))}
                      </SatinSelect>

                      <SatinInput
                        type="number"
                        min="0"
                        step="0.01"
                        value={resolvedAmountInput}
                        onChange={(e) => setResolvedAmountInput(e.target.value)}
                        placeholder="Resolved Amount ($)"
                        aria-label="Resolved Dollar Amount"
                        className="min-h-[44px] px-3 py-2 text-xs"
                      />

                      <SatinInput
                        type="text"
                        value={resolutionNotes}
                        onChange={(e) => setResolutionNotes(e.target.value)}
                        placeholder={
                          resolutionChoice === 'waived_dual_custody'
                            ? 'Waive Justification Notes (Required)'
                            : 'Cage Offset Or Settlement Notes'
                        }
                        aria-label="Resolution Notes"
                        maxLength={800}
                        className="min-h-[44px] px-3 py-2 text-xs"
                      />
                    </div>

                    {resolutionChoice === 'waived_dual_custody' && (
                      <div className="p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F] space-y-2">
                        <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
                          Two-Person Supervisor Dual Custody Required To Waive Hold
                        </div>
                        <p className="text-[#BDD0E2]">
                          A Second Distinct Active Manager Or Owner Must Enter Their 4-6 Digit PIN To Co-Sign Waiving {fmtCentsUsd(hold.amount_cents)}.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <SatinInput
                            type="password"
                            inputMode="numeric"
                            maxLength={6}
                            value={approverPin}
                            onChange={(e) => setApproverPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="Second Supervisor 4-6 Digit PIN"
                            aria-label="Second Supervisor Dual Custody PIN"
                            data-testid="financial-hold-approver-pin-input"
                            className="flex-1 min-w-[200px] min-h-[44px] px-3 py-2 text-xs font-mono"
                          />
                          {isOwner && (
                            <SatinButton
                              variant={soloOwnerSelfApprove ? 'primary' : 'secondary'}
                              size="sm"
                              onClick={() => setSoloOwnerSelfApprove((v) => !v)}
                              className="min-h-[44px] px-3 text-xs font-semibold"
                            >
                              Solo-Owner Roster: {soloOwnerSelfApprove ? 'Enabled' : 'Off'}
                            </SatinButton>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex justify-end gap-2">
                      <SatinButton
                        variant="ghost"
                        size="sm"
                        onClick={() => setResolvingHoldId(null)}
                        className="min-h-[44px] px-3 text-xs"
                      >
                        Cancel
                      </SatinButton>
                      <SatinButton
                        variant={resolutionChoice === 'waived_dual_custody' ? 'danger' : 'primary'}
                        size="sm"
                        disabled={busyAction}
                        onClick={() => handleResolveHold(hold)}
                        data-testid="financial-hold-confirm-resolve-btn"
                        className="min-h-[44px] px-4 text-xs font-semibold flex items-center gap-1.5"
                      >
                        {busyAction ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}
                        {resolutionChoice === 'waived_dual_custody'
                          ? 'Verify Dual Custody & Waive Hold'
                          : 'Confirm Hold Resolution'}
                      </SatinButton>
                    </div>
                  </SatinPanel>
                )}
              </SatinPanel>
            );
          })}
        </div>
      )}
    </SatinPanel>
  );
}
