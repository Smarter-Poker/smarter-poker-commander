/**
 * KioskCompRedemptionPanel
 *
 * Self-service comp balance lookup and voucher redemption for `/commander/kiosk`:
 *  1. Member scans QR card or enters member number (POST /api/commander/members/scan, record_visit: false)
 *  2. Views live comp balance & venue redemption menu (Food & Beverage, Cash Time, Merchandise, Tournament Voucher)
 *  3. Taps Redeem -> POST /api/commander/comps/kiosk-redeem (atomic debit + thermal voucher queued)
 *  4. Displays crisp on-screen voucher code & receipt with optional thermal/browser print
 *
 * Built exclusively on #SmarterDesign Satin primitives with >= 44x44px touch targets.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber } from '../../../lib/commander/apiShape';
import { cashTimeMinutes } from '../../../lib/commander/compRules';
import { parseCardPayload } from '../../../lib/commander/nfcReader';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';
import { rt } from '../../../lib/commander/playerRewardsI18n';
import styles from './KioskCompRedemptionPanel.module.css';

const DEFAULT_MENU = [
  { key: 'food_beverage', label: 'Food & Beverage', description: 'Kitchen, Bar, Or Tableside Dining Voucher', enabled: true },
  { key: 'cash_time', label: 'Cash Time', description: 'Convert Comp Dollars Into Prepaid Table Time', enabled: true },
  { key: 'merchandise', label: 'Merchandise', description: 'Pro Shop And Club Apparel Voucher', enabled: true },
  { key: 'tournament_credit', label: 'Tournament Voucher', description: 'Apply Comp Credit Toward A Tournament Entry', enabled: true },
];

const QUICK_AMOUNTS = [5, 10, 20, 25, 50];

export function isKioskCompQrScan(raw) {
  const token = parseCardPayload(raw);
  if (!token || token.length > 300) return false;
  return /^CMD-\d+-[A-Za-z0-9_-]{4,}$/i.test(token) || /^CMDV2\./i.test(token);
}

export function scrubKioskStaffStorage(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return;
  try {
    for (const k of ['commander_staff', 'commander_token', 'smarter-poker-auth', 'commander_staff_override']) {
      try { storage.removeItem(k); } catch { /* ignore */ }
    }
    const keysToRemove = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k) continue;
      if (k.startsWith('commander_offline_qr_cache_v1_') || (k.startsWith('sb-') && k.endsWith('-auth-token'))) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      try { storage.removeItem(k); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem('commander_staff_override');
      window.sessionStorage.removeItem('commander_accounts_cache');
    } catch { /* ignore */ }
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractError(json, fallback) {
  const err = json?.error;
  if (!err) return json?.message || fallback;
  if (typeof err === 'string') return err;
  return err.message || fallback;
}

function makeIntentKey(memberId, category, amount) {
  return `kiosk-comp-${memberId}-${category}-${amount}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatMinutes(totalMins) {
  const m = Math.max(0, parseInt(totalMins, 10) || 0);
  const h = Math.floor(m / 60);
  const mins = m % 60;
  return h > 0 ? `${h}h${mins > 0 ? ` ${mins}m` : ''}` : `${mins}m`;
}

export default function KioskCompRedemptionPanel({
  venueId,
  staffHeader = '',
  deviceCredential = '',
  venueName = '',
  venueLogoUrl = '',
  scannedCode = null,
  onOpenRewards,
  lang = 'en',
  onBack,
  onStartCamera, cameraActive, cameraError, videoRef, onStopCamera,
}) {
  const [scanInput, setScanInput] = useState('');
  const [verifiedScanCode, setVerifiedScanCode] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [member, setMember] = useState(null);
  const [menu, setMenu] = useState(DEFAULT_MENU);
  const [timeBillingRate, setTimeBillingRate] = useState(0);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [amountInput, setAmountInput] = useState('');
  const [intentKey, setIntentKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [printQueueSkipped, setPrintQueueSkipped] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);

  const authHeaders = useMemo(() => {
    const base = { 'Content-Type': 'application/json' };
    if (deviceCredential) base['x-device-credential'] = deviceCredential;
    if (staffHeader) base['x-staff-session'] = staffHeader;
    return base;
  }, [staffHeader, deviceCredential]);

  const readHeaders = useMemo(() => {
    const base = {};
    if (deviceCredential) base['x-device-credential'] = deviceCredential;
    if (staffHeader) base['x-staff-session'] = staffHeader;
    return base;
  }, [staffHeader, deviceCredential]);

  // Load venue kiosk comp redemption menu and time_billing_rate
  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    const loadMenu = async () => {
      try {
        const res = await commanderFetch(`/api/commander/comps/kiosk-redeem?venue_id=${encodeURIComponent(venueId)}`, {
          headers: readHeaders,
        });
        const json = await res.json().catch(() => null);
        if (!cancelled && res.ok && json?.success) {
          const d = apiData(json);
          const list = asArray(d.menu);
          if (list.length > 0) setMenu(list);
          setTimeBillingRate(asNumber(d.time_billing_rate, 0));
        }
      } catch { /* keep default menu */ }
    };
    loadMenu();
    return () => { cancelled = true; };
  }, [venueId, readHeaders]);

  const handleLookup = useCallback(async (overrideRaw) => {
    const raw = parseCardPayload(overrideRaw !== undefined ? overrideRaw : scanInput);
    if (!raw || !venueId) return;
    onStopCamera?.();
    if (!isKioskCompQrScan(raw)) {
      setError('Please Scan Your Physical Player QR Card Or Mobile Pass. Sequential Member Numbers Are Not Accepted.');
      return;
    }
    setLookingUp(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/kiosk/comp-lookup', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ qr_code: raw, venue_id: venueId }),
      });
      const json = await res.json().catch(() => null);
      const d = apiData(json);
      if (!res.ok || !json?.success || !d?.member_id) {
        setError(extractError(json, 'Player QR Card Not Recognized. Please Scan Your Card Or See The Desk.'));
        return;
      }
      setMember({
        id: d.member_id,
        member_id: d.member_id,
        first_name: d.first_name || 'Member',
        last_initial: d.last_initial || '',
        comp_balance: asNumber(d.comp_balance, 0),
      });
      setVerifiedScanCode(raw);
      setSelectedCategory(null);
      setAmountInput('');
      setIntentKey('');
    } catch {
      setError('Unable To Look Up Member Card. Please Try Again.');
    } finally {
      setLookingUp(false);
    }
  }, [scanInput, venueId, authHeaders, onStopCamera]);

  const lastCompScanNonceRef = useRef(0);
  useEffect(() => {
    if (!scannedCode?.code || scannedCode.nonce === lastCompScanNonceRef.current) return;
    lastCompScanNonceRef.current = scannedCode.nonce;
    setScanInput(scannedCode.code);
    handleLookup(scannedCode.code);
  }, [scannedCode, handleLookup]);

  const availableBalance = Math.round(asNumber(member?.comp_balance, 0) * 100) / 100;
  const parsedAmount = Math.round((parseFloat(amountInput) || 0) * 100) / 100;
  const exceedsBalance = parsedAmount > availableBalance;
  const cashTimeDisabled = selectedCategory === 'cash_time' && timeBillingRate <= 0;
  const redeemDisabled = submitting
    || !member
    || !selectedCategory
    || !(parsedAmount > 0)
    || exceedsBalance
    || cashTimeDisabled;

  const selectCategory = (catKey) => {
    setSelectedCategory(catKey);
    setError('');
    if (member?.id && parsedAmount > 0) {
      setIntentKey(makeIntentKey(member.id, catKey, parsedAmount));
    }
  };

  const selectAmount = (val) => {
    setAmountInput(val);
    setError('');
    if (member?.id && selectedCategory) {
      setIntentKey(makeIntentKey(member.id, selectedCategory, val));
    }
  };

  const handleRedeem = async () => {
    if (redeemDisabled || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const stableKey = intentKey || makeIntentKey(member.id, selectedCategory, parsedAmount);
      if (!intentKey) setIntentKey(stableKey);
      const { isSilentAutoPrintEnabled } = await import('../../../lib/commander/escposPrinter');
      const localSilentPrint = isSilentAutoPrintEnabled();
      const scannedQr = verifiedScanCode || scanInput.trim() || '';
      const targetMemberId = member.member_id || member.id;

      const res = await commanderFetch('/api/commander/comps/kiosk-redeem', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          venue_id: venueId,
          member_id: targetMemberId,
          ...(scannedQr ? { qr_code: scannedQr } : {}),
          amount: parsedAmount,
          redemption_type: selectedCategory,
          idempotency_key: stableKey,
          skip_print_queue: localSilentPrint,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setError(extractError(json, 'Comp Redemption Could Not Be Completed. Please See The Desk.'));
        return;
      }
      const data = apiData(json);
      setPrintQueueSkipped(localSilentPrint);
      setReceipt(data);
    } catch {
      setError('Network Error While Redeeming Comps. Please Try Again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const autoPrintedVoucherRef = useRef(null);

  const handlePrintReceipt = useCallback(async (targetReceipt = null) => {
    const r = targetReceipt && typeof targetReceipt === 'object' && 'voucher_code' in targetReceipt
      ? targetReceipt
      : receipt;
    if (!r || typeof window === 'undefined') return;
    const {
      autoPrintReceipt,
      buildReceiptVerificationHtmlBlock,
      resolveReceiptVerificationUrl,
      receiptLogoHtml,
    } = await import('../../../lib/commander/receiptTemplates');
    const titleVenue = escapeHtml(venueName || 'Club Commander Poker Room');
    const safeCode = escapeHtml(r.voucher_code || '');
    const reference = r.comp_log_id || '';
    const receiptBalance = r.receipt_balance_after ?? r.new_balance;
    const safeName = escapeHtml(r.member_name || 'Member');
    const safeLabel = escapeHtml(r.redemption_label || 'Comp Voucher');
    const safeDate = escapeHtml(r.created_at ? new Date(r.created_at).toLocaleString() : new Date().toLocaleString());
    const verifyUrl = resolveReceiptVerificationUrl(r);
    const verifyHtml = buildReceiptVerificationHtmlBlock(r);
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>Comp Redemption Voucher</title>
  <style>
    @page { margin: 0; size: 80mm auto; }
    body { font-family: 'Courier New', monospace; width: 280px; margin: 12px auto; color: #000; font-size: 12px; }
    .center { text-align: center; }
    .divider { border-top: 1px dashed #000; margin: 8px 0; }
    .row { display: flex; justify-content: space-between; margin: 4px 0; gap: 8px; }
    .code { font-size: 16px; font-weight: bold; letter-spacing: 2px; border: 2px solid #000; padding: 6px 10px; display: inline-block; margin: 8px 0; }
    .amt { font-size: 28px; font-weight: bold; text-align: center; margin: 8px 0; }
  </style>
</head>
<body>
  <div class="center">
    ${receiptLogoHtml(venueLogoUrl)}
    <h2 style="margin:0;font-size:15px;">${titleVenue}</h2>
    <p style="margin:2px 0 0;font-size:11px;">KIOSK COMP VOUCHER</p>
    <div class="code">${safeCode}</div>
  </div>
  <div class="divider"></div>
  <div class="row"><span>Date:</span><span>${safeDate}</span></div>
  <div class="row"><span>Member:</span><strong>${safeName}</strong></div>
  <div class="row"><span>Option:</span><strong>${safeLabel}</strong></div>
  ${reference ? `<div class="row"><span>Reference:</span><strong>${escapeHtml(reference)}</strong></div>` : ''}
  <div class="row"><span>Processed By:</span><strong>Kiosk Self-Service</strong></div>
  ${Number(r.time_minutes_added) > 0 ? `<div class="row"><span>Table Time:</span><strong>+${escapeHtml(formatMinutes(r.time_minutes_added))}</strong></div>` : ''}
  <div class="divider"></div>
  <div class="amt">$${Number(r.amount || 0).toFixed(2)}</div>
  <div class="divider"></div>
  <div class="row"><span>Remaining Comps:</span><strong>$${Number(receiptBalance || 0).toFixed(2)}</strong></div>
  ${verifyHtml}
  <p class="center" style="font-size:10px;margin-top:12px;">Present This Voucher At Point Of Service.</p>
</body>
</html>`;
    const thermalReceipts = [{
      venueName: venueName || 'Club Commander Poker Room',
      venueLogoUrl,
      title: 'KIOSK COMP VOUCHER',
      lines: [
        { label: 'Voucher Code', value: r.voucher_code || '' },
        { label: 'Date', value: r.created_at ? new Date(r.created_at).toLocaleString() : new Date().toLocaleString() },
        { label: 'Member', value: r.member_name || 'Member' },
        { label: 'Option', value: r.redemption_label || 'Comp Voucher' },
        ...(reference ? [{ label: 'Reference', value: reference }] : []),
        { label: 'Processed By', value: 'Kiosk Self-Service' },
        ...(Number(r.time_minutes_added) > 0 ? [{ label: 'Table Time', value: `+${formatMinutes(r.time_minutes_added)}` }] : []),
        { label: 'Remaining', value: `$${Number(receiptBalance || 0).toFixed(2)}` },
      ],
      total: `$${Number(r.amount || 0).toFixed(2)}`,
      ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Voucher', verification_url: verifyUrl } : {}),
      footer: ['Present This Voucher At Point Of Service.', 'Smarter.Poker Club Commander'],
    }];
    await autoPrintReceipt({ html, thermalReceipts, title: 'Comp Redemption Voucher' });
  }, [receipt, venueName, venueLogoUrl]);

  useEffect(() => {
    if (!receipt?.voucher_code) return;
    if (autoPrintedVoucherRef.current === receipt.voucher_code) return;
    autoPrintedVoucherRef.current = receipt.voucher_code;
    if (!receipt.print_job_id) handlePrintReceipt(receipt);
  }, [receipt, handlePrintReceipt]);

  // ── STEP 3: Voucher Receipt Screen ──
  if (receipt) {
    return (
      <SatinPanel className="w-full max-w-lg mx-auto rounded-2xl p-6 text-center space-y-4" data-testid="kiosk-comp-receipt">
        <CheckCircle2 className="w-14 h-14 text-[#F2F7FF] mx-auto" aria-hidden="true" />
        <h2 className="reference-title voucher-exception">Voucher Issued</h2>
        <p className="text-sm text-[#BDD0E2]">
          {receipt.member_name} · {receipt.redemption_label}
        </p>

        <SatinPanel depth="inset" className="rounded-xl p-4 space-y-2">
          <p className="text-xs uppercase tracking-wider text-[#BDD0E2]">Voucher Code</p>
          <p className="text-3xl font-mono font-extrabold text-[#F2F7FF] tracking-widest break-all" data-testid="kiosk-voucher-code">
            {receipt.voucher_code}
          </p>
          <p className="text-3xl font-black text-[#F2F7FF] font-mono">
            ${asNumber(receipt.amount, 0).toFixed(2)}
          </p>
          {asNumber(receipt.time_minutes_added, 0) > 0 && (
            <p className="text-sm font-semibold text-[#F2F7FF]">
              +{formatMinutes(receipt.time_minutes_added)} Added To Prepaid Table Time
            </p>
          )}
          <p className="text-sm text-[#BDD0E2]">
            Remaining Comp Balance: <strong className="text-white font-mono">${asNumber(receipt.new_balance, 0).toFixed(2)}</strong>
          </p>
          {receipt.print_job_id ? (
            <p className="text-xs font-semibold text-[#F2F7FF]">
              Voucher Queued At Print Station
            </p>
          ) : printQueueSkipped ? (
            <p className="text-xs font-semibold text-[#F2F7FF]">
              Printing Directly On Local Thermal Printer
            </p>
          ) : !receipt.replayed ? (
            <p className="text-xs font-semibold text-[#FCA5A5]" data-testid="kiosk-print-queue-warning">
              Print Station Queue Unavailable. Your Receipt Is Being Sent Locally. Show This Voucher Code At The Desk If Printing Fails.
            </p>
          ) : null}
        </SatinPanel>

        <p className="text-xs text-[#BDD0E2]">
          Present This Voucher Code At Point Of Service Or Pick Up Your Printed Slip At The Desk.
        </p>

        <div className="flex flex-col sm:flex-row gap-3 pt-1">
          <SatinButton
            variant="primary"
            size="lg"
            onClick={onBack}
            className="flex-1 min-h-[48px] justify-center"
          >
            Done
          </SatinButton>
        </div>
      </SatinPanel>
    );
  }

  return (
    <SatinPanel className={styles.panel} data-testid="kiosk-comp-panel">
      <h2 className="reference-title points-companion">Redeem Points</h2>
      {onOpenRewards && !member && (
        <SatinButton variant="secondary" size="lg" className="w-full" data-testid="kiosk-open-my-rewards" onClick={onOpenRewards}>
          {rt(lang, 'myRewards')}: {rt(lang, 'myRewardsDetail')}
        </SatinButton>
      )}

      {(error || cameraError) && <p role="alert" className="kiosk-message">{error || cameraError}</p>}

      {member ? (
        <div className={styles.identification}>
          <SatinButton variant="secondary" disabled={submitting} onClick={() => {
            setMember(null); setVerifiedScanCode(''); setSelectedCategory(null); setAmountInput(''); setScanInput(''); setIntentKey(''); setError('');
          }}>Switch Card</SatinButton>
          <div className={styles.member}><strong>{member.first_name} {member.last_initial || ''}</strong>
          </div>
        </div>
      ) : (
        <form className={styles.lookup} onSubmit={event => { event.preventDefault(); handleLookup(); }}>
          {onStartCamera && <>
            <SatinButton variant="primary" disabled={lookingUp || cameraActive} className="companion-face face-scan-card" onClick={() => onStartCamera(handleLookup)}>Scan Player Card</SatinButton>
            <span aria-hidden="true" className={styles.or}>Or</span>
          </>}
          <label className={styles.memberField} htmlFor="reward-member">Player Card QR Code
            <input id="reward-member" type="text" value={scanInput} disabled={lookingUp}
              onChange={event => setScanInput(event.target.value)} placeholder="Scan Player QR Card"
              aria-label="Player Card QR Code" autoFocus />
          </label>
          {cameraActive && <div className={styles.camera}><video ref={videoRef} playsInline muted />
            <SatinButton variant="secondary" onClick={onStopCamera}>Stop Camera</SatinButton></div>}
          {scanInput.trim() && <SatinButton type="submit" variant="primary" disabled={lookingUp} className={styles.lookupSubmit}>
            {lookingUp && <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />} Check Reward Balance
          </SatinButton>}
        </form>
      )}

      <div className={styles.rewards}>
        <div className={styles.balance}>
          <img src="/images/commander/kiosk/points-reference.webp" alt="" />
          <div><span>Reward Credit</span>
            <strong data-testid="kiosk-comp-balance">{member ? '$' + availableBalance.toFixed(2) : 'Scan Card'}</strong>
          </div>
        </div>
        <label className={styles.choice}>Select Available Reward
          <select disabled={!member || availableBalance <= 0 || submitting} value={selectedCategory || ''} onChange={event => selectCategory(event.target.value)}>
            <option value="" disabled>{member && availableBalance <= 0 ? 'No Available Comp Balance' : 'Choose Reward'}</option>
            {menu.map(item => <option key={item.key} value={item.key} disabled={item.enabled === false}>{item.label}</option>)}
          </select>
        </label>
      </div>
      {member && selectedCategory && <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs uppercase tracking-wider text-[#BDD0E2] font-semibold">Redemption Amount</p>
          <SatinChip
            selected={amountInput === availableBalance.toFixed(2)}
            onClick={() => selectAmount(availableBalance.toFixed(2))}
            className="min-h-[44px] px-3"
          >
            Use Full Balance (${availableBalance.toFixed(2)})
          </SatinChip>
        </div>

        <div className="flex flex-wrap gap-2">
          {QUICK_AMOUNTS.map((amt) => (
            <SatinChip
              key={amt}
              selected={amountInput === String(amt)}
              disabled={amt > availableBalance}
              onClick={() => selectAmount(String(amt))}
              className="min-h-[44px] min-w-[56px] justify-center font-mono font-bold"
            >
              ${amt}
            </SatinChip>
          ))}
        </div>

        <input
          type="number"
          min="0.01"
          max={availableBalance}
          step="0.01"
          value={amountInput}
          onChange={(e) => selectAmount(e.target.value)}
          placeholder="Enter Custom Amount ($)"
          aria-label="Custom Comp Redemption Amount"
          className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#040D18] border border-[#5A7590] text-white text-xl font-mono text-center placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
        />

        {exceedsBalance && (
          <p className="text-xs text-[#FCA5A5] text-center font-semibold">
            Amount Exceeds Available Comp Balance (${availableBalance.toFixed(2)})
          </p>
        )}

        {selectedCategory === 'cash_time' && parsedAmount > 0 && timeBillingRate > 0 && (
          <p className="text-xs text-[#F2F7FF] text-center font-semibold">
            Adds {formatMinutes(cashTimeMinutes(parsedAmount, timeBillingRate))} Of Prepaid Table Time At ${timeBillingRate.toFixed(2)}/hr
          </p>
        )}

      </div>}
      <SatinButton variant="primary" size="lg" disabled={redeemDisabled} onClick={handleRedeem}
        className={parsedAmount > 0 ? styles.redeem : 'companion-face ' + styles.redeem}>
        {submitting && <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />}
        {parsedAmount > 0 ? `Redeem $${parsedAmount.toFixed(2)} Comp Voucher` : 'Redeem Reward'}
      </SatinButton>
    </SatinPanel>
  );
}
