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
import dynamic from 'next/dynamic';
import { ShieldAlert, Calculator, Vault, Package, Lock, X, CheckCircle2, AlertTriangle } from 'lucide-react';
import { cageFetch as commanderFetch } from '../../../lib/commander/cageFetch';
import { apiData, asArray, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { ATTEMPT_UNKNOWN_TEXT, createMoneyAttempts } from '../../../lib/commander/moneyAttempt';
import { sendMoneyAttempt } from '../../../lib/commander/moneyAttemptSend';
import { generateCashierUuid } from './cashierPageBasics';
import { downloadCsv, openPrintReport } from '../../../lib/commander/reportExport';
import { extractErrorMessage, formatCurrency } from './cashierUtils';
import { HARDWARE_SCAN_EVENT, isMemberCardScan, isStaffBadgeScan } from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { MANAGER_ROLES, hasRole } from '../../../lib/commander/roleGuard';
import { STAFF_PIN_ENTRY_MAX } from '../../../lib/commander/staffPinRules';
import { UNCONFIRMED_SAME_NAME, boxForMember, cageMemberId, isNameOnlyRecord } from './cageMemberIdentity';
import { CHIP_DENOMINATIONS, BILL_DENOMINATIONS, calculateDenominationTotal, evaluateBlindCageCount, classifyTitle31Tier } from './cageComplianceRules';
import CageTitle31Tab from './CageTitle31Tab';
import CageDenominationCounterTab from './CageDenominationCounterTab';
import CagePlayerChipVaultTab from './CagePlayerChipVaultTab';
import { SatinButton, SatinDialog } from '../shared/Satin';
import dlg from './CashierDialogs.module.css';

const AbandonedChipBagsPanel = dynamic(() => import('./AbandonedChipBagsPanel'), { ssr: false });
const PhysicalSafeLockersPanel = dynamic(() => import('./PhysicalSafeLockersPanel'), { ssr: false });
const CounterfeitSerialRadarBanner = dynamic(() => import('./CounterfeitSerialRadarBanner'), { ssr: false });
const FinancialHoldsConsolePanel = dynamic(() => import('./FinancialHoldsConsolePanel'), { ssr: false });

// Outside the component: closing the drawer after a lost answer keeps the key.
const boxAttempts = createMoneyAttempts(() => `box_${generateCashierUuid()}`);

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
  const [activeTab, setActiveTab] = useState(initialTab);
  const [notice, setNotice] = useState(null);
  const [showCounterfeitQuickReport, setShowCounterfeitQuickReport] = useState(false);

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
      // A deposit into an existing name-only box does not attach the scanned
      // or selected member to it unless the cashier confirmed that box's holder.
      const depositMemberId = cageMemberId({ id: vaultPlayerScan?.id }) || cageMemberId(selectedPlayer) || null;
      const depositBoxKey = depositBoxNumber.trim().toLowerCase();
      const depositTargetBox = boxes.find((b) => String(b.box_number || '').trim().toLowerCase() === depositBoxKey
        && String(b.status || '').toLowerCase() !== 'closed') || null;
      const depositAttachesMember = Boolean(depositMemberId) && (
        !depositTargetBox || !isNameOnlyRecord(depositTargetBox) || identityConfirmedBoxId === depositTargetBox.id
      );
      const { ok, known, json } = await sendMoneyAttempt(boxAttempts, ['deposit', venueId, depositBoxKey, depositPlayerName.trim(), amt], async (key) => {
        const res = await commanderFetch('/api/commander/cashier/player-boxes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
          body: JSON.stringify({
            venue_id: venueId,
            action: 'deposit',
            box_number: depositBoxNumber.trim(),
            player_name: depositPlayerName.trim(),
            member_id: depositAttachesMember ? depositMemberId : null,
            ...(depositTargetBox && isNameOnlyRecord(depositTargetBox) && depositAttachesMember ? { identity_confirmed: true } : {}),
            amount: amt,
            note: finalNote,
          }),
        });
        return { res, json: await readJson(res) };
      });
      if (!ok) {
        setNotice({ type: 'error', text: known ? extractErrorMessage(json, 'Deposit Failed') : ATTEMPT_UNKNOWN_TEXT });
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
      const { ok, known, json } = await sendMoneyAttempt(boxAttempts, ['withdraw', venueId, box.id, amt], async (key) => {
        const res = await commanderFetch('/api/commander/cashier/player-boxes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
          body: JSON.stringify({
            venue_id: venueId,
            action: 'withdraw',
            box_id: box.id,
            box_number: box.box_number,
            ...(nameOnlyBox ? { identity_confirmed: true } : {}),
            amount: amt,
            note: finalWithdrawNote,
          }),
        });
        return { res, json: await readJson(res) };
      });
      if (!ok) {
        setNotice({ type: 'error', text: known ? extractErrorMessage(json, 'Withdrawal Failed') : ATTEMPT_UNKNOWN_TEXT });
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
      const { ok, known, json } = await sendMoneyAttempt(boxAttempts, ['close', venueId, box.id, box.updated_at || null], async (key) => {
        const res = await commanderFetch('/api/commander/cashier/player-boxes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Idempotency-Key': key },
          body: JSON.stringify({
            venue_id: venueId,
            action: 'close',
            box_id: box.id,
            box_number: box.box_number,
            ...(nameOnlyBox ? { identity_confirmed: true } : {}),
            note: 'Box Closed At Cage',
          }),
        });
        return { res, json: await readJson(res) };
      });
      if (!ok) {
        setNotice({ type: 'error', text: known ? extractErrorMessage(json, 'Failed To Close Box') : ATTEMPT_UNKNOWN_TEXT });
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
    <SatinDialog
      id="cashier-cage-compliance-drawer"
      onDismiss={onClose}
      disableEscape
      label="Cage Compliance And Tools Drawer"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimDrawer}`}
      sheetClassName={dlg.sheetDrawer}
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
        <div className="px-4 py-2.5 bg-[#0A1829] border-b border-[#2A4560] grid grid-cols-2 sm:grid-cols-5 gap-2">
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
            {
              id: 'holds',
              label: 'Financial Holds',
              Icon: Lock,
              badge: 0,
            },
            {
              id: 'custody',
              label: 'Seal Bags & Lockers',
              Icon: Package,
              badge: 0,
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
            <CageTitle31Tab
              t31Loading={t31Loading} t31Error={t31Error} t31Players={t31Players} t31Counts={t31Counts}
              t31ShowAll={t31ShowAll} setT31ShowAll={setT31ShowAll} loadTitle31={loadTitle31}
              visibleT31Players={visibleT31Players} handleExportTitle31Csv={handleExportTitle31Csv}
            />

          )}

          {/* === TAB 2: DENOMINATION COUNTER === */}
          {activeTab === 'counter' && (
            <CageDenominationCounterTab
              denomCounts={denomCounts} expectedInput={expectedInput} setExpectedInput={setExpectedInput}
              blindMode={blindMode} blindSubmitted={blindSubmitted} blindResult={blindResult}
              managerPin={managerPin} setManagerPin={setManagerPin} managerPinError={managerPinError}
              setManagerPinError={setManagerPinError} managerPinBusy={managerPinBusy}
              managerCoSign={managerCoSign} chipTrayTotal={chipTrayTotal} cashDrawerTotal={cashDrawerTotal}
              grandTrayTotal={grandTrayTotal} bankVariance={bankVariance} adjustDenomCount={adjustDenomCount}
              setDenomExact={setDenomExact} handleToggleBlindMode={handleToggleBlindMode}
              handleResetCounter={handleResetCounter} handleSubmitBlindCount={handleSubmitBlindCount}
              handleVerifyManagerCoSign={handleVerifyManagerCoSign}
            />

          )}

          {/* === TAB 3: PLAYER CHIP VAULT === */}
          {activeTab === 'vault' && (
            <CagePlayerChipVaultTab
              boxesLoading={boxesLoading} boxesError={boxesError} totalVaultBalance={totalVaultBalance}
              vaultBusy={vaultBusy} showClosedBoxes={showClosedBoxes} setShowClosedBoxes={setShowClosedBoxes}
              depositBoxNumber={depositBoxNumber} setDepositBoxNumber={setDepositBoxNumber}
              depositPlayerName={depositPlayerName} setDepositPlayerName={setDepositPlayerName}
              depositAmount={depositAmount} setDepositAmount={setDepositAmount} depositNote={depositNote}
              setDepositNote={setDepositNote} withdrawTargetId={withdrawTargetId}
              setWithdrawTargetId={setWithdrawTargetId} identityConfirmedBoxId={identityConfirmedBoxId}
              setIdentityConfirmedBoxId={setIdentityConfirmedBoxId} withdrawAmount={withdrawAmount}
              setWithdrawAmount={setWithdrawAmount} withdrawNote={withdrawNote}
              setWithdrawNote={setWithdrawNote} confirmCloseBoxId={confirmCloseBoxId}
              setConfirmCloseBoxId={setConfirmCloseBoxId} vaultPlayerScan={vaultPlayerScan}
              setVaultPlayerScan={setVaultPlayerScan} vaultStaffBadge={vaultStaffBadge}
              setVaultStaffBadge={setVaultStaffBadge} handleVaultDeposit={handleVaultDeposit}
              handleVaultWithdraw={handleVaultWithdraw} handleVaultCloseBox={handleVaultCloseBox}
              handlePrintCustodyReceipt={handlePrintCustodyReceipt} activeBoxes={activeBoxes}
              displayedBoxes={displayedBoxes}
            />

          )}

          {/* === TAB 3B: CASHIER FINANCIAL HOLDS CONSOLE === */}
          {activeTab === 'holds' && venueId && (
            <FinancialHoldsConsolePanel venueId={venueId} selectedPlayer={selectedPlayer} />
          )}

          {/* === TAB 4: SEAL BAGS, SAFE LOCKERS & COUNTERFEIT QUICK-REPORT === */}
          {activeTab === 'custody' && venueId && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#0D192E] border border-[#1E3A5F]">
                <div className="text-xs">
                  <div className="font-bold text-[#F2F7FF]">Counterfeit Bill Serial Quick-Report &amp; Sister-Club Flash</div>
                  <div className="text-[#BDD0E2]">Check Or Broadcast Rejected Federal Reserve Bill Serial Prefixes Without Leaving The Cage.</div>
                </div>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowCounterfeitQuickReport((v) => !v)}
                  className="min-h-[44px] px-3.5 text-xs font-semibold"
                >
                  {showCounterfeitQuickReport ? 'Hide Counterfeit Console' : 'Counterfeit Bill Quick-Report'}
                </SatinButton>
              </div>
              {showCounterfeitQuickReport && (
                <CounterfeitSerialRadarBanner venueId={venueId} allowReportWhenEmpty={true} />
              )}
              <AbandonedChipBagsPanel venueId={venueId} />
              <PhysicalSafeLockersPanel venueId={venueId} />
            </div>
          )}
        </div>
    </SatinDialog>
  );
}
