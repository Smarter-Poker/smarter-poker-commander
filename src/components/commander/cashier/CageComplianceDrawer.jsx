/**
 * Cage Compliance, Denomination Counter & Player Chip Vault Drawer
 * Lazy-loaded via next/dynamic({ ssr: false }) in pages/commander/cashier.js.
 *
 * Tabs:
 *   1. Title 31 Compliance (Live CTR Over $10,000 Cash In Or Out, MTL >= $3,000, Watch >= $2,000 + CSV Export)
 *   2. Denomination Counter (Chips $1-$5,000 + Cash Bills + Expected Bank Variance + Reset)
 *   3. Player Chip Vault (Safety Box Deposit, Withdraw, Close & Custody Receipt Print)
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ShieldAlert, Calculator, Vault, X, RefreshCw, Download, RotateCcw,
  Plus, Minus, Printer, ArrowDownLeft, ArrowUpRight, Lock, CheckCircle2,
  AlertTriangle, Loader2, Eye, EyeOff, ShieldCheck,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv, openPrintReport } from '../../../lib/commander/reportExport';
import { extractErrorMessage, formatCurrency } from './cashierUtils';
import { HARDWARE_SCAN_EVENT, isMemberCardScan, isStaffBadgeScan } from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { MANAGER_ROLES, hasRole } from '../../../lib/commander/roleGuard';
import { STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { UNCONFIRMED_SAME_NAME, boxForMember, cageMemberId, isNameOnlyRecord } from './cageMemberIdentity';
import { useDialogFocus } from '../shared/Satin';

export const CHIP_DENOMINATIONS = [
  { key: 'chip_1', value: 1, label: '$1 Chip' },
  { key: 'chip_5', value: 5, label: '$5 Chip' },
  { key: 'chip_25', value: 25, label: '$25 Chip' },
  { key: 'chip_100', value: 100, label: '$100 Chip' },
  { key: 'chip_500', value: 500, label: '$500 Chip' },
  { key: 'chip_1000', value: 1000, label: '$1,000 Chip' },
  { key: 'chip_5000', value: 5000, label: '$5,000 Chip' },
];

export const BILL_DENOMINATIONS = [
  { key: 'bill_1', value: 1, label: '$1 Bill' },
  { key: 'bill_5', value: 5, label: '$5 Bill' },
  { key: 'bill_10', value: 10, label: '$10 Bill' },
  { key: 'bill_20', value: 20, label: '$20 Bill' },
  { key: 'bill_50', value: 50, label: '$50 Bill' },
  { key: 'bill_100', value: 100, label: '$100 Bill' },
];

const WATCH_THRESHOLD = 2000;
const MTL_THRESHOLD = 3000;
const CTR_THRESHOLD = 10000;

/**
 * Pure helper: calculate total dollar value from chip & bill denomination counts.
 * Accepts keys like `chip_25`, `bill_100`, `25`, or `$500`.
 */
export function calculateDenominationTotal(counts = {}) {
  if (!counts || typeof counts !== 'object') return 0;
  let total = 0;
  for (const [rawKey, rawQty] of Object.entries(counts)) {
    const qty = Number(rawQty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const cleanedKey = String(rawKey)
      .replace(/^(?:chip_|bill_)/i, '')
      .replace(/[$,\s]/g, '');
    const denom = Number(cleanedKey);
    if (!Number.isFinite(denom) || denom <= 0) continue;
    total += denom * qty;
  }
  return Math.round((total + Number.EPSILON) * 100) / 100;
}

/**
 * Pure helper: evaluate a casino blind cage count against the expected cage balance.
 * Returns normalized totals, exact signed variance (physical - expected),
 * status ('balanced' | 'over' | 'short'), and whether Manager PIN Co-Sign is required.
 */
export function evaluateBlindCageCount({
  physicalTotal = 0,
  expectedTotal = 0,
  toleranceDollars = 0,
} = {}) {
  const physical = Number.isFinite(Number(physicalTotal))
    ? Math.round((Number(physicalTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const expected = Number.isFinite(Number(expectedTotal))
    ? Math.round((Number(expectedTotal) + Number.EPSILON) * 100) / 100
    : 0;
  const tolerance = Number.isFinite(Number(toleranceDollars))
    ? Math.max(0, Math.round((Number(toleranceDollars) + Number.EPSILON) * 100) / 100)
    : 0;

  const rawVariance = Math.round((physical - expected + Number.EPSILON) * 100) / 100;
  const variance = Object.is(rawVariance, -0) ? 0 : rawVariance;
  const absVariance = Math.abs(variance);

  let status = 'balanced';
  if (absVariance > tolerance) {
    status = variance > 0 ? 'over' : 'short';
  }

  return {
    physicalTotal: physical,
    expectedTotal: expected,
    variance,
    status,
    requiresManagerSignoff: absVariance > tolerance,
  };
}

/**
 * Pure helper: classify FinCEN Title 31 compliance tier from cash-in & cash-out totals.
 * Each side is judged on its own (31 CFR 1021.313); in and out are never added.
 * Returns 'ctr' (a side > $10,000), 'mtl' (a side >= $3,000), 'watch' (a side >= $2,000), or 'none'.
 */
export function classifyTitle31Tier(cashIn, cashOut) {
  const inAmt = Number.isFinite(Number(cashIn)) ? Math.max(0, Math.round((Number(cashIn) + Number.EPSILON) * 100) / 100) : 0;
  const outAmt = Number.isFinite(Number(cashOut)) ? Math.max(0, Math.round((Number(cashOut) + Number.EPSILON) * 100) / 100) : 0;
  if (inAmt > CTR_THRESHOLD || outAmt > CTR_THRESHOLD) return 'ctr';
  if (inAmt >= MTL_THRESHOLD || outAmt >= MTL_THRESHOLD) return 'mtl';
  if (inAmt >= WATCH_THRESHOLD || outAmt >= WATCH_THRESHOLD) return 'watch';
  return 'none';
}

function getTierBadgeMeta(tier) {
  if (tier === 'ctr') {
    return {
      label: 'CTR Required',
      classes: 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40',
    };
  }
  if (tier === 'mtl') {
    return {
      label: 'MTL Log',
      classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  if (tier === 'watch') {
    return {
      label: 'Watch List',
      classes: 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40',
    };
  }
  return {
    label: 'Monitored',
    classes: 'bg-[#132A42] text-[#BDD0E2] border border-[#445E77]',
  };
}

export default function CageComplianceDrawer({
  venueId,
  venueName = '',
  businessDate = '',
  expectedBank = 0,
  selectedPlayer = null,
  initialTab = 'title31',
  onClose,
  onTitle31Summary,
}) {
  const sheetRef = useDialogFocus({ disableEscape: true });
  const [activeTab, setActiveTab] = useState(initialTab);
  const [notice, setNotice] = useState(null);

  // Tab 1: Title 31 Compliance
  const [t31Loading, setT31Loading] = useState(false);
  const [t31Error, setT31Error] = useState('');
  const [t31Date, setT31Date] = useState(businessDate || '');
  const [t31Players, setT31Players] = useState([]);
  const [t31Counts, setT31Counts] = useState({ ctr: 0, mtl: 0, watch: 0 });
  const [t31ShowAll, setT31ShowAll] = useState(false);

  // Tab 2: Denomination Counter & Casino Blind Count Mode
  const [denomCounts, setDenomCounts] = useState({});
  const [expectedInput, setExpectedInput] = useState(
    Number.isFinite(Number(expectedBank)) && Number(expectedBank) > 0
      ? String(Math.round(Number(expectedBank) * 100) / 100)
      : ''
  );
  const [blindMode, setBlindMode] = useState(false);
  const [blindSubmitted, setBlindSubmitted] = useState(false);
  const [blindResult, setBlindResult] = useState(null);
  const [managerPin, setManagerPin] = useState('');
  const [managerPinError, setManagerPinError] = useState('');
  const [managerPinBusy, setManagerPinBusy] = useState(false);
  const [managerCoSign, setManagerCoSign] = useState(null);

  // Tab 3: Player Chip Vault
  const [boxesLoading, setBoxesLoading] = useState(false);
  const [boxesError, setBoxesError] = useState('');
  const [boxes, setBoxes] = useState([]);
  const [totalVaultBalance, setTotalVaultBalance] = useState(0);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [showClosedBoxes, setShowClosedBoxes] = useState(false);
  const [depositBoxNumber, setDepositBoxNumber] = useState('');
  const [depositPlayerName, setDepositPlayerName] = useState(selectedPlayer?.player_name || '');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositNote, setDepositNote] = useState('');
  const [withdrawTargetId, setWithdrawTargetId] = useState(null);
  // The one name-only box whose holder the cashier has confirmed in person.
  const [identityConfirmedBoxId, setIdentityConfirmedBoxId] = useState(null);
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawNote, setWithdrawNote] = useState('');
  const [confirmCloseBoxId, setConfirmCloseBoxId] = useState(null);

  useEffect(() => {
    if (selectedPlayer?.player_name && !depositPlayerName) {
      setDepositPlayerName(selectedPlayer.player_name);
    }
  }, [selectedPlayer?.player_name, depositPlayerName]);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(t);
  }, [notice]);

  // The page passes a fresh callback on every render; holding it in a ref keeps
  // the loaders stable so an open drawer does not refetch and flash spinners.
  const onTitle31SummaryRef = useRef(onTitle31Summary);
  onTitle31SummaryRef.current = onTitle31Summary;

  const loadTitle31 = useCallback(async () => {
    if (!venueId) return;
    setT31Loading(true);
    setT31Error('');
    try {
      const dateParam = businessDate ? `&date=${encodeURIComponent(businessDate)}` : '';
      const res = await commanderFetch(`/api/commander/cashier/title31?venue_id=${venueId}${dateParam}`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setT31Error(extractErrorMessage(json, 'Failed To Load Title 31 Report'));
        return;
      }
      const data = apiData(json);
      const list = asArray(data.players);
      const ctr = Number(data.ctr_count) || 0;
      const mtl = Number(data.mtl_count) || 0;
      const watch = Number(data.watch_count) || list.filter((p) => classifyTitle31Tier(p.cash_in, p.cash_out) === 'watch').length;
      setT31Players(list);
      setT31Date(data.business_date || businessDate || '');
      setT31Counts({ ctr, mtl, watch });
      if (typeof onTitle31SummaryRef.current === 'function') {
        onTitle31SummaryRef.current({ ctrCount: ctr, mtlCount: mtl, watchCount: watch });
      }
    } catch {
      setT31Error('Failed To Load Title 31 Report');
    } finally {
      setT31Loading(false);
    }
  }, [venueId, businessDate]);

  const loadPlayerBoxes = useCallback(async () => {
    if (!venueId) return;
    setBoxesLoading(true);
    setBoxesError('');
    try {
      const res = await commanderFetch(`/api/commander/cashier/player-boxes?venue_id=${venueId}`, {});
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setBoxesError(extractErrorMessage(json, 'Failed To Load Player Chip Vault'));
        return;
      }
      const data = apiData(json);
      setBoxes(asArray(data.boxes));
      setTotalVaultBalance(Number(data.total_vault_balance) || 0);
    } catch {
      setBoxesError('Failed To Load Player Chip Vault');
    } finally {
      setBoxesLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    loadTitle31();
    loadPlayerBoxes();
  }, [loadTitle31, loadPlayerBoxes]);

  // Tab 1 derived list
  const visibleT31Players = useMemo(() => {
    if (t31ShowAll) return t31Players;
    return t31Players.filter((p) => {
      const tier = p.tier && p.tier !== 'standard' ? p.tier : classifyTitle31Tier(p.cash_in, p.cash_out);
      return tier === 'ctr' || tier === 'mtl' || tier === 'watch';
    });
  }, [t31Players, t31ShowAll]);

  const handleExportTitle31Csv = () => {
    const rows = t31Players.map((p) => {
      const tier = p.tier && p.tier !== 'standard' ? p.tier : classifyTitle31Tier(p.cash_in, p.cash_out);
      return [
        t31Date || businessDate || '',
        p.player_name || 'Walk-Up',
        tier.toUpperCase(),
        Number(p.cash_in || 0).toFixed(2),
        Number(p.cash_out || 0).toFixed(2),
        Number(p.total_cash || 0).toFixed(2),
        p.transaction_count || 0,
      ];
    });
    downloadCsv({
      filename: `title-31-compliance-${t31Date || 'report'}.csv`,
      headers: ['Business Date', 'Player Name', 'Compliance Tier', 'Cash In', 'Cash Out', 'Total Cash', 'Transactions'],
      rows,
    });
    setNotice({ type: 'success', text: 'Title 31 CSV Exported' });
  };

  // Tab 2 derived denomination totals
  const chipCountsOnly = useMemo(() => {
    const out = {};
    for (const d of CHIP_DENOMINATIONS) out[d.key] = denomCounts[d.key] || 0;
    return out;
  }, [denomCounts]);

  const billCountsOnly = useMemo(() => {
    const out = {};
    for (const d of BILL_DENOMINATIONS) out[d.key] = denomCounts[d.key] || 0;
    return out;
  }, [denomCounts]);

  const chipTrayTotal = useMemo(() => calculateDenominationTotal(chipCountsOnly), [chipCountsOnly]);
  const cashDrawerTotal = useMemo(() => calculateDenominationTotal(billCountsOnly), [billCountsOnly]);
  const grandTrayTotal = useMemo(() => calculateDenominationTotal(denomCounts), [denomCounts]);
  const parsedExpectedBank = Number.isFinite(parseFloat(expectedInput)) ? parseFloat(expectedInput) : 0;
  const bankVariance = Math.round((grandTrayTotal - parsedExpectedBank + Number.EPSILON) * 100) / 100;

  const adjustDenomCount = (key, delta) => {
    setDenomCounts((prev) => {
      const nextVal = Math.max(0, (Number(prev[key]) || 0) + delta);
      return { ...prev, [key]: nextVal };
    });
    if (blindSubmitted) {
      setBlindSubmitted(false);
      setBlindResult(null);
      setManagerCoSign(null);
      setManagerPin('');
      setManagerPinError('');
    }
  };

  const setDenomExact = (key, raw) => {
    const parsed = parseInt(raw, 10);
    setDenomCounts((prev) => ({
      ...prev,
      [key]: Number.isFinite(parsed) && parsed > 0 ? parsed : 0,
    }));
    if (blindSubmitted) {
      setBlindSubmitted(false);
      setBlindResult(null);
      setManagerCoSign(null);
      setManagerPin('');
      setManagerPinError('');
    }
  };

  const handleToggleBlindMode = () => {
    setBlindMode((prev) => !prev);
    setBlindSubmitted(false);
    setBlindResult(null);
    setManagerPin('');
    setManagerPinError('');
    setManagerCoSign(null);
  };

  const handleResetCounter = () => {
    setDenomCounts({});
    setBlindSubmitted(false);
    setBlindResult(null);
    setManagerPin('');
    setManagerPinError('');
    setManagerCoSign(null);
  };

  const handleSubmitBlindCount = () => {
    const systemExpected = Number.isFinite(parseFloat(expectedInput))
      ? parseFloat(expectedInput)
      : (Number.isFinite(Number(expectedBank)) ? Number(expectedBank) : 0);
    const result = evaluateBlindCageCount({
      physicalTotal: grandTrayTotal,
      expectedTotal: systemExpected,
      toleranceDollars: 0,
    });
    setBlindResult(result);
    setBlindSubmitted(true);
    setManagerPin('');
    setManagerPinError('');
    setManagerCoSign(null);
    if (result.status === 'balanced') {
      setNotice({ type: 'success', text: 'Blind Count Submitted: Cage Balanced' });
    } else {
      setNotice({
        type: 'error',
        text: `Blind Count Variance Detected (${result.variance > 0 ? '+' : ''}${formatCurrency(result.variance)}). Manager PIN Co-Sign Required.`,
      });
    }
  };

  const handleVerifyManagerCoSign = async (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (managerPinBusy) return;
    const cleanPin = managerPin.replace(/\D/g, '');
    if (cleanPin.length !== STAFF_PIN_ENTRY_MAX) {
      setManagerPinError('Enter A 4-Digit Manager Or Owner PIN');
      return;
    }
    setManagerPinBusy(true);
    setManagerPinError('');
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin_code: cleanPin, venue_id: venueId, purpose: 'override' }),
      });
      if (res.status >= 500) {
        setManagerPinError('Server Error Checking PIN. Try Again.');
        return;
      }
      const json = await readJson(res);
      if (!res.ok) {
        setManagerPinError(extractErrorMessage(json, `Manager PIN Verification Failed (${res.status})`));
        setManagerPin('');
        return;
      }
      const payload = apiData(json);
      const pinStaff = payload.staff && typeof payload.staff === 'object' ? payload.staff : null;
      if (!json?.success || !payload.valid || !pinStaff?.id) {
        setManagerPinError(extractErrorMessage(json, 'Invalid PIN. Please Try Again.'));
        setManagerPin('');
        return;
      }
      const pinRole = String(pinStaff.role || '').toLowerCase();
      if (!hasRole(pinStaff, MANAGER_ROLES)) {
        setManagerPinError('Owner, Manager, Or Admin PIN Required For Variance Co-Sign');
        setManagerPin('');
        return;
      }
      const signerName = pinStaff.display_name || pinStaff.name || 'Manager';
      setManagerCoSign({ name: signerName, role: pinRole });
      setManagerPin('');
      setNotice({ type: 'success', text: `Blind Count Variance Co-Signed By ${signerName}` });
    } catch {
      setManagerPinError('Connection Error. Please Try Again.');
    } finally {
      setManagerPinBusy(false);
    }
  };

  // Tab 3 2-Scan Player Box Custody state (Player Card QR + Cashier Staff Badge QR)
  const [vaultPlayerScan, setVaultPlayerScan] = useState(null);
  const [vaultStaffBadge, setVaultStaffBadge] = useState(null);

  useEffect(() => {
    if (activeTab !== 'vault' || !venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      if (isStaffBadgeScan(parsed)) {
        const badgeCode = parsed.code || parsed.raw;
        if (!badgeCode) return;
        event.preventDefault();
        try {
          const res = await commanderFetch('/api/commander/staff/verify-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: venueId, qr_code: badgeCode, purpose: 'override' }),
          });
          const json = await readJson(res);
          const payload = apiData(json);
          const staffObj = payload.staff || json?.staff || null;
          if (!res.ok || !json?.success || payload.valid === false || !staffObj) {
            playScanTone('error');
            setNotice({ type: 'error', text: extractErrorMessage(json, 'Staff Badge Not Recognized') });
            return;
          }
          playScanTone('staff_override');
          const staffName = staffObj.display_name || staffObj.name || 'Staff';
          setVaultStaffBadge({ id: staffObj.id || '', name: staffName, role: staffObj.role || '' });
          setNotice({ type: 'success', text: `Custody Badge Verified: ${staffName}` });
          recordScanTelemetry({
            venueId,
            eventType: 'player_box_qr_custody',
            message: `Player Box Staff Custody Verified: ${staffName}`,
            metadata: { staff_id: staffObj.id || null },
          });
        } catch {
          playScanTone('error');
          setNotice({ type: 'error', text: 'Could Not Verify Staff Custody Badge' });
        }
        return;
      }
      if (isMemberCardScan(parsed)) {
        const cardCode = parsed.code || parsed.raw;
        if (!cardCode) return;
        event.preventDefault();
        try {
          const res = await commanderFetch('/api/commander/members/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ qr_code: cardCode, venue_id: venueId, record_visit: false }),
          });
          const json = await readJson(res);
          const member = apiData(json).member;
          if (!res.ok || !json?.success || !member?.id) {
            playScanTone('error');
            setNotice({ type: 'error', text: extractErrorMessage(json, 'Member Card Not Found') });
            return;
          }
          const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
          playScanTone('success');
          setVaultPlayerScan({ id: member.id, name: fullName });
          setDepositPlayerName(fullName);
          // The member's own box is found by member id and selected. A box
          // tied to no member under the same name is only pointed out: it is
          // never selected for the cashier, and needs an identity confirmation.
          const match = boxForMember(boxes, { memberId: member.id, playerName: fullName });
          if (match?.confirmed) {
            setDepositBoxNumber(String(match.box.box_number || ''));
            setWithdrawTargetId(match.box.id);
          }
          setNotice({
            type: match && !match.confirmed ? 'warning' : 'success',
            text: match?.confirmed
              ? `Player Verified: ${fullName} (Box #${match.box.box_number})`
              : match
                ? `Player Verified: ${fullName}. ${UNCONFIRMED_SAME_NAME}, Box #${match.box.box_number}`
                : `Player Verified: ${fullName} - Ready To Open Or Deposit`,
          });
        } catch {
          playScanTone('error');
          setNotice({ type: 'error', text: 'Could Not Verify Player Card' });
        }
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [activeTab, venueId, boxes]);

  // Tab 3 vault actions
  const handleVaultDeposit = async (e) => {
    e.preventDefault();
    if (vaultBusy) return;
    const amt = parseFloat(depositAmount);
    if (!depositBoxNumber.trim() || !depositPlayerName.trim()) {
      setNotice({ type: 'error', text: 'Enter Box Number And Player Name' });
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setNotice({ type: 'error', text: 'Enter A Valid Deposit Amount' });
      return;
    }
    setVaultBusy(true);
    try {
      const custodyTag = [
        vaultPlayerScan ? `Player QR: ${vaultPlayerScan.name}` : '',
        vaultStaffBadge ? `Staff Badge: ${vaultStaffBadge.name}` : '',
      ].filter(Boolean).join(' | ');
      const finalNote = [depositNote.trim(), custodyTag].filter(Boolean).join(' - ').slice(0, 300);
      const idemKey = `box_dep_${venueId}_${depositBoxNumber.trim()}_${Date.now()}`;
      // A deposit into an existing name-only box does not attach the scanned
      // or selected member to it unless the cashier confirmed that box's holder.
      const depositMemberId = cageMemberId({ id: vaultPlayerScan?.id }) || cageMemberId(selectedPlayer) || null;
      const depositBoxKey = depositBoxNumber.trim().toLowerCase();
      const depositTargetBox = boxes.find((b) => String(b.box_number || '').trim().toLowerCase() === depositBoxKey) || null;
      const depositAttachesMember = Boolean(depositMemberId) && (
        !depositTargetBox || !isNameOnlyRecord(depositTargetBox) || identityConfirmedBoxId === depositTargetBox.id
      );
      const res = await commanderFetch('/api/commander/cashier/player-boxes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': idemKey },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'deposit',
          box_number: depositBoxNumber.trim(),
          player_name: depositPlayerName.trim(),
          member_id: depositAttachesMember ? depositMemberId : null,
          ...(depositTargetBox && isNameOnlyRecord(depositTargetBox) && depositAttachesMember ? { identity_confirmed: true } : {}),
          amount: amt,
          note: finalNote,
          idempotency_key: idemKey,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setNotice({ type: 'error', text: extractErrorMessage(json, 'Deposit Failed') });
        return;
      }
      const data = apiData(json);
      setBoxes(asArray(data.boxes));
      setTotalVaultBalance(Number(data.total_vault_balance) || 0);
      setDepositBoxNumber('');
      setDepositAmount('');
      setDepositNote('');
      setNotice({ type: 'success', text: `Deposited ${formatCurrency(amt)} To Box #${data.box?.box_number || ''}` });
    } catch {
      setNotice({ type: 'error', text: 'Deposit Failed, Please Try Again' });
    } finally {
      setVaultBusy(false);
    }
  };

  const handleVaultWithdraw = async (box) => {
    if (vaultBusy) return;
    const amt = parseFloat(withdrawAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setNotice({ type: 'error', text: 'Enter A Valid Withdrawal Amount' });
      return;
    }
    const nameOnlyBox = isNameOnlyRecord(box);
    if (nameOnlyBox && identityConfirmedBoxId !== box.id) {
      setNotice({ type: 'error', text: 'Confirm The Player\'s Identity Before Withdrawing From This Box' });
      return;
    }
    setVaultBusy(true);
    try {
      const custodyTag = [
        vaultPlayerScan ? `Player QR: ${vaultPlayerScan.name}` : '',
        vaultStaffBadge ? `Staff Badge: ${vaultStaffBadge.name}` : '',
      ].filter(Boolean).join(' | ');
      const finalWithdrawNote = [withdrawNote.trim(), custodyTag].filter(Boolean).join(' - ').slice(0, 300);
      const idemKey = `box_wdr_${venueId}_${box.box_number}_${Date.now()}`;
      const res = await commanderFetch('/api/commander/cashier/player-boxes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': idemKey },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'withdraw',
          box_id: box.id,
          box_number: box.box_number,
          ...(nameOnlyBox ? { identity_confirmed: true } : {}),
          amount: amt,
          note: finalWithdrawNote,
          idempotency_key: idemKey,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setNotice({ type: 'error', text: extractErrorMessage(json, 'Withdrawal Failed') });
        return;
      }
      const data = apiData(json);
      setBoxes(asArray(data.boxes));
      setTotalVaultBalance(Number(data.total_vault_balance) || 0);
      setIdentityConfirmedBoxId(null);
      setWithdrawTargetId(null);
      setWithdrawAmount('');
      setWithdrawNote('');
      setNotice({ type: 'success', text: `Withdrew ${formatCurrency(amt)} From Box #${box.box_number}` });
    } catch {
      setNotice({ type: 'error', text: 'Withdrawal Failed, Please Try Again' });
    } finally {
      setVaultBusy(false);
    }
  };

  const handleVaultCloseBox = async (box) => {
    if (vaultBusy) return;
    const nameOnlyBox = isNameOnlyRecord(box);
    if (nameOnlyBox && identityConfirmedBoxId !== box.id) {
      setNotice({ type: 'error', text: 'Confirm The Player\'s Identity Before Closing This Box' });
      return;
    }
    setVaultBusy(true);
    try {
      const res = await commanderFetch('/api/commander/cashier/player-boxes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'close',
          box_id: box.id,
          box_number: box.box_number,
          ...(nameOnlyBox ? { identity_confirmed: true } : {}),
          note: 'Box Closed At Cage',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setNotice({ type: 'error', text: extractErrorMessage(json, 'Failed To Close Box') });
        return;
      }
      const data = apiData(json);
      setBoxes(asArray(data.boxes));
      setTotalVaultBalance(Number(data.total_vault_balance) || 0);
      setIdentityConfirmedBoxId(null);
      setConfirmCloseBoxId(null);
      setNotice({ type: 'success', text: `Box #${box.box_number} Closed` });
    } catch {
      setNotice({ type: 'error', text: 'Failed To Close Box' });
    } finally {
      setVaultBusy(false);
    }
  };

  const handlePrintCustodyReceipt = (box) => {
    const historyRows = asArray(box.history).slice(-10).map((h) => [
      h.at ? new Date(h.at).toLocaleString() : '',
      String(h.action || '').toUpperCase(),
      formatCurrency(h.amount || 0),
      h.actor || 'Staff',
      h.note || '',
    ]);
    const opened = openPrintReport({
      title: `Player Chip Vault Custody Receipt - Box #${box.box_number}`,
      subtitle: `Player: ${box.player_name}`,
      venueName: venueName || 'Club Commander Cage',
      summaryPairs: [
        { label: 'Box Number', value: `#${box.box_number}` },
        { label: 'Player Name', value: box.player_name || 'Unknown' },
        { label: 'Current Balance', value: formatCurrency(box.balance || 0) },
        { label: 'Status', value: box.status === 'closed' ? 'Closed' : 'Active' },
      ],
      sections: [
        {
          title: 'Custody Activity Log',
          headers: ['Timestamp', 'Action', 'Amount', 'Cage Staff', 'Notes'],
          rows: historyRows,
        },
      ],
      notice: 'Player And Cage Staff Signatures Confirm Custody Balance Shown Above.',
    });
    if (!opened) {
      setNotice({ type: 'error', text: 'Pop-Up Blocked, Allow Pop-Ups To Print' });
    }
  };

  const activeBoxes = boxes.filter((b) => b.status !== 'closed');
  const displayedBoxes = showClosedBoxes ? boxes : activeBoxes;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/75"
      role="dialog"
      aria-modal="true"
      aria-label="Cage Compliance And Tools Drawer"
      onClick={onClose}
    >
      <div
        ref={sheetRef} tabIndex={-1}
        className="w-full max-w-2xl h-full bg-[#040D18] border-l border-[#445E77] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="px-5 py-4 bg-[#0A1829] border-b border-[#445E77] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[#F2F7FF]">Cage Tools &amp; Title 31 Compliance</h2>
              <p className="text-xs text-[#BDD0E2]">
                {t31Date ? `Business Date: ${t31Date}` : 'Live Cage Compliance Suite'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Cage Tools Drawer"
            className="p-2 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] hover:text-[#F2F7FF]"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 py-2.5 bg-[#0A1829] border-b border-[#2A4560] grid grid-cols-3 gap-2">
          {[
            {
              id: 'title31',
              label: 'Title 31 Compliance',
              Icon: ShieldAlert,
              badge: t31Counts.ctr + t31Counts.mtl,
              badgeTone: t31Counts.ctr > 0 ? 'bg-[#EF4444] text-white' : 'bg-[#1054AE] text-white',
            },
            {
              id: 'counter',
              label: 'Denomination Counter',
              Icon: Calculator,
              badge: 0,
            },
            {
              id: 'vault',
              label: 'Player Chip Vault',
              Icon: Vault,
              badge: activeBoxes.length,
              badgeTone: 'bg-[#1054AE] text-white',
            },
          ].map(({ id, label, Icon, badge, badgeTone }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`px-3 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors ${
                  isActive
                    ? 'bg-[#0C55C0] border-[#1054AE] text-[#F2F7FF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
                {badge > 0 && (
                  <span className={`px-1.5 py-0.5 rounded-full text-xs font-extrabold ${badgeTone}`}>
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Inline Notice Banner */}
        {notice && (
          <div
            role="status"
            className={`mx-4 mt-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
              notice.type === 'success'
                ? 'bg-[#0C55C0]/15 text-[#F2F7FF] border-[#1054AE]/40'
                : 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40'
            }`}
          >
            {notice.type === 'success'
              ? <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              : <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />}
            <span>{notice.text}</span>
          </div>
        )}

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* === TAB 1: TITLE 31 COMPLIANCE === */}
          {activeTab === 'title31' && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="p-3 rounded-xl bg-[#0A1829] border border-[#EF4444]/45">
                  <p className="text-xs font-semibold text-[#BDD0E2]">CTR Alerts (Over $10,000)</p>
                  <p className="text-2xl font-black text-[#EF4444] mt-1">{t31Counts.ctr}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/45">
                  <p className="text-xs font-semibold text-[#BDD0E2]">MTL Alerts (&ge; $3,000)</p>
                  <p className="text-2xl font-black text-[#F2F7FF] mt-1">{t31Counts.mtl}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/45">
                  <p className="text-xs font-semibold text-[#BDD0E2]">Watch List (&ge; $2,000)</p>
                  <p className="text-2xl font-black text-[#F2F7FF] mt-1">{t31Counts.watch}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setT31ShowAll((v) => !v)}
                    className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                  >
                    {t31ShowAll ? 'Show Flagged Only' : 'Show All Cash Players'}
                  </button>
                  <button
                    type="button"
                    onClick={loadTitle31}
                    disabled={t31Loading}
                    className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF] inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${t31Loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Refresh
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleExportTitle31Csv}
                  disabled={t31Players.length === 0}
                  className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Export Title 31 CSV
                </button>
              </div>

              {t31Error && (
                <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
                  {t31Error}
                </div>
              )}

              {t31Loading ? (
                <div className="py-12 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
                </div>
              ) : visibleT31Players.length === 0 ? (
                <div className="p-6 rounded-xl bg-[#0A1829] border border-[#2A4560] text-center">
                  <p className="text-sm font-semibold text-[#F2F7FF]">No Title 31 Thresholds Triggered Today</p>
                  <p className="text-xs text-[#9FB3C8] mt-1">
                    Players Reaching $2,000 Watch Or $3,000 MTL, Or Over $10,000 CTR (Cash In Or Cash Out), Appear Here Automatically.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {visibleT31Players.map((p) => {
                    const tier = p.tier && p.tier !== 'standard' ? p.tier : classifyTitle31Tier(p.cash_in, p.cash_out);
                    const badge = getTierBadgeMeta(tier);
                    return (
                      <div
                        key={p.player_key || p.player_name}
                        className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-bold text-[#F2F7FF] truncate">{p.player_name}</p>
                            <span className={`px-2 py-0.5 rounded-md text-xs font-bold ${badge.classes}`}>
                              {badge.label}
                            </span>
                          </div>
                          <p className="text-xs text-[#9FB3C8] mt-1">
                            Cash In: <strong className="text-[#F2F7FF]">{formatCurrency(p.cash_in || 0)}</strong>
                            {' • '}
                            Cash Out: <strong className="text-[#EF4444]">{formatCurrency(p.cash_out || 0)}</strong>
                            {' • '}
                            {p.transaction_count || 0} Transactions
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-xs text-[#9FB3C8]">Total Cash</p>
                          <p className="text-lg font-black text-[#F2F7FF]">{formatCurrency(p.total_cash || 0)}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* === TAB 2: DENOMINATION COUNTER === */}
          {activeTab === 'counter' && (
            <div className="space-y-4">
              {/* Blind Count Mode Header Toggle */}
              <div className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
                blindMode
                  ? 'bg-[#0C55C0]/20 border-[#1054AE]/50'
                  : 'bg-[#0A1829] border-[#445E77]'
              }`}>
                <div className="flex items-center gap-2.5 min-w-0">
                  {blindMode
                    ? <EyeOff className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                    : <Eye className="w-4 h-4 text-[#F2F7FF] shrink-0" aria-hidden="true" />}
                  <div>
                    <p className="text-xs font-bold text-[#F2F7FF]">
                      {blindMode ? 'Blind Count Mode Active' : 'Standard Count Mode'}
                    </p>
                    <p className="text-xs text-[#9FB3C8]">
                      {blindMode
                        ? 'System Expected Balance Hidden Until Count Is Submitted'
                        : 'Enable Blind Count Mode To Hide Expected Cage Balance While Counting'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleToggleBlindMode}
                  aria-pressed={blindMode}
                  className={`px-3 py-2 rounded-lg text-xs font-bold border inline-flex items-center gap-1.5 transition-colors ${
                    blindMode
                      ? 'bg-[#1054AE] text-white border-[#1054AE]'
                      : 'bg-[#132A42] text-[#F2F7FF] border-[#445E77]'
                  }`}
                >
                  {blindMode ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
                  Blind Count Mode
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
                  <p className="text-xs text-[#9FB3C8]">Chip Tray Total</p>
                  <p className="text-xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(chipTrayTotal)}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#0A1829] border border-[#445E77]">
                  <p className="text-xs text-[#9FB3C8]">Cash Bills Total</p>
                  <p className="text-xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(cashDrawerTotal)}</p>
                </div>
                <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]">
                  <p className="text-xs text-[#F2F7FF]">Physical Count Total</p>
                  <p className="text-xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(grandTrayTotal)}</p>
                </div>
              </div>

              {!blindMode ? (
                <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex-1 min-w-[180px]">
                    <label htmlFor="expected-bank-input" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Expected Bank Amount
                    </label>
                    <input
                      id="expected-bank-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={expectedInput}
                      onChange={(e) => setExpectedInput(e.target.value)}
                      placeholder="Enter Expected Bank"
                      className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-sm font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-[#9FB3C8]">Variance Vs Expected Bank</p>
                    <p
                      className={`text-xl font-black ${
                        bankVariance === 0
                          ? 'text-[#F2F7FF]'
                          : bankVariance > 0
                            ? 'text-[#F2F7FF]'
                            : 'text-[#EF4444]'
                      }`}
                    >
                      {bankVariance > 0 ? '+' : ''}{formatCurrency(bankVariance)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetCounter}
                    className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Reset Counter
                  </button>
                </div>
              ) : !blindSubmitted ? (
                <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-[#F2F7FF]">System Expected Balance Hidden</p>
                    <p className="text-xs text-[#9FB3C8] mt-0.5">
                      Count Physical Chips And Bills Below, Then Submit To Reveal Variance.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleResetCounter}
                      className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      Reset Counter
                    </button>
                    <button
                      type="button"
                      onClick={handleSubmitBlindCount}
                      className="px-4 py-2 rounded-lg bg-[#0C55C0] border border-[#1054AE] text-xs font-bold text-[#F2F7FF] inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Submit Blind Count
                    </button>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#0A1829] border border-[#1054AE]/50 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                      Blind Count Reveal: Expected Vs Physical
                    </h3>
                    <button
                      type="button"
                      onClick={handleResetCounter}
                      className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#BDD0E2] inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      New Blind Count
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Expected Balance</p>
                      <p className="text-lg font-black text-[#F2F7FF] mt-0.5">
                        {formatCurrency(blindResult?.expectedTotal || 0)}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl bg-[#040D18] border border-[#2A4560]">
                      <p className="text-xs text-[#9FB3C8]">Physical Count</p>
                      <p className="text-lg font-black text-[#F2F7FF] mt-0.5">
                        {formatCurrency(blindResult?.physicalTotal || 0)}
                      </p>
                    </div>
                    <div className={`p-3 rounded-xl border ${
                      blindResult?.status === 'balanced'
                        ? 'bg-[#0C55C0]/15 border-[#1054AE]/40'
                        : blindResult?.status === 'over'
                          ? 'bg-[#1054AE]/15 border-[#1054AE]/40'
                          : 'bg-[#EF4444]/15 border-[#EF4444]/40'
                    }`}>
                      <p className="text-xs text-[#BDD0E2]">
                        {blindResult?.status === 'balanced'
                          ? 'Balanced'
                          : blindResult?.status === 'over'
                            ? 'Over Variance'
                            : 'Short Variance'}
                      </p>
                      <p className={`text-lg font-black mt-0.5 ${
                        blindResult?.status === 'balanced'
                          ? 'text-[#F2F7FF]'
                          : blindResult?.status === 'over'
                            ? 'text-[#F2F7FF]'
                            : 'text-[#EF4444]'
                      }`}>
                        {(blindResult?.variance || 0) > 0 ? '+' : ''}
                        {formatCurrency(blindResult?.variance || 0)}
                      </p>
                    </div>
                  </div>

                  {blindResult?.requiresManagerSignoff && (
                    <div className="p-3 rounded-xl bg-[#040D18] border border-[#EF4444]/45 space-y-2.5">
                      {managerCoSign ? (
                        <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#F2F7FF]">
                          <span className="inline-flex items-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                            Manager Co-Sign Verified: {managerCoSign.name}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#0C55C0]/15 border border-[#1054AE]/40 uppercase">
                            {managerCoSign.role}
                          </span>
                        </div>
                      ) : (
                        <form onSubmit={handleVerifyManagerCoSign} className="space-y-2">
                          <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
                            <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>Manager PIN Co-Sign Required For Non-Zero Variance</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="password"
                              inputMode="numeric"
                              maxLength={STAFF_PIN_ENTRY_MAX}
                              value={managerPin}
                              onChange={(e) => {
                                setManagerPinError('');
                                setManagerPin(e.target.value.replace(/\D/g, '').slice(0, STAFF_PIN_ENTRY_MAX));
                              }}
                              placeholder="Manager PIN (4 Digits)"
                              aria-label="Manager Co-Sign PIN"
                              autoComplete="off"
                              className="flex-1 min-w-[160px] bg-[#132A42] border border-[#5A7590] rounded-lg px-3 py-2 text-xs font-bold tracking-widest text-center text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                            />
                            <button
                              type="submit"
                              disabled={managerPinBusy || managerPin.length !== STAFF_PIN_ENTRY_MAX}
                              className="px-4 py-2 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                              {managerPinBusy
                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                : <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />}
                              Co-Sign Variance
                            </button>
                          </div>
                          {managerPinError && (
                            <p className="text-xs font-semibold text-[#EF4444]">{managerPinError}</p>
                          )}
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Poker Chips */}
              <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-2">
                <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Poker Chips</h3>
                {CHIP_DENOMINATIONS.map((d) => {
                  const qty = Number(denomCounts[d.key]) || 0;
                  const sub = qty * d.value;
                  return (
                    <div key={d.key} className="flex items-center justify-between gap-2 py-1.5 border-b border-[#132A42] last:border-b-0">
                      <span className="text-xs font-bold text-[#F2F7FF] w-28">{d.label}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Decrease ${d.label}`}
                          onClick={() => adjustDenomCount(d.key, -1)}
                          className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                        >
                          <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <input
                          type="number"
                          min="0"
                          aria-label={`${d.label} Count`}
                          value={qty === 0 ? '' : qty}
                          placeholder="0"
                          onChange={(e) => setDenomExact(d.key, e.target.value)}
                          className="w-20 bg-[#132A42] border border-[#445E77] rounded-lg px-2 py-1.5 text-center text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                        />
                        <button
                          type="button"
                          aria-label={`Increase ${d.label}`}
                          onClick={() => adjustDenomCount(d.key, 1)}
                          className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => adjustDenomCount(d.key, 20)}
                          className="px-2 h-8 rounded-lg bg-[#0C55C0]/30 border border-[#1054AE]/50 text-xs font-bold text-[#F2F7FF]"
                        >
                          +20
                        </button>
                      </div>
                      <span className="text-xs font-bold text-[#F2F7FF] w-24 text-right">{formatCurrency(sub)}</span>
                    </div>
                  );
                })}
              </div>

              {/* Cash Bills */}
              <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-2">
                <h3 className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">Cash Bills</h3>
                {BILL_DENOMINATIONS.map((d) => {
                  const qty = Number(denomCounts[d.key]) || 0;
                  const sub = qty * d.value;
                  return (
                    <div key={d.key} className="flex items-center justify-between gap-2 py-1.5 border-b border-[#132A42] last:border-b-0">
                      <span className="text-xs font-bold text-[#F2F7FF] w-28">{d.label}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={`Decrease ${d.label}`}
                          onClick={() => adjustDenomCount(d.key, -1)}
                          className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                        >
                          <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <input
                          type="number"
                          min="0"
                          aria-label={`${d.label} Count`}
                          value={qty === 0 ? '' : qty}
                          placeholder="0"
                          onChange={(e) => setDenomExact(d.key, e.target.value)}
                          className="w-20 bg-[#132A42] border border-[#445E77] rounded-lg px-2 py-1.5 text-center text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                        />
                        <button
                          type="button"
                          aria-label={`Increase ${d.label}`}
                          onClick={() => adjustDenomCount(d.key, 1)}
                          className="w-8 h-8 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <span className="text-xs font-bold text-[#F2F7FF] w-24 text-right">{formatCurrency(sub)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* === TAB 3: PLAYER CHIP VAULT === */}
          {activeTab === 'vault' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#1054AE]/50">
                  <p className="text-xs text-[#BDD0E2]">Total Vault Balance</p>
                  <p className="text-2xl font-black text-[#F2F7FF] mt-0.5">{formatCurrency(totalVaultBalance)}</p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] flex items-center justify-between">
                  <div>
                    <p className="text-xs text-[#BDD0E2]">Active Safety Boxes</p>
                    <p className="text-2xl font-black text-[#F2F7FF] mt-0.5">{activeBoxes.length}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowClosedBoxes((v) => !v)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#F2F7FF]"
                  >
                    {showClosedBoxes ? 'Hide Closed' : 'Show Closed'}
                  </button>
                </div>
              </div>

              {/* 2-Scan Player Box Dual-Custody Verification Strip */}
              <div
                data-testid="player-box-dual-custody-strip"
                className="p-3 rounded-xl bg-[#0A1829] border border-[#2A4560] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`px-2 py-1 rounded-lg border font-bold ${vaultPlayerScan ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]' : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'}`}>
                    {vaultPlayerScan ? `1. Player QR: ${vaultPlayerScan.name}` : '1. Scan Player Card QR'}
                  </span>
                  <span className={`px-2 py-1 rounded-lg border font-bold ${vaultStaffBadge ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]' : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'}`}>
                    {vaultStaffBadge ? `2. Staff Badge: ${vaultStaffBadge.name}` : '2. Scan Cashier Badge QR'}
                  </span>
                </div>
                {(vaultPlayerScan || vaultStaffBadge) && (
                  <button
                    type="button"
                    onClick={() => { setVaultPlayerScan(null); setVaultStaffBadge(null); }}
                    className="px-2 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-[11px] font-semibold text-[#BDD0E2]"
                  >
                    Clear Custody
                  </button>
                )}
              </div>

              {/* Deposit / Open Box Form */}
              <form onSubmit={handleVaultDeposit} className="p-4 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-3">
                <h3 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-1.5">
                  <ArrowDownLeft className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  Deposit To Safety Box
                </h3>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="vault-box-num" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Box Number
                    </label>
                    <input
                      id="vault-box-num"
                      type="text"
                      value={depositBoxNumber}
                      onChange={(e) => setDepositBoxNumber(e.target.value)}
                      placeholder="Box # (E.G. 12)"
                      className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label htmlFor="vault-player-name" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Player Name
                    </label>
                    <input
                      id="vault-player-name"
                      type="text"
                      value={depositPlayerName}
                      onChange={(e) => setDepositPlayerName(e.target.value)}
                      placeholder="Player Full Name"
                      className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="vault-deposit-amt" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Deposit Amount
                    </label>
                    <input
                      id="vault-deposit-amt"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={depositAmount}
                      onChange={(e) => setDepositAmount(e.target.value)}
                      placeholder="Amount ($)"
                      className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                  <div>
                    <label htmlFor="vault-deposit-note" className="block text-xs font-semibold text-[#BDD0E2] mb-1">
                      Custody Notes
                    </label>
                    <input
                      id="vault-deposit-note"
                      type="text"
                      value={depositNote}
                      onChange={(e) => setDepositNote(e.target.value)}
                      placeholder="Chip Breakdown Or Note"
                      className="w-full bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={vaultBusy}
                  className="w-full py-2.5 rounded-xl bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {vaultBusy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Plus className="w-4 h-4" aria-hidden="true" />}
                  Record Vault Deposit
                </button>
              </form>

              {boxesError && (
                <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">
                  {boxesError}
                </div>
              )}

              {boxesLoading ? (
                <div className="py-10 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
                </div>
              ) : displayedBoxes.length === 0 ? (
                <div className="p-6 rounded-xl bg-[#0A1829] border border-[#2A4560] text-center">
                  <p className="text-sm font-semibold text-[#F2F7FF]">No Active Player Boxes</p>
                  <p className="text-xs text-[#9FB3C8] mt-1">
                    Deposit Front-Money Or Safety Box Chips Above To Track Custody.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {displayedBoxes.map((box) => {
                    const isClosed = box.status === 'closed';
                    const isWithdrawing = withdrawTargetId === box.id;
                    const isConfirmingClose = confirmCloseBoxId === box.id;
                    return (
                      <div
                        key={box.id || box.box_number}
                        className="p-3.5 rounded-xl bg-[#0A1829] border border-[#445E77] space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF]">
                                Box #{box.box_number}
                              </span>
                              <p className="text-sm font-bold text-[#F2F7FF]">{box.player_name}</p>
                              {!isClosed && isNameOnlyRecord(box) && (
                                <span data-testid="box-name-only" className="text-xs font-semibold text-[#EF4444]">
                                  {UNCONFIRMED_SAME_NAME}
                                </span>
                              )}
                              {isClosed && (
                                <span className="px-2 py-0.5 rounded bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold">
                                  Closed
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#9FB3C8] mt-1">
                              Updated By {box.updated_by || 'Staff'}
                              {box.updated_at ? ` • ${new Date(box.updated_at).toLocaleString()}` : ''}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-xs text-[#9FB3C8]">Box Balance</p>
                            <p className="text-lg font-black text-[#F2F7FF]">{formatCurrency(box.balance || 0)}</p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {!isClosed && isNameOnlyRecord(box) && (
                            <label className="flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#EF4444]">
                              <input
                                type="checkbox"
                                checked={identityConfirmedBoxId === box.id}
                                onChange={(e) => setIdentityConfirmedBoxId(e.target.checked ? box.id : null)}
                              />
                              I Confirmed This Player&apos;s Identity
                            </label>
                          )}
                          {!isClosed && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setWithdrawTargetId(isWithdrawing ? null : box.id);
                                  setWithdrawAmount('');
                                  setWithdrawNote('');
                                  setConfirmCloseBoxId(null);
                                }}
                                className="px-3 py-1.5 rounded-lg bg-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1"
                              >
                                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                                Withdraw
                              </button>
                              {isConfirmingClose ? (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={vaultBusy}
                                    onClick={() => handleVaultCloseBox(box)}
                                    className="px-3 py-1.5 rounded-lg bg-[#EF4444] text-[#F2F7FF] text-xs font-bold"
                                  >
                                    Confirm Close Box
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmCloseBoxId(null)}
                                    className="px-2.5 py-1.5 rounded-lg bg-[#132A42] text-[#BDD0E2] text-xs font-semibold"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmCloseBoxId(box.id);
                                    setWithdrawTargetId(null);
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold inline-flex items-center gap-1"
                                >
                                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                                  Close Box
                                </button>
                              )}
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => handlePrintCustodyReceipt(box)}
                            className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1 ml-auto"
                          >
                            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                            Print Custody Receipt
                          </button>
                        </div>

                        {isWithdrawing && !isClosed && (
                          <div className="pt-2.5 border-t border-[#2A4560] grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="number"
                              min="0.01"
                              max={box.balance || 0}
                              step="0.01"
                              value={withdrawAmount}
                              onChange={(e) => setWithdrawAmount(e.target.value)}
                              placeholder="Withdrawal Amount"
                              aria-label="Withdrawal Amount"
                              className="bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                            />
                            <input
                              type="text"
                              value={withdrawNote}
                              onChange={(e) => setWithdrawNote(e.target.value)}
                              placeholder="Withdrawal Note"
                              aria-label="Withdrawal Note"
                              className="bg-[#132A42] border border-[#445E77] rounded-lg px-3 py-2 text-xs text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                            />
                            <button
                              type="button"
                              disabled={vaultBusy}
                              onClick={() => handleVaultWithdraw(box)}
                              className="py-2 px-3 rounded-lg bg-[#1054AE] text-white text-xs font-extrabold disabled:opacity-50"
                            >
                              Confirm Withdrawal
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
