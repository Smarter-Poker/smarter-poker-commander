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
import {
  ArrowLeft,
  CheckCircle2,
  Gift,
  Loader2,
  Printer,
  QrCode,
  Receipt,
  ShoppingBag,
  Ticket,
  Timer,
  UtensilsCrossed,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, asNumber } from '../../../lib/commander/apiShape';
import { cashTimeMinutes } from '../../../lib/commander/compRules';
import { parseCardPayload } from '../../../lib/commander/nfcReader';
import {
  autoPrintReceipt,
  buildReceiptVerificationHtmlBlock,
  resolveReceiptVerificationUrl,
} from '../../../lib/commander/receiptTemplates';
import { isSilentAutoPrintEnabled } from '../../../lib/commander/escposPrinter';
import { KioskIcon } from './KioskChrome';
import { SatinButton, SatinChip, SatinPanel } from '../shared/Satin';

const DEFAULT_MENU = [
  { key: 'food_beverage', label: 'Food & Beverage', description: 'Kitchen, Bar, Or Tableside Dining Voucher', enabled: true },
  { key: 'cash_time', label: 'Cash Time', description: 'Convert Comp Dollars Into Prepaid Table Time', enabled: true },
  { key: 'merchandise', label: 'Merchandise', description: 'Pro Shop And Club Apparel Voucher', enabled: true },
  { key: 'tournament_credit', label: 'Tournament Voucher', description: 'Apply Comp Credit Toward A Tournament Entry', enabled: true },
];

const QUICK_AMOUNTS = [5, 10, 20, 25, 50];

const CATEGORY_ICONS = {
  food_beverage: UtensilsCrossed,
  cash_time: Timer,
  merchandise: ShoppingBag,
  tournament_credit: Ticket,
};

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
  venueName = '',
  onBack,
  onStartCamera, cameraActive, cameraError, videoRef, onStopCamera,
}) {
  const [scanInput, setScanInput] = useState('');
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

  const authHeaders = useMemo(
    () => (staffHeader ? { 'Content-Type': 'application/json', 'x-staff-session': staffHeader } : { 'Content-Type': 'application/json' }),
    [staffHeader]
  );

  // Load venue kiosk comp redemption menu and time_billing_rate
  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    const loadMenu = async () => {
      try {
        const res = await commanderFetch(`/api/commander/comps/kiosk-redeem?venue_id=${encodeURIComponent(venueId)}`, {
          headers: staffHeader ? { 'x-staff-session': staffHeader } : {},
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
  }, [venueId, staffHeader]);

  const handleLookup = useCallback(async (overrideRaw) => {
    const raw = parseCardPayload(overrideRaw !== undefined ? overrideRaw : scanInput);
    if (!raw || !venueId) return;
    onStopCamera?.();
    setLookingUp(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ qr_code: raw, venue_id: venueId, record_visit: false }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !apiData(json).member) {
        setError(extractError(json, 'Member Card Not Recognized. Try Scanning Again Or Enter Your Member Number.'));
        return;
      }
      const found = apiData(json).member;
      const st = String(found.membership_status || 'active').toLowerCase();
      if (st === 'banned' || st === 'suspended') {
        setError(st === 'banned' ? 'Member Is Banned From This Venue. Please See Staff.' : 'Member Account Is Suspended. Please See Staff.');
        return;
      }
      setMember(found);
      setSelectedCategory(null);
      setAmountInput('');
      setIntentKey('');
    } catch {
      setError('Unable To Look Up Member Card. Please Try Again.');
    } finally {
      setLookingUp(false);
    }
  }, [scanInput, venueId, authHeaders, onStopCamera]);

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
      const localSilentPrint = isSilentAutoPrintEnabled();

      const res = await commanderFetch('/api/commander/comps/kiosk-redeem', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          venue_id: venueId,
          member_id: member.id,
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
    const titleVenue = escapeHtml(venueName || 'Club Commander Poker Room');
    const safeCode = escapeHtml(r.voucher_code || '');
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
    <h2 style="margin:0;font-size:15px;">${titleVenue}</h2>
    <p style="margin:2px 0 0;font-size:11px;">KIOSK COMP VOUCHER</p>
    <div class="code">${safeCode}</div>
  </div>
  <div class="divider"></div>
  <div class="row"><span>Date:</span><span>${safeDate}</span></div>
  <div class="row"><span>Member:</span><strong>${safeName}</strong></div>
  <div class="row"><span>Option:</span><strong>${safeLabel}</strong></div>
  ${Number(r.time_minutes_added) > 0 ? `<div class="row"><span>Table Time:</span><strong>+${escapeHtml(formatMinutes(r.time_minutes_added))}</strong></div>` : ''}
  <div class="divider"></div>
  <div class="amt">$${Number(r.amount || 0).toFixed(2)}</div>
  <div class="divider"></div>
  <div class="row"><span>Remaining Comps:</span><strong>$${Number(r.new_balance || 0).toFixed(2)}</strong></div>
  ${verifyHtml}
  <p class="center" style="font-size:10px;margin-top:12px;">Present This Voucher At Point Of Service.</p>
</body>
</html>`;
    const thermalReceipts = [{
      venueName: venueName || 'Club Commander Poker Room',
      title: 'KIOSK COMP VOUCHER',
      lines: [
        { label: 'Voucher Code', value: r.voucher_code || '' },
        { label: 'Date', value: r.created_at ? new Date(r.created_at).toLocaleString() : new Date().toLocaleString() },
        { label: 'Member', value: r.member_name || 'Member' },
        { label: 'Option', value: r.redemption_label || 'Comp Voucher' },
        ...(Number(r.time_minutes_added) > 0 ? [{ label: 'Table Time', value: `+${formatMinutes(r.time_minutes_added)}` }] : []),
        { label: 'Remaining', value: `$${Number(r.new_balance || 0).toFixed(2)}` },
      ],
      total: `$${Number(r.amount || 0).toFixed(2)}`,
      ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Scan To Verify Voucher', verification_url: verifyUrl } : {}),
      footer: ['Present This Voucher At Point Of Service.', 'Smarter.Poker Club Commander'],
    }];
    await autoPrintReceipt({ html, thermalReceipts, title: 'Comp Redemption Voucher' });
  }, [receipt, venueName]);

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
    <SatinPanel className="w-full max-w-xl mx-auto rounded-2xl p-5 sm:p-6 space-y-4" data-testid="kiosk-comp-panel">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <KioskIcon name="points" className="kiosk-heading-icon" />
          <h2 className={'reference-title ' + (member ? 'reward-exception' : 'points-companion')}>{member ? 'Select Reward' : 'Redeem Points'}</h2>
        </div>
        <div className="w-12 shrink-0" />
      </div>

      {(error || cameraError) && (
        <div role="alert" className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#FCA5A5]">
          {error || cameraError}
        </div>
      )}

      {/* ── STEP 1: Scan Card Or Enter Member Number ── */}
      {!member ? (
        <form
          onSubmit={(e) => { e.preventDefault(); handleLookup(); }}
          className="space-y-4"
        >
          <div className="text-center space-y-1">
            <div className="flex justify-center mx-auto mb-2">
              <KioskIcon name="checkin" className="kiosk-heading-icon" />
            </div>
            <p className="text-base font-semibold text-[#F2F7FF]">Scan Your Member Card</p>
            <p className="text-sm text-[#BDD0E2]">
              Hold Your Card QR Code To The Scanner Or Enter Your Member Number
            </p>
          </div>

          {onStartCamera && <SatinButton variant="primary" className="w-full py-4" onClick={() => onStartCamera(handleLookup)}>Scan Player Card</SatinButton>}
          {cameraActive && <div><video ref={videoRef} playsInline muted className="w-full aspect-[4/3] object-cover rounded-xl" /><SatinButton variant="secondary" className="w-full py-3" onClick={onStopCamera}>Stop Camera</SatinButton></div>}
          <input
            type="text"
            value={scanInput}
            onChange={(e) => setScanInput(e.target.value)}
            placeholder="Scan QR Or Enter Member Number..."
            aria-label="Member QR Code Or Member Number"
            autoFocus
            className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#040D18] border border-[#5A7590] text-white text-lg text-center placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
          />

          <SatinButton
            type="submit"
            variant="primary"
            size="lg"
            disabled={!scanInput.trim() || lookingUp}
            className="w-full min-h-[52px] justify-center gap-2 text-base font-bold"
          >
            {lookingUp ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Gift className="w-5 h-5" aria-hidden="true" />}
            Check Reward Balance
          </SatinButton>
        </form>
      ) : (
        /* ── STEP 2: Live Balance & Redemption Menu ── */
        <div className="space-y-4">
          <SatinPanel depth="inset" className="rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-base font-bold text-white truncate">
                {member.first_name} {member.last_name}
              </p>
              <p className="text-xs text-[#BDD0E2]">
                {member.member_number ? `Member #${member.member_number}` : 'Club Member'}
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs uppercase tracking-wider text-[#BDD0E2]">Available Reward Credit</p>
              <p className="text-2xl font-black text-[#F2F7FF] font-mono" data-testid="kiosk-comp-balance">
                ${availableBalance.toFixed(2)}
              </p>
            </div>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => { setMember(null); setSelectedCategory(null); setAmountInput(''); setIntentKey(''); setError(''); }}
              className="min-h-[44px] px-3"
            >
              Switch Card
            </SatinButton>
          </SatinPanel>

          {availableBalance <= 0 ? (
            <div className="p-4 rounded-xl bg-[#040D18] border border-[#445E77] text-center space-y-2">
              <p className="text-sm font-semibold text-[#F2F7FF]">No Available Comp Balance</p>
              <p className="text-xs text-[#BDD0E2]">Earn Comps By Playing Cash Games Or Registering For Tournaments.</p>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <p className="text-xs uppercase tracking-wider text-[#BDD0E2] font-semibold">Select Redemption Option</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {menu.map((item) => {
                    const Icon = CATEGORY_ICONS[item.key] || Gift;
                    const isSelected = selectedCategory === item.key;
                    const disabled = item.enabled === false;
                    return (
                      <SatinButton
                        key={item.key}
                        variant="card"
                        pressed={isSelected}
                        disabled={disabled}
                        onClick={() => selectCategory(item.key)}
                        className="w-full min-h-[64px] p-3.5 text-left flex items-center gap-3 justify-start"
                      >
                        <Icon className="w-5 h-5 text-[#F2F7FF] shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-white truncate">{item.label}</p>
                          <p className="text-xs text-[#BDD0E2] line-clamp-2">{item.description}</p>
                        </div>
                      </SatinButton>
                    );
                  })}
                </div>
              </div>

              {selectedCategory && (
                <div className="space-y-3 pt-1">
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

                  <SatinButton
                    variant="primary"
                    size="lg"
                    disabled={redeemDisabled}
                    onClick={handleRedeem}
                    className="w-full min-h-[52px] justify-center gap-2 text-base font-bold"
                  >
                    {submitting ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Receipt className="w-5 h-5" aria-hidden="true" />}
                    Redeem ${parsedAmount > 0 ? parsedAmount.toFixed(2) : '0.00'} Comp Voucher
                  </SatinButton>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
