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
import { Vault, Scale, CreditCard, X, RefreshCw, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, asArray, asObject, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { ATTEMPT_UNKNOWN_TEXT, createMoneyAttempts } from '../../../lib/commander/moneyAttempt';
import { sendMoneyAttempt } from '../../../lib/commander/moneyAttemptSend';
import { generateCashierUuid } from './cashierPageBasics';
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
import { cageMemberId, isNameOnlyRecord, markerExposure } from './cageMemberIdentity';
import CageMainVaultTab from './CageMainVaultTab';
import CageDropReconciliationTab from './CageDropReconciliationTab';
import CagePlayerMarkersTab from './CagePlayerMarkersTab';
import { SatinDialog } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';

// Outside the component: closing the drawer after a lost answer keeps the key.
const vaultAttempts = createMoneyAttempts(() => `vault_${generateCashierUuid()}`);

const TABS = [
  { key: 'vault', label: 'Main Vault', Icon: Vault },
  { key: 'drop', label: 'Drop Reconciliation', Icon: Scale },
  { key: 'markers', label: 'Player Markers', Icon: CreditCard },
];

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
      const { ok, known, json } = await sendMoneyAttempt(vaultAttempts, ['drop', venueId, dropTableNumber, dropShiftLabel.trim(), expectedDrop, countedDrop], async (key) => {
        const res = await commanderFetch('/api/commander/cashier/vault-markers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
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
        return { res, json: await readJson(res) };
      });
      if (!ok) {
        notify('error', known ? extractErrorMessage(json, 'Failed To Record Drop Reconciliation') : ATTEMPT_UNKNOWN_TEXT);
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
      const { ok, known, json } = await sendMoneyAttempt(vaultAttempts, ['marker', venueId, markerMemberId || null, markerPlayerName.trim(), Number(markerRequestUsd) || 0], async (key) => {
        const res = await commanderFetch('/api/commander/cashier/vault-markers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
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
        return { res, json: await readJson(res) };
      });
      if (!ok) {
        notify('error', known ? extractErrorMessage(json, 'Failed To Issue Player Marker') : ATTEMPT_UNKNOWN_TEXT);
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
      const { ok, known, json } = await sendMoneyAttempt(vaultAttempts, ['repay', venueId, marker.id, parsed, repayMethod], async (key) => {
        const res = await commanderFetch('/api/commander/cashier/vault-markers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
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
        return { res, json: await readJson(res) };
      });
      if (!ok) {
        notify('error', known ? extractErrorMessage(json, 'Failed To Record Marker Repayment') : ATTEMPT_UNKNOWN_TEXT);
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

  return (
    <SatinDialog
      id="cashier-cage-vault-markers-drawer"
      onDismiss={onClose}
      label="Cage Vault And Player Markers"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimDrawer}`}
      sheetClassName={dlg.sheetDrawer}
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
                <CageMainVaultTab
                  cashBillsUsd={cashBillsUsd} setCashBillsUsd={setCashBillsUsd} vaultNote={vaultNote}
                  setVaultNote={setVaultNote} vaultMeta={vaultMeta} savingVault={savingVault}
                  markerAgeing={markerAgeing} liveVaultBalance={liveVaultBalance}
                  updateDenomChips={updateDenomChips} adjustDenomRacks={adjustDenomRacks}
                  handleSaveVault={handleSaveVault}
                />

              )}

              {/* TAB 2: DROP RECONCILIATION */}
              {activeTab === 'drop' && (
                <CageDropReconciliationTab
                  dropReconciliations={dropReconciliations} dropTableNumber={dropTableNumber}
                  setDropTableNumber={setDropTableNumber} dropShiftLabel={dropShiftLabel}
                  setDropShiftLabel={setDropShiftLabel} expectedDrop={expectedDrop}
                  setExpectedDrop={setExpectedDrop} countedDrop={countedDrop} setCountedDrop={setCountedDrop}
                  tableOpeners={tableOpeners} setTableOpeners={setTableOpeners} tableClosers={tableClosers}
                  setTableClosers={setTableClosers} fillsUsd={fillsUsd} setFillsUsd={setFillsUsd}
                  creditsUsd={creditsUsd} setCreditsUsd={setCreditsUsd} toleranceUsd={toleranceUsd}
                  setToleranceUsd={setToleranceUsd} dropNote={dropNote} setDropNote={setDropNote}
                  dropManagerPin={dropManagerPin} setDropManagerPin={setDropManagerPin} savingDrop={savingDrop}
                  liveDropPreview={liveDropPreview} handleRecordDrop={handleRecordDrop}
                />

              )}

              {/* TAB 3: PLAYER MARKERS */}
              {activeTab === 'markers' && (
                <CagePlayerMarkersTab
                  markerFilter={markerFilter} setMarkerFilter={setMarkerFilter}
                  markerPlayerName={markerPlayerName} setMarkerPlayerName={setMarkerPlayerName}
                  setMarkerMemberId={setMarkerMemberId} markerLimitUsd={markerLimitUsd}
                  setMarkerLimitUsd={setMarkerLimitUsd} markerRequestUsd={markerRequestUsd}
                  setMarkerRequestUsd={setMarkerRequestUsd} markerNote={markerNote}
                  setMarkerNote={setMarkerNote} markerManagerPin={markerManagerPin}
                  setMarkerManagerPin={setMarkerManagerPin} issuingMarker={issuingMarker}
                  repayMarkerId={repayMarkerId} setRepayMarkerId={setRepayMarkerId} repayAmount={repayAmount}
                  setRepayAmount={setRepayAmount} repayMethod={repayMethod} setRepayMethod={setRepayMethod}
                  repayNote={repayNote} setRepayNote={setRepayNote} repayingId={repayingId}
                  repayIdentityConfirmed={repayIdentityConfirmed}
                  setRepayIdentityConfirmed={setRepayIdentityConfirmed} markerAgeing={markerAgeing}
                  playerExposure={playerExposure} selectedPlayerOutstandingUsd={selectedPlayerOutstandingUsd}
                  liveMarkerEval={liveMarkerEval} visibleMarkers={visibleMarkers}
                  handleIssueMarker={handleIssueMarker} handleRepayMarker={handleRepayMarker}
                />

              )}
            </>
          )}
        </div>
    </SatinDialog>
  );
}
