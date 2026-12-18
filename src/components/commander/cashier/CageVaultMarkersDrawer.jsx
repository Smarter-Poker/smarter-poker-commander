/**
 * Cage Vault Chip Inventory, Drop-Box Reconciliation & VIP Player Markers Drawer
 * Lazy-loaded via next/dynamic({ ssr: false }) in pages/commander/cashier.js
 * and pages/commander/close-day.js.
 *
 * Tabs:
 *   1. Main Vault (Denomination Rack Inventory, Cash Bills & Bankroll Summary)
 *   2. Drop Reconciliation (Table Drop-Box Variance, Chip Delta & Manager PIN Sign-Off)
 *   3. Player Markers (VIP Credit Issuance, Manager PIN Controls, Ageing & Repayments)
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Vault, Scale, CreditCard, X, RefreshCw, ShieldCheck, AlertTriangle,
  CheckCircle2, Lock, Plus, Minus, Loader2, DollarSign, Clock, Save,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asObject, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import {
  CHIPS_PER_RACK,
  DEFAULT_VAULT_DENOMINATIONS,
  DEFAULT_DROP_TOLERANCE_USD,
  DEFAULT_MARKER_DUAL_SIGNOFF_USD,
  calculateVaultBalance,
  reconcileDropBox,
  evaluateMarkerRequest,
  computeMarkerAgeing,
} from '../../../lib/commander/cageVault';
import { extractErrorMessage, formatCurrency } from './cashierUtils';
import { UNCONFIRMED_SAME_NAME, cageMemberId, isNameOnlyRecord, markerExposure } from './cageMemberIdentity';
import { useDialogFocus } from '../shared/Satin';

const TABS = [
  { key: 'vault', label: 'Main Vault', Icon: Vault },
  { key: 'drop', label: 'Drop Reconciliation', Icon: Scale },
  { key: 'markers', label: 'Player Markers', Icon: CreditCard },
];

const PAYMENT_METHODS = [
  { key: 'cash', label: 'Cash' },
  { key: 'chips', label: 'Chips' },
  { key: 'wire', label: 'Wire' },
  { key: 'check', label: 'Check' },
];

const DENOM_RING_STYLE = {
  1: 'bg-[#FFFFFF] text-[#040D18] border-[#BDD0E2]',
  5: 'bg-[#2A0A0A] text-[#F87171] border-[#DC2626]',
  25: 'bg-[#132A42] text-[#F2F7FF] border-[#1054AE]',
  100: 'bg-[#000000] text-[#F2F7FF] border-[#7F97B0]',
  500: 'bg-[#07377E] text-[#F2F7FF] border-[#1054AE]',
  1000: 'bg-[#0D192E] text-[#F2F7FF] border-[#1054AE]',
  5000: 'bg-[#132A42] text-[#F2F7FF] border-[#1054AE]',
};

function getVarianceBadgeMeta(status, withinTolerance) {
  if (status === 'balanced') {
    return {
      label: 'Balanced',
      classes: 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  if (status === 'over') {
    return {
      label: withinTolerance ? 'Over (Within Tolerance)' : 'Over (Sign-Off Required)',
      classes: withinTolerance
        ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
        : 'bg-[#2A0A0A] text-[#F87171] border border-[#DC2626]/60',
    };
  }
  return {
    label: withinTolerance ? 'Short (Within Tolerance)' : 'Short (Sign-Off Required)',
    classes: withinTolerance
      ? 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
      : 'bg-[#2A0A0A] text-[#F87171] border border-[#DC2626]/60',
  };
}

function getMarkerStatusMeta(status) {
  if (String(status || '').toLowerCase() === 'paid') {
    return {
      label: 'Paid',
      classes: 'bg-[#0C55C0]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  return {
    label: 'Active',
    classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
  };
}

function buildEmptyChipCounts() {
  const counts = {};
  for (const d of DEFAULT_VAULT_DENOMINATIONS) {
    counts[String(d.denom)] = 0;
  }
  return counts;
}

export default function CageVaultMarkersDrawer({
  venueId,
  venueName = '',
  selectedPlayer = null,
  initialTab = 'vault',
  onClose,
  onNotify,
}) {
  const sheetRef = useDialogFocus({ onDismiss: onClose });
  const [activeTab, setActiveTab] = useState(
    TABS.some((t) => t.key === initialTab) ? initialTab : 'vault'
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState('');
  const [localToast, setLocalToast] = useState(null);

  // Main Vault State
  const [chipCounts, setChipCounts] = useState(buildEmptyChipCounts);
  const [cashBillsUsd, setCashBillsUsd] = useState('0');
  const [vaultNote, setVaultNote] = useState('');
  const [vaultMeta, setVaultMeta] = useState({ updated_at: null, updated_by: null });
  const [savingVault, setSavingVault] = useState(false);

  // Drop Reconciliation State
  const [dropReconciliations, setDropReconciliations] = useState([]);
  const [dropTableNumber, setDropTableNumber] = useState('');
  const [dropShiftLabel, setDropShiftLabel] = useState('Main Shift');
  const [expectedDrop, setExpectedDrop] = useState('');
  const [countedDrop, setCountedDrop] = useState('');
  const [tableOpeners, setTableOpeners] = useState('');
  const [tableClosers, setTableClosers] = useState('');
  const [fillsUsd, setFillsUsd] = useState('');
  const [creditsUsd, setCreditsUsd] = useState('');
  const [toleranceUsd, setToleranceUsd] = useState(String(DEFAULT_DROP_TOLERANCE_USD));
  const [dropNote, setDropNote] = useState('');
  const [dropManagerPin, setDropManagerPin] = useState('');
  const [savingDrop, setSavingDrop] = useState(false);

  // Player Markers State
  const [markers, setMarkers] = useState([]);
  const [markerFilter, setMarkerFilter] = useState('active');
  const [markerPlayerName, setMarkerPlayerName] = useState(selectedPlayer?.player_name || '');
  // The member this marker is for. Set only when the name in the field was put
  // there from the selected member; typing in the field clears it. A typed
  // name is never turned into a member by comparing it with anyone's name.
  const [markerMemberId, setMarkerMemberId] = useState(selectedPlayer?.player_name ? cageMemberId(selectedPlayer) : '');
  const [markerLimitUsd, setMarkerLimitUsd] = useState('5000');
  const [markerRequestUsd, setMarkerRequestUsd] = useState('');
  const [markerNote, setMarkerNote] = useState('');
  const [markerManagerPin, setMarkerManagerPin] = useState('');
  const [issuingMarker, setIssuingMarker] = useState(false);

  // Marker Repayment Inline State
  const [repayMarkerId, setRepayMarkerId] = useState('');
  const [repayAmount, setRepayAmount] = useState('');
  const [repayMethod, setRepayMethod] = useState('cash');
  const [repayNote, setRepayNote] = useState('');
  const [repayingId, setRepayingId] = useState('');
  const [repayIdentityConfirmed, setRepayIdentityConfirmed] = useState(false);

  const selectedMemberId = cageMemberId(selectedPlayer);
  useEffect(() => {
    if (selectedPlayer?.player_name && !markerPlayerName) {
      setMarkerPlayerName(selectedPlayer.player_name);
      setMarkerMemberId(selectedMemberId);
    }
  }, [selectedPlayer?.player_name, markerPlayerName, selectedMemberId]);

  // A different player was selected while the form still names the last one.
  useEffect(() => {
    setMarkerMemberId((current) => (current && current !== selectedMemberId ? '' : current));
  }, [selectedMemberId]);

  // The identity confirmation belongs to one repayment form, never the next.
  useEffect(() => { setRepayIdentityConfirmed(false); }, [repayMarkerId]);

  useEffect(() => {
    if (!localToast) return undefined;
    const t = setTimeout(() => setLocalToast(null), 4500);
    return () => clearTimeout(t);
  }, [localToast]);

  const notify = useCallback(
    (type, text) => {
      setLocalToast({ type, text });
      if (typeof onNotify === 'function') {
        onNotify({ type, text });
      }
    },
    [onNotify]
  );

  const applyServerSnapshot = useCallback((data) => {
    const vs = asObject(data.vault_state);
    if (vs && typeof vs === 'object') {
      const nextCounts = buildEmptyChipCounts();
      const rawCounts = asObject(vs.chip_counts);
      for (const d of DEFAULT_VAULT_DENOMINATIONS) {
        const key = String(d.denom);
        const qty = Number(rawCounts[key]);
        nextCounts[key] = Number.isFinite(qty) && qty >= 0 ? Math.round(qty) : 0;
      }
      setChipCounts(nextCounts);
      setCashBillsUsd(String(Number(vs.cash_bills_usd) || 0));
      setVaultNote(typeof vs.note === 'string' ? vs.note : '');
      setVaultMeta({
        updated_at: vs.updated_at || null,
        updated_by: vs.updated_by || null,
      });
    }
    if (Array.isArray(data.drop_reconciliations)) {
      setDropReconciliations(asArray(data.drop_reconciliations));
    }
    if (Array.isArray(data.player_markers)) {
      setMarkers(asArray(data.player_markers));
    }
  }, []);

  const loadSnapshot = useCallback(
    async (silent = false) => {
      if (!venueId) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      else setRefreshing(true);
      setErrorText('');
      try {
        const res = await commanderFetch(
          `/api/commander/cashier/vault-markers?venue_id=${encodeURIComponent(venueId)}`
        );
        const json = await readJson(res);
        if (apiFailed(res, json)) {
          setErrorText(extractErrorMessage(json, 'Failed To Load Vault And Markers'));
          return;
        }
        applyServerSnapshot(apiData(json));
      } catch (err) {
        console.warn('[CageVaultMarkersDrawer] Load error:', err);
        setErrorText('Network Error Loading Vault And Markers');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [venueId, applyServerSnapshot]
  );

  useEffect(() => {
    loadSnapshot(false);
  }, [loadSnapshot]);

  // Derived Live Calculations
  const markerAgeing = useMemo(() => computeMarkerAgeing(markers), [markers]);

  const liveVaultBalance = useMemo(
    () =>
      calculateVaultBalance({
        chipCounts,
        cashBillsUsd: Number(cashBillsUsd) || 0,
        markerReceivablesUsd: markerAgeing.totalOutstandingUsd,
      }),
    [chipCounts, cashBillsUsd, markerAgeing.totalOutstandingUsd]
  );

  const liveDropPreview = useMemo(
    () =>
      reconcileDropBox({
        expectedTableDropUsd: Number(expectedDrop) || 0,
        countedDropUsd: Number(countedDrop) || 0,
        tableOpenersUsd: Number(tableOpeners) || 0,
        tableClosersUsd: Number(tableClosers) || 0,
        fillsUsd: Number(fillsUsd) || 0,
        creditsUsd: Number(creditsUsd) || 0,
        toleranceUsd:
          toleranceUsd === '' ? DEFAULT_DROP_TOLERANCE_USD : Number(toleranceUsd),
      }),
    [expectedDrop, countedDrop, tableOpeners, tableClosers, fillsUsd, creditsUsd, toleranceUsd]
  );

  // By member id when the form is for the selected member; same-name markers
  // tied to no member are counted apart and shown as unconfirmed.
  const playerExposure = useMemo(
    () => markerExposure(markers, { memberId: markerMemberId, playerName: markerPlayerName }),
    [markers, markerMemberId, markerPlayerName]
  );
  const selectedPlayerOutstandingUsd = playerExposure.totalUsd;

  const liveMarkerEval = useMemo(
    () =>
      evaluateMarkerRequest({
        memberLimitUsd: Number(markerLimitUsd) || 0,
        currentOutstandingUsd: selectedPlayerOutstandingUsd,
        requestedAmountUsd: Number(markerRequestUsd) || 0,
        dualSignoffThresholdUsd: DEFAULT_MARKER_DUAL_SIGNOFF_USD,
      }),
    [markerLimitUsd, selectedPlayerOutstandingUsd, markerRequestUsd]
  );

  const visibleMarkers = useMemo(() => {
    if (markerFilter === 'all') return markers;
    return markers.filter(
      (m) => String(m.status || 'active').toLowerCase() === markerFilter
    );
  }, [markers, markerFilter]);

  // Vault Chip Handlers
  const updateDenomChips = (denom, nextValue) => {
    const parsed = Math.max(0, Math.round(Number(nextValue) || 0));
    setChipCounts((prev) => ({ ...prev, [String(denom)]: parsed }));
  };

  const adjustDenomRacks = (denom, deltaRacks) => {
    setChipCounts((prev) => {
      const current = Number(prev[String(denom)]) || 0;
      const next = Math.max(0, current + deltaRacks * CHIPS_PER_RACK);
      return { ...prev, [String(denom)]: next };
    });
  };

  // Action 1: Save Vault Snapshot
  const handleSaveVault = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (savingVault || !venueId) return;

    const parsedCash = Number(cashBillsUsd);
    if (!Number.isFinite(parsedCash) || parsedCash < 0) {
      notify('error', 'Enter A Valid Cash Bills Balance');
      return;
    }

    setSavingVault(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/vault-markers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_vault',
          venue_id: venueId,
          chip_counts: chipCounts,
          cash_bills_usd: parsedCash,
          note: vaultNote.trim() || undefined,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractErrorMessage(json, 'Failed To Save Vault Snapshot'));
        return;
      }
      applyServerSnapshot(apiData(json));
      broadcastChange('cashier');
      notify('success', 'Main Vault Snapshot Saved');
    } catch (err) {
      console.warn('[CageVaultMarkersDrawer] Save vault error:', err);
      notify('error', 'Network Error Saving Vault Snapshot');
    } finally {
      setSavingVault(false);
    }
  };

  // Action 2: Record Drop-Box Reconciliation
  const handleRecordDrop = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (savingDrop || !venueId) return;

    if (expectedDrop === '' || countedDrop === '') {
      notify('error', 'Enter Expected And Counted Drop Amounts');
      return;
    }

    if (liveDropPreview.requiresManagerSignoff && !dropManagerPin.trim()) {
      notify('error', 'Manager PIN Required For Variance Above Tolerance');
      return;
    }

    setSavingDrop(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/vault-markers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reconcile_drop',
          venue_id: venueId,
          table_number: dropTableNumber ? parseInt(dropTableNumber, 10) : null,
          shift_label: dropShiftLabel.trim() || 'Main Shift',
          expected_table_drop_usd: Number(expectedDrop) || 0,
          counted_drop_usd: Number(countedDrop) || 0,
          table_openers_usd: Number(tableOpeners) || 0,
          table_closers_usd: Number(tableClosers) || 0,
          fills_usd: Number(fillsUsd) || 0,
          credits_usd: Number(creditsUsd) || 0,
          tolerance_usd:
            toleranceUsd === '' ? DEFAULT_DROP_TOLERANCE_USD : Number(toleranceUsd),
          note: dropNote.trim() || undefined,
          ...(liveDropPreview.requiresManagerSignoff
            ? { manager_pin: dropManagerPin.trim() }
            : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractErrorMessage(json, 'Failed To Record Drop Reconciliation'));
        return;
      }
      applyServerSnapshot(apiData(json));
      setExpectedDrop('');
      setCountedDrop('');
      setTableOpeners('');
      setTableClosers('');
      setFillsUsd('');
      setCreditsUsd('');
      setDropNote('');
      setDropManagerPin('');
      broadcastChange('cashier');
      notify('success', 'Drop-Box Reconciliation Recorded');
    } catch (err) {
      console.warn('[CageVaultMarkersDrawer] Drop reconcile error:', err);
      notify('error', 'Network Error Recording Drop Reconciliation');
    } finally {
      setSavingDrop(false);
    }
  };

  // Action 3: Issue VIP Player Marker
  const handleIssueMarker = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (issuingMarker || !venueId) return;

    if (!markerPlayerName.trim()) {
      notify('error', 'Enter Player Name');
      return;
    }
    if (!liveMarkerEval.allowed) {
      notify(
        'error',
        liveMarkerEval.code === 'CREDIT_LIMIT_EXCEEDED'
          ? 'Marker Request Exceeds Player Credit Limit'
          : 'Enter A Valid Marker Amount'
      );
      return;
    }
    if (liveMarkerEval.requiresManagerPin && !markerManagerPin.trim()) {
      notify('error', 'Manager PIN Required For Marker At Or Above Threshold');
      return;
    }

    setIssuingMarker(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/vault-markers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'issue_marker',
          venue_id: venueId,
          member_id: markerMemberId || null,
          player_name: markerPlayerName.trim(),
          member_limit_usd: Number(markerLimitUsd) || 0,
          requested_amount_usd: Number(markerRequestUsd) || 0,
          note: markerNote.trim() || undefined,
          ...(liveMarkerEval.requiresManagerPin
            ? { manager_pin: markerManagerPin.trim() }
            : {}),
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractErrorMessage(json, 'Failed To Issue Player Marker'));
        return;
      }
      applyServerSnapshot(apiData(json));
      setMarkerRequestUsd('');
      setMarkerNote('');
      setMarkerManagerPin('');
      broadcastChange('cashier');
      notify('success', 'VIP Player Marker Issued');
    } catch (err) {
      console.warn('[CageVaultMarkersDrawer] Issue marker error:', err);
      notify('error', 'Network Error Issuing Player Marker');
    } finally {
      setIssuingMarker(false);
    }
  };

  // Action 4: Record Marker Repayment
  const handleRepayMarker = async (marker) => {
    if (!marker?.id || repayingId || !venueId) return;
    const parsed = Number(repayAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      notify('error', 'Enter A Valid Repayment Amount');
      return;
    }
    if (parsed > Number(marker.remaining_usd || 0)) {
      notify('error', 'Repayment Amount Exceeds Remaining Balance');
      return;
    }
    const nameOnly = isNameOnlyRecord(marker);
    if (nameOnly && !repayIdentityConfirmed) {
      notify('error', 'Confirm The Player\'s Identity Before Recording A Repayment');
      return;
    }

    setRepayingId(marker.id);
    try {
      const res = await commanderFetch('/api/commander/cashier/vault-markers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'repay_marker',
          venue_id: venueId,
          marker_id: marker.id,
          ...(nameOnly ? { identity_confirmed: true } : {}),
          amount_usd: parsed,
          payment_method: repayMethod,
          note: repayNote.trim() || undefined,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        notify('error', extractErrorMessage(json, 'Failed To Record Marker Repayment'));
        return;
      }
      applyServerSnapshot(apiData(json));
      setRepayMarkerId('');
      setRepayAmount('');
      setRepayNote('');
      broadcastChange('cashier');
      notify('success', 'Marker Repayment Recorded');
    } catch (err) {
      console.warn('[CageVaultMarkersDrawer] Repay marker error:', err);
      notify('error', 'Network Error Recording Marker Repayment');
    } finally {
      setRepayingId('');
    }
  };

  const dropBadge = getVarianceBadgeMeta(
    liveDropPreview.status,
    liveDropPreview.withinTolerance
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Cage Vault And Player Markers"
      onClick={onClose}
    >
      <div
        ref={sheetRef} tabIndex={-1}
        className="w-full max-w-2xl bg-[#040D18] border-l-2 border-[#445E77] h-full flex flex-col text-[#F2F7FF] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3.5 bg-[#0A1829] border-b border-[#445E77] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#0C55C0]/25 border border-[#1054AE]/50 flex items-center justify-center shrink-0">
              <Vault className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-[#F2F7FF] truncate">
                Cage Vault &amp; Player Markers
              </h2>
              <p className="text-xs text-[#BDD0E2] truncate">
                {venueName ? `${venueName} - ` : ''}Bankroll {formatCurrency(liveVaultBalance.totalCageBankrollUsd)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => loadSnapshot(true)}
              disabled={refreshing}
              aria-label="Refresh Vault And Markers"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] hover:border-[#1054AE] disabled:opacity-50"
            >
              <RefreshCw
                className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Vault And Markers Drawer"
              className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-[#FFFFFF]"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* 3-Tab Navigation */}
        <div className="px-4 py-2 bg-[#0A1829] border-b border-[#445E77] grid grid-cols-3 gap-2 shrink-0">
          {TABS.map(({ key, label, Icon }) => {
            const active = activeTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                aria-pressed={active}
                className={`px-3 py-2 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 transition-colors ${
                  active
                    ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2] hover:border-[#1054AE]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>

        {/* Local Toast */}
        {localToast && (
          <div
            role="status"
            className={`mx-4 mt-3 px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center gap-2 shrink-0 ${
              localToast.type === 'success'
                ? 'bg-[#0C55C0]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                : 'bg-[#2A0A0A] border-[#DC2626]/60 text-[#F87171]'
            }`}
          >
            {localToast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{localToast.text}</span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="py-16 flex items-center justify-center">
              <Loader2 className="w-7 h-7 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            </div>
          ) : errorText ? (
            <div className="p-4 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 text-sm text-[#F87171] space-y-3">
              <div className="flex items-center gap-2 font-bold">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{errorText}</span>
              </div>
              <button
                type="button"
                onClick={() => loadSnapshot(false)}
                className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF]"
              >
                Retry Load
              </button>
            </div>
          ) : (
            <>
              {/* TAB 1: MAIN VAULT */}
              {activeTab === 'vault' && (
                <form onSubmit={handleSaveVault} className="space-y-4">
                  {/* Bankroll Summary Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Total Chips</p>
                      <p className="text-base font-extrabold text-[#F2F7FF] mt-0.5">
                        {formatCurrency(liveVaultBalance.totalChipsUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">
                        {liveVaultBalance.totalChipCount.toLocaleString()} Chips
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Cash Bills</p>
                      <p className="text-base font-extrabold text-[#F2F7FF] mt-0.5">
                        {formatCurrency(liveVaultBalance.cashBillsUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">Vault Currency</p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Markers Out</p>
                      <p className="text-base font-extrabold text-[#F2F7FF] mt-0.5">
                        {formatCurrency(liveVaultBalance.markerReceivablesUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">
                        {markerAgeing.activeCount} Active
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/60">
                      <p className="text-xs font-semibold text-[#F2F7FF]">Cage Bankroll</p>
                      <p className="text-base font-extrabold text-[#FFFFFF] mt-0.5">
                        {formatCurrency(liveVaultBalance.totalCageBankrollUsd)}
                      </p>
                      <p className="text-xs text-[#BDD0E2]">Total Value</p>
                    </div>
                  </div>

                  {/* Denomination Rack Inventory */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                        Chip Denomination Racks (100 Chips Per Rack)
                      </h3>
                      {vaultMeta.updated_by && (
                        <span className="text-xs text-[#7F97B0]">
                          Saved By {vaultMeta.updated_by}
                        </span>
                      )}
                    </div>

                    <div className="space-y-2">
                      {liveVaultBalance.denominations.map((entry) => {
                        const ringClass =
                          DENOM_RING_STYLE[entry.denom] ||
                          'bg-[#132A42] text-[#F2F7FF] border-[#445E77]';
                        return (
                          <div
                            key={entry.denom}
                            className="p-2.5 rounded-xl bg-[#040D18] border border-[#445E77]/70 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2.5 min-w-[130px]">
                              <span
                                className={`w-10 h-10 rounded-full border-2 flex items-center justify-center text-xs font-extrabold shrink-0 ${ringClass}`}
                              >
                                ${entry.denom}
                              </span>
                              <div>
                                <p className="text-sm font-bold text-[#F2F7FF]">
                                  ${entry.denom.toLocaleString()} {entry.colorName}
                                </p>
                                <p className="text-xs text-[#7F97B0]">
                                  {entry.racks.toLocaleString()} Racks
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                aria-label={`Remove One Rack Of $${entry.denom} Chips`}
                                onClick={() => adjustDenomRacks(entry.denom, -1)}
                                className="px-2 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#BDD0E2] hover:border-[#1054AE] flex items-center gap-0.5"
                              >
                                <Minus className="w-3 h-3" aria-hidden="true" /> 100
                              </button>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                aria-label={`$${entry.denom} ${entry.colorName} Chip Count`}
                                value={entry.chips === 0 ? '' : entry.chips}
                                placeholder="0"
                                onChange={(e) => updateDenomChips(entry.denom, e.target.value)}
                                className="w-24 px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-center text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                              />
                              <button
                                type="button"
                                aria-label={`Add One Rack Of $${entry.denom} Chips`}
                                onClick={() => adjustDenomRacks(entry.denom, 1)}
                                className="px-2 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] hover:border-[#1054AE] flex items-center gap-0.5"
                              >
                                <Plus className="w-3 h-3" aria-hidden="true" /> 100
                              </button>
                            </div>

                            <div className="min-w-[92px] text-right">
                              <p className="text-sm font-extrabold text-[#F2F7FF]">
                                {formatCurrency(entry.totalUsd)}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Cash Bills & Audit Note */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="vault-cash-bills"
                        className="block text-xs font-bold text-[#BDD0E2] mb-1"
                      >
                        Cash Bills In Vault ($)
                      </label>
                      <input
                        id="vault-cash-bills"
                        type="number"
                        min="0"
                        step="0.01"
                        value={cashBillsUsd}
                        onChange={(e) => setCashBillsUsd(e.target.value)}
                        placeholder="0.00"
                        className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="vault-snapshot-note"
                        className="block text-xs font-bold text-[#BDD0E2] mb-1"
                      >
                        Vault Count Note (Optional)
                      </label>
                      <input
                        id="vault-snapshot-note"
                        type="text"
                        value={vaultNote}
                        onChange={(e) => setVaultNote(e.target.value)}
                        placeholder="Shift Opening Or Closing Count"
                        className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={savingVault}
                    className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {savingVault ? (
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Save className="w-4 h-4" aria-hidden="true" />
                    )}
                    {savingVault ? 'Saving Vault Snapshot...' : 'Save Main Vault Snapshot'}
                  </button>
                </form>
              )}

              {/* TAB 2: DROP RECONCILIATION */}
              {activeTab === 'drop' && (
                <div className="space-y-4">
                  <form
                    onSubmit={handleRecordDrop}
                    className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                        Table Drop-Box Reconciliation
                      </h3>
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-bold ${dropBadge.classes}`}
                      >
                        {dropBadge.label}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div>
                        <label
                          htmlFor="drop-table-number"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Table Number
                        </label>
                        <input
                          id="drop-table-number"
                          type="number"
                          min="1"
                          value={dropTableNumber}
                          onChange={(e) => setDropTableNumber(e.target.value)}
                          placeholder="All / Room"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="drop-shift-label"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Shift Label
                        </label>
                        <input
                          id="drop-shift-label"
                          type="text"
                          value={dropShiftLabel}
                          onChange={(e) => setDropShiftLabel(e.target.value)}
                          placeholder="Main Shift"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="drop-tolerance"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Tolerance ($)
                        </label>
                        <input
                          id="drop-tolerance"
                          type="number"
                          min="0"
                          step="1"
                          value={toleranceUsd}
                          onChange={(e) => setToleranceUsd(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="drop-expected"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Expected Table Drop ($)
                        </label>
                        <input
                          id="drop-expected"
                          type="number"
                          min="0"
                          step="0.01"
                          value={expectedDrop}
                          onChange={(e) => setExpectedDrop(e.target.value)}
                          placeholder="0.00"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="drop-counted"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Counted Drop ($)
                        </label>
                        <input
                          id="drop-counted"
                          type="number"
                          min="0"
                          step="0.01"
                          value={countedDrop}
                          onChange={(e) => setCountedDrop(e.target.value)}
                          placeholder="0.00"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label
                          htmlFor="drop-openers"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Openers ($)
                        </label>
                        <input
                          id="drop-openers"
                          type="number"
                          min="0"
                          step="0.01"
                          value={tableOpeners}
                          onChange={(e) => setTableOpeners(e.target.value)}
                          placeholder="0"
                          className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="drop-closers"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Closers ($)
                        </label>
                        <input
                          id="drop-closers"
                          type="number"
                          min="0"
                          step="0.01"
                          value={tableClosers}
                          onChange={(e) => setTableClosers(e.target.value)}
                          placeholder="0"
                          className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="drop-fills"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Fills ($)
                        </label>
                        <input
                          id="drop-fills"
                          type="number"
                          min="0"
                          step="0.01"
                          value={fillsUsd}
                          onChange={(e) => setFillsUsd(e.target.value)}
                          placeholder="0"
                          className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="drop-credits"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Credits ($)
                        </label>
                        <input
                          id="drop-credits"
                          type="number"
                          min="0"
                          step="0.01"
                          value={creditsUsd}
                          onChange={(e) => setCreditsUsd(e.target.value)}
                          placeholder="0"
                          className="w-full px-2.5 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    </div>

                    {/* Live Reconciliation Metrics */}
                    <div className="p-3 rounded-xl bg-[#040D18] border border-[#445E77] grid grid-cols-3 gap-2 text-center">
                      <div>
                        <p className="text-xs text-[#7F97B0]">Drop Variance</p>
                        <p
                          className={`text-sm font-extrabold mt-0.5 ${
                            liveDropPreview.status === 'balanced'
                              ? 'text-[#F2F7FF]'
                              : liveDropPreview.withinTolerance
                                ? 'text-[#F2F7FF]'
                                : 'text-[#F87171]'
                          }`}
                        >
                          {liveDropPreview.varianceUsd > 0 ? '+' : ''}
                          {formatCurrency(liveDropPreview.varianceUsd)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-[#7F97B0]">Net Chip Delta</p>
                        <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
                          {liveDropPreview.netTableChipDelta > 0 ? '+' : ''}
                          {formatCurrency(liveDropPreview.netTableChipDelta)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-[#7F97B0]">Tolerance Status</p>
                        <p
                          className={`text-xs font-bold mt-1 ${
                            liveDropPreview.withinTolerance ? 'text-[#F2F7FF]' : 'text-[#F87171]'
                          }`}
                        >
                          {liveDropPreview.withinTolerance ? 'Within Tolerance' : 'PIN Required'}
                        </p>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="drop-note"
                        className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                      >
                        Reconciliation Note (Optional)
                      </label>
                      <input
                        id="drop-note"
                        type="text"
                        value={dropNote}
                        onChange={(e) => setDropNote(e.target.value)}
                        placeholder="Explain Variance Or Shift Details"
                        className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>

                    {liveDropPreview.requiresManagerSignoff && (
                      <div className="p-3 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#F87171]">
                          <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span>
                            Manager PIN Sign-Off Required (Variance Exceeds{' '}
                            {formatCurrency(liveDropPreview.toleranceUsd)})
                          </span>
                        </div>
                        <input
                          type="password"
                          inputMode="numeric"
                          maxLength={8}
                          aria-label="Manager PIN For Drop Reconciliation"
                          value={dropManagerPin}
                          onChange={(e) => setDropManagerPin(e.target.value.replace(/\D/g, ''))}
                          placeholder="Enter Manager PIN"
                          className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#DC2626]/60 text-sm font-bold text-[#FFFFFF] tracking-widest focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={savingDrop}
                      className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {savingDrop ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                      )}
                      {savingDrop ? 'Recording Drop...' : 'Record Drop Reconciliation'}
                    </button>
                  </form>

                  {/* Recent Drop Reconciliations */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                      Recent Drop Reconciliations ({dropReconciliations.length})
                    </h3>
                    {dropReconciliations.length === 0 ? (
                      <p className="text-xs text-[#7F97B0] py-4 text-center">
                        No Drop Reconciliations Recorded Yet
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {dropReconciliations.slice(0, 15).map((item) => {
                          const badge = getVarianceBadgeMeta(item.status, item.within_tolerance);
                          return (
                            <div
                              key={item.id}
                              className="p-3 rounded-xl bg-[#040D18] border border-[#445E77]/70 space-y-1.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-[#F2F7FF]">
                                    {item.table_number
                                      ? `Table ${item.table_number}`
                                      : 'Room Drop'}{' '}
                                    - {item.shift_label || 'Main Shift'}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge.classes}`}
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                                <span className="text-xs text-[#7F97B0]">
                                  {item.business_date || ''}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                                <span>
                                  Expected:{' '}
                                  <strong className="text-[#F2F7FF]">
                                    {formatCurrency(item.expected_table_drop_usd)}
                                  </strong>
                                </span>
                                <span>
                                  Counted:{' '}
                                  <strong className="text-[#F2F7FF]">
                                    {formatCurrency(item.counted_drop_usd)}
                                  </strong>
                                </span>
                                <span>
                                  Variance:{' '}
                                  <strong className="text-[#F2F7FF]">
                                    {Number(item.variance_usd) > 0 ? '+' : ''}
                                    {formatCurrency(item.variance_usd)}
                                  </strong>
                                </span>
                                {item.manager_signoff_verified && (
                                  <span className="text-[#F2F7FF] font-semibold">
                                    Signed By {item.manager_signoff_actor || 'Manager'}
                                  </span>
                                )}
                              </div>
                              {item.note && (
                                <p className="text-xs text-[#7F97B0]">{item.note}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: PLAYER MARKERS */}
              {activeTab === 'markers' && (
                <div className="space-y-4">
                  {/* Ageing Summary Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/40">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Current (0-7d)</p>
                      <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
                        {formatCurrency(markerAgeing.current_0_7d.amountUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">
                        {markerAgeing.current_0_7d.count} Markers
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/40">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Watch (8-14d)</p>
                      <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
                        {formatCurrency(markerAgeing.watch_8_14d.amountUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">
                        {markerAgeing.watch_8_14d.count} Markers
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/40">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Overdue (15-30d)</p>
                      <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
                        {formatCurrency(markerAgeing.overdue_15_30d.amountUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">
                        {markerAgeing.overdue_15_30d.count} Markers
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#0A1829] border border-[#DC2626]/50">
                      <p className="text-xs font-semibold text-[#BDD0E2]">Delinquent (30d+)</p>
                      <p className="text-sm font-extrabold text-[#F87171] mt-0.5">
                        {formatCurrency(markerAgeing.delinquent_30d_plus.amountUsd)}
                      </p>
                      <p className="text-xs text-[#7F97B0]">
                        {markerAgeing.delinquent_30d_plus.count} Markers
                      </p>
                    </div>
                  </div>

                  {/* Issue New VIP Marker Form */}
                  <form
                    onSubmit={handleIssueMarker}
                    className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                        Issue VIP Player Marker
                      </h3>
                      <span className="text-xs text-[#BDD0E2]">
                        Total Outstanding:{' '}
                        <strong className="text-[#F2F7FF]">
                          {formatCurrency(markerAgeing.totalOutstandingUsd)}
                        </strong>
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label
                          htmlFor="marker-player-name"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Player Name
                        </label>
                        <input
                          id="marker-player-name"
                          type="text"
                          value={markerPlayerName}
                          onChange={(e) => { setMarkerPlayerName(e.target.value); setMarkerMemberId(''); }}
                          placeholder="VIP Player Name"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="marker-credit-limit"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Credit Limit ($)
                        </label>
                        <input
                          id="marker-credit-limit"
                          type="number"
                          min="0"
                          step="100"
                          value={markerLimitUsd}
                          onChange={(e) => setMarkerLimitUsd(e.target.value)}
                          placeholder="5000"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="marker-amount"
                          className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                        >
                          Marker Amount ($)
                        </label>
                        <input
                          id="marker-amount"
                          type="number"
                          min="0"
                          step="50"
                          value={markerRequestUsd}
                          onChange={(e) => setMarkerRequestUsd(e.target.value)}
                          placeholder="1000"
                          className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#445E77] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[#BDD0E2]">
                        Current Balance:{' '}
                        <strong className="text-[#F2F7FF]">
                          {formatCurrency(selectedPlayerOutstandingUsd)}
                        </strong>
                        {playerExposure.unconfirmedUsd > 0 && (
                          <span data-testid="marker-unconfirmed-exposure" className="ml-2 font-semibold text-[#F87171]">
                            {UNCONFIRMED_SAME_NAME} {formatCurrency(playerExposure.unconfirmedUsd)}
                          </span>
                        )}
                      </span>
                      <span className="text-[#BDD0E2]">
                        Available Credit:{' '}
                        <strong
                          className={
                            liveMarkerEval.code === 'CREDIT_LIMIT_EXCEEDED'
                              ? 'text-[#F87171]'
                              : 'text-[#F2F7FF]'
                          }
                        >
                          {formatCurrency(liveMarkerEval.availableCreditUsd)}
                        </strong>
                      </span>
                      {liveMarkerEval.code === 'CREDIT_LIMIT_EXCEEDED' && (
                        <span className="font-bold text-[#F87171]">Credit Limit Exceeded</span>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="marker-note"
                        className="block text-xs font-semibold text-[#BDD0E2] mb-1"
                      >
                        Marker Note (Optional)
                      </label>
                      <input
                        id="marker-note"
                        type="text"
                        value={markerNote}
                        onChange={(e) => setMarkerNote(e.target.value)}
                        placeholder="Game Stakes Or Approval Reference"
                        className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                      />
                    </div>

                    {liveMarkerEval.allowed && liveMarkerEval.requiresManagerPin && (
                      <div className="p-3 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#F87171]">
                          <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span>
                            Manager PIN Required For Markers{' '}
                            {formatCurrency(DEFAULT_MARKER_DUAL_SIGNOFF_USD)} Or More
                          </span>
                        </div>
                        <input
                          type="password"
                          inputMode="numeric"
                          maxLength={8}
                          aria-label="Manager PIN For VIP Marker Issuance"
                          value={markerManagerPin}
                          onChange={(e) => setMarkerManagerPin(e.target.value.replace(/\D/g, ''))}
                          placeholder="Enter Manager PIN"
                          className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#DC2626]/60 text-sm font-bold text-[#FFFFFF] tracking-widest focus:outline-none focus:border-[#1054AE]"
                        />
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={issuingMarker || !liveMarkerEval.allowed}
                      className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-45"
                    >
                      {issuingMarker ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <DollarSign className="w-4 h-4" aria-hidden="true" />
                      )}
                      {issuingMarker ? 'Issuing Marker...' : 'Issue VIP Marker'}
                    </button>
                  </form>

                  {/* Marker Ledger List */}
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                        Player Marker Ledger ({visibleMarkers.length})
                      </h3>
                      <div className="flex items-center gap-1.5">
                        {[
                          { key: 'active', label: 'Active' },
                          { key: 'paid', label: 'Paid' },
                          { key: 'all', label: 'All' },
                        ].map((tab) => (
                          <button
                            key={tab.key}
                            type="button"
                            onClick={() => setMarkerFilter(tab.key)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                              markerFilter === tab.key
                                ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                                : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {visibleMarkers.length === 0 ? (
                      <p className="text-xs text-[#7F97B0] py-4 text-center">
                        No Player Markers Match This Filter
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {visibleMarkers.map((m) => {
                          const badge = getMarkerStatusMeta(m.status);
                          const isActive = String(m.status || 'active').toLowerCase() !== 'paid';
                          const isRepayOpen = repayMarkerId === m.id;
                          return (
                            <div
                              key={m.id}
                              className="p-3 rounded-xl bg-[#040D18] border border-[#445E77]/75 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-sm font-bold text-[#F2F7FF] truncate">
                                    {m.player_name}
                                  </span>
                                  {isNameOnlyRecord(m) && (
                                    <span data-testid="marker-name-only" className="text-xs font-semibold text-[#F87171]">
                                      {UNCONFIRMED_SAME_NAME}
                                    </span>
                                  )}
                                  <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]">
                                    {m.marker_number || 'MRK'}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge.classes}`}
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                                <span className="text-xs text-[#7F97B0] inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3" aria-hidden="true" />
                                  {m.business_date || ''}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]">
                                <div className="flex flex-wrap items-center gap-3">
                                  <span>
                                    Issued:{' '}
                                    <strong className="text-[#F2F7FF]">
                                      {formatCurrency(m.amount_usd)}
                                    </strong>
                                  </span>
                                  <span>
                                    Repaid:{' '}
                                    <strong className="text-[#F2F7FF]">
                                      {formatCurrency(m.repaid_usd || 0)}
                                    </strong>
                                  </span>
                                  <span>
                                    Remaining:{' '}
                                    <strong className="text-[#F2F7FF]">
                                      {formatCurrency(m.remaining_usd || 0)}
                                    </strong>
                                  </span>
                                </div>

                                {isActive && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (isRepayOpen) {
                                        setRepayMarkerId('');
                                      } else {
                                        setRepayMarkerId(m.id);
                                        setRepayAmount(String(m.remaining_usd || ''));
                                        setRepayMethod('cash');
                                        setRepayNote('');
                                      }
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-bold"
                                  >
                                    {isRepayOpen ? 'Close Repayment' : 'Record Repayment'}
                                  </button>
                                )}
                              </div>

                              {m.manager_pin_verified && (
                                <p className="text-xs text-[#F2F7FF] font-semibold">
                                  Manager Co-Sign: {m.manager_pin_actor || 'Verified'}
                                </p>
                              )}

                              {isRepayOpen && isActive && (
                                <div className="pt-2 mt-2 border-t border-[#445E77]/60 space-y-2.5">
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <input
                                      type="number"
                                      min="0.01"
                                      step="0.01"
                                      max={Number(m.remaining_usd || 0)}
                                      aria-label="Marker Repayment Amount"
                                      value={repayAmount}
                                      onChange={(e) => setRepayAmount(e.target.value)}
                                      placeholder="Repayment Amount ($)"
                                      className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                                    />
                                    <div className="grid grid-cols-4 gap-1">
                                      {PAYMENT_METHODS.map((pm) => (
                                        <button
                                          key={pm.key}
                                          type="button"
                                          onClick={() => setRepayMethod(pm.key)}
                                          className={`py-2 rounded-lg text-xs font-bold border ${
                                            repayMethod === pm.key
                                              ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                                              : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                                          }`}
                                        >
                                          {pm.label}
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <input
                                      type="text"
                                      aria-label="Repayment Note"
                                      value={repayNote}
                                      onChange={(e) => setRepayNote(e.target.value)}
                                      placeholder="Repayment Note (Optional)"
                                      className="flex-1 min-w-[160px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                                    />
                                    {isNameOnlyRecord(m) && (
                                      <label className="flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#F87171]">
                                        <input
                                          type="checkbox"
                                          checked={repayIdentityConfirmed}
                                          onChange={(e) => setRepayIdentityConfirmed(e.target.checked)}
                                        />
                                        I Confirmed This Player&apos;s Identity
                                      </label>
                                    )}
                                    <button
                                      type="button"
                                      disabled={repayingId === m.id || (isNameOnlyRecord(m) && !repayIdentityConfirmed)}
                                      onClick={() => handleRepayMarker(m)}
                                      className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                                    >
                                      {repayingId === m.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                      ) : (
                                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                      )}
                                      Confirm Payment
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
