/**
 * Inline 1-Tap Returning Member Renewal (Add Member, Step 1; 2026-12-13).
 *
 * The returning-member banner opens this panel instead of sending staff to
 * the Cashier: pick the plan, take the payment with the 4-6 digit employee
 * PIN, and the Cashier's own membership receipt prints. An ID re-scan is
 * asked for only when the ID on file has expired or the club's waiver
 * version changed since the member signed (the server decides; it is
 * /api/commander/members/quick-renew, which posts through the Cashier's
 * commander_purchase_membership).
 *
 * The price is the Cashier's own quote (early renewal days, unused-term
 * credit). A renewal whose answer was lost keeps its key, plan, method and
 * price on this device until the server settles it, so pressing again can
 * never sell a second membership. Promo codes and an expired-ID override are
 * the Cashier's; Open In Cashier takes the member there.
 */
import { useCallback, useEffect, useState } from 'react';
import { CreditCard, Lock, Loader2, Printer, ScanLine, ShieldCheck, X, Check, AlertCircle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, extractErrorMessage } from '../../../lib/commander/apiShape';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';
import { pricedMembershipTiers, autoPrintThermalReceipt } from '../cashier/cashierUtils';
import { useMembershipQuote } from '../cashier/useMembershipQuote';
import { SatinButton, SatinPanel } from '../shared/Satin';
import MembershipFormButton from './MembershipFormButton';

const PIN_RE = /^\d{4,6}$/;
const RENEW_METHODS = CASH_TX_PAYMENT_METHOD_OPTIONS.filter((m) => m.value !== 'comp');

function money(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `$${v.toFixed(2)}` : '$0.00';
}

function newOperationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const slotFor = (venueId, memberId) => `commander.quickRenew.${JSON.stringify([String(venueId), String(memberId)])}`;

/** The unconfirmed renewal kept on this device, or null. */
function readPending(slot) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(slot));
    return saved?.operation && saved.planId && saved.method && Number.isFinite(saved.price) ? saved : null;
  } catch { return null; }
}

export default function QuickRenewPanel({ venueId, member, scan, venueLogoUrl, onClose, onRenewed, onOpenCashier }) {
  const slot = slotFor(venueId, member?.id);
  const [pending, setPending] = useState(() => readPending(slot));
  const [check, setCheck] = useState(null);
  const [checkError, setCheckError] = useState('');
  const [plans, setPlans] = useState([]);
  const [plansError, setPlansError] = useState('');
  const [planId, setPlanId] = useState(pending?.planId || '');
  const [method, setMethod] = useState(pending?.method || 'cash');
  const [collected, setCollected] = useState('');
  const [pin, setPin] = useState('');
  const [waiverAccepted, setWaiverAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const [reprinting, setReprinting] = useState(false);
  const fullName = `${member?.first_name || ''} ${member?.last_name || ''}`.trim();

  useEffect(() => {
    if (!venueId || !member?.id) return undefined;
    let active = true;
    commanderFetch('/api/commander/members/quick-renew', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId, member_id: member.id, action: 'check' }),
    }).then(async (res) => {
      const json = await res.json().catch(() => null);
      if (!active) return;
      if (!res.ok || !json?.success) { setCheckError(extractErrorMessage(json, 'Could Not Check This Member')); return; }
      setCheck(apiData(json));
    }).catch(() => { if (active) setCheckError('Could Not Reach The Server'); });
    commanderFetch(`/api/commander/membership-plans?venue_id=${encodeURIComponent(venueId)}`).then(async (res) => {
      const json = await res.json().catch(() => null);
      if (!active) return;
      if (!res.ok || !json?.success) { setPlansError(extractErrorMessage(json, 'Could Not Load Club Membership Plans')); return; }
      const raw = asArray(apiData(json).plans).filter((p) => p && p.is_active !== false);
      const priced = pricedMembershipTiers(raw).filter((t) => t.price > 0 && t.planId);
      setPlans(priced);
      const sameTier = priced.find((p) => String(p.tier || '').toLowerCase() === String(member.membership_tier || '').toLowerCase());
      if (sameTier) setPlanId((current) => current || String(sameTier.planId));
      if (priced.length === 0) setPlansError('No Active Paid Membership Plans Are Configured For This Club.');
    }).catch(() => { if (active) setPlansError('Could Not Reach The Server'); });
    return () => { active = false; };
  }, [venueId, member?.id, member?.membership_tier]);

  const plan = plans.find((p) => String(p.planId) === String(planId)) || null;
  const { membershipQuote, membershipQuoteError, membershipQuoteLoading, setMembershipQuoteAttempt } = useMembershipQuote({
    venueId, selectedPlayer: member, showMembership: !pending && !done, selectedTier: planId,
  });
  const quote = !membershipQuoteLoading && membershipQuote && String(membershipQuote.plan_id) === String(planId)
    && Number.isFinite(Number(membershipQuote.final_price)) ? membershipQuote : null;
  const price = pending ? pending.price : (quote ? Number(quote.final_price) : null);
  useEffect(() => {
    if (price !== null) setCollected(price.toFixed(2));
  }, [price, method]);

  const parsedCollected = Number(collected);
  const collectedOk = Boolean(plan) && price !== null && collected !== '' && Number.isFinite(parsedCollected) && parsedCollected >= price && parsedCollected <= 1000000;
  const changeDue = collectedOk && method === 'cash' ? Math.round((parsedCollected - price) * 100) / 100 : 0;
  // The first send already passed these checks; a retry only asks for its answer.
  const needsRescan = Boolean(check?.needs_rescan) && !pending;
  const waiverDue = Boolean(check?.waiver_outdated) && !pending;
  const scanReady = Boolean(scan?.id_number && String(scan.id_number).trim().length >= 4 && scan?.id_expiry);
  const ready = Boolean(check) && Boolean(plan) && collectedOk && PIN_RE.test(pin)
    && (!needsRescan || scanReady) && (!waiverDue || waiverAccepted);

  const printReceipt = useCallback(async (receiptTx, isReprint = false) => {
    try {
      return await autoPrintThermalReceipt(receiptTx, { venueName: receiptTx.venue_name, isReprint });
    } catch {
      return false;
    }
  }, []);

  const submit = async () => {
    if (!ready || submitting) return;
    const sale = pending || { operation: newOperationId(), planId: String(plan.planId), method, price };
    try {
      sessionStorage.setItem(slot, JSON.stringify(sale));
    } catch {
      setError('This Device Cannot Save A Receipt Key. Renew At The Cashier.');
      return;
    }
    const release = () => { sessionStorage.removeItem(slot); setPending(null); };
    setSubmitting(true);
    setError('');
    try {
      const res = await commanderFetch('/api/commander/members/quick-renew', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `membership_${sale.operation}` },
        body: JSON.stringify({
          venue_id: venueId,
          member_id: member.id,
          action: 'renew',
          plan_id: sale.planId,
          price: sale.price,
          payment_method: sale.method,
          amount_collected: parsedCollected,
          staff_pin: pin,
          operation_id: sale.operation,
          ...(needsRescan ? { rescan: { id_number: scan?.id_number || '', id_state: scan?.id_state || '', id_expiry: scan?.id_expiry || '' } } : {}),
          ...(waiverDue ? { waiver_accepted: waiverAccepted, waiver_signer_name: fullName } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        // Only the server can say this key is not on the ledger. On a first
        // send any other 4xx is a refusal too; everything else is unconfirmed.
        const refused = res.status >= 400 && res.status < 500 && json && json.code !== 'RECEIPT_KEY_CONFLICT';
        if (json?.not_posted === true || (refused && !pending)) release();
        else setPending(sale);
        setError(extractErrorMessage(json, 'Renewal Unconfirmed. Confirm Again To Check It.'));
        return;
      }
      const d = apiData(json);
      release();
      if (d.voided) {
        setError('This Membership Receipt Was Already Voided.');
        return;
      }
      const expires = d.expires_at
        ? new Date(d.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : '';
      const receiptTx = {
        ...d.transaction,
        type: 'membership',
        venue_name: d.venue_name,
        venue_logo_url: venueLogoUrl,
        player_name: fullName || d.transaction?.player_name || 'Member',
        staff_name: d.cashier_name || 'Staff',
        tier: d.plan_name || plan.label,
        expires,
        amount_collected: d.amount_collected,
        change_due: d.change_due,
        notes: member.member_number ? `Member #${member.member_number}` : '',
      };
      const printed = await printReceipt(receiptTx);
      setPin('');
      setDone({ receiptTx, printed, planName: d.plan_name || plan.label, expires, changeDue: d.change_due, replayed: Boolean(json.replayed) });
      onRenewed?.({ ...member, ...(d.membership || {}), membership_status: 'active' });
    } catch {
      setPending(readPending(slot));
      setError('Renewal Unconfirmed. Confirm Again To Check It.');
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <SatinPanel depth="inset" className="p-3.5 space-y-2.5" data-testid="quick-renew-done">
        <div className="flex items-start gap-2">
          <Check className="w-4 h-4 text-[#F2F7FF] mt-0.5 flex-shrink-0" />
          <div className="min-w-0">
            <p className="text-sm font-bold text-[#F2F7FF]">Membership Renewed: {fullName}</p>
            <p className="text-[11px] text-[#BDD0E2]">
              {done.planName}{done.expires ? ` - Expires ${done.expires}` : ''} - {money(done.receiptTx.amount)}
            </p>
            {Number(done.changeDue) > 0 && (
              <p className="text-xs font-semibold text-[#F2F7FF]">Change Due To Member: {money(done.changeDue)}</p>
            )}
            <p className="text-[11px] text-[#BDD0E2]">{done.printed ? 'Receipt Sent To Printer' : 'Receipt Ready To Print'}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <SatinButton
            type="button" size="sm" variant="secondary" disabled={reprinting}
            onClick={async () => {
              setReprinting(true);
              const ok = await printReceipt(done.receiptTx, true);
              setReprinting(false);
              setDone((prev) => ({ ...prev, printed: prev.printed || ok }));
              if (!ok) setError('Could Not Print The Receipt. Check The Printer Connection.');
            }}
            className="w-full justify-center text-xs"
          >
            {reprinting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />} Reprint Receipt
          </SatinButton>
          <SatinButton type="button" size="sm" variant="primary" onClick={onClose} className="w-full justify-center text-xs" data-testid="quick-renew-close">
            Done
          </SatinButton>
        </div>
        {error && <p className="text-[11px] text-[#FCA5A5]">{error}</p>}
      </SatinPanel>
    );
  }

  return (
    <SatinPanel depth="inset" className="p-3.5 space-y-3" data-testid="quick-renew-panel">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-bold text-[#F2F7FF] flex items-center gap-1.5"><CreditCard className="w-4 h-4" /> Quick Renew: {fullName}</p>
          {member?.member_number && <p className="text-[11px] text-[#BDD0E2]">Member #{member.member_number}</p>}
        </div>
        <SatinButton type="button" size="sm" variant="secondary" onClick={onClose} disabled={submitting} className="px-2 py-1 text-[11px]" aria-label="Close Quick Renew">
          <X className="w-3.5 h-3.5" />
        </SatinButton>
      </div>

      {!check && !checkError && (
        <p className="text-[11px] text-[#BDD0E2] flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking ID And Waiver</p>
      )}
      {checkError && <p className="text-[11px] text-[#FCA5A5]">{checkError}</p>}
      {check && !needsRescan && (
        <p className="text-[11px] text-[#BDD0E2] flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5" /> ID And Waiver Are Current. No Re-Scan Needed.</p>
      )}
      {check && needsRescan && (
        <div className="p-2.5 rounded-lg border border-[#2D53D3] bg-[#2D53D3]/10 space-y-1.5" data-testid="quick-renew-rescan">
          <p className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
            <ScanLine className="w-3.5 h-3.5" /> ID Re-Scan Required
          </p>
          {check.id_expired && <p className="text-[11px] text-[#BDD0E2]">The ID On File Has Expired. Scan The Player&apos;s Current ID Above.</p>}
          {waiverDue && <p className="text-[11px] text-[#BDD0E2]">The Club Waiver Changed Since This Member Signed. Scan Their ID Above.</p>}
          <p className="text-[11px] text-[#F2F7FF]">{scanReady ? 'Current ID Scanned.' : 'Waiting For An ID Scan.'}</p>
          {waiverDue && (
            <label className="flex items-start gap-2 text-[11px] text-[#F2F7FF]">
              <input type="checkbox" checked={waiverAccepted} onChange={(e) => setWaiverAccepted(e.target.checked)} className="mt-0.5" />
              <span>{check.waiver_method === 'paper'
                ? `The Player Signed The Printed Form, Version ${check.waiver_version}`
                : 'The Player Read And Accepted The Current Club Waiver'}</span>
            </label>
          )}
          {waiverDue && check.waiver_method !== 'screen' && <MembershipFormButton member={member} label="Print Form For This Player" />}
        </div>
      )}

      {pending && (
        <p className="p-2.5 rounded-lg border border-[#2D53D3] bg-[#2D53D3]/10 text-xs text-[#F2F7FF]" data-testid="quick-renew-pending">
          The Last Renewal Was Not Confirmed. Confirm Again With The Same PIN To Check It. It Is Never Charged Twice.
        </p>
      )}
      {!pending && planId && membershipQuoteError && (
        <div className="flex items-center justify-between gap-2" role="alert">
          <p className="text-[11px] text-[#FCA5A5]">{membershipQuoteError}</p>
          <SatinButton type="button" size="sm" variant="secondary" onClick={() => setMembershipQuoteAttempt((n) => n + 1)} className="px-2 py-1 text-[11px]">Retry</SatinButton>
        </div>
      )}
      {Number(quote?.upgrade_credit) > 0 && (
        <p className="text-[11px] text-[#BDD0E2]">Unused Time Credit: {money(quote.upgrade_credit)}</p>
      )}

      {plansError && <p className="text-[11px] text-[#FCA5A5]">{plansError}</p>}
      {plans.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-[#BDD0E2]">Membership Plan</p>
          <div className="grid grid-cols-2 gap-1.5">
            {plans.map((p) => (
              <SatinButton
                key={p.planId} type="button" size="sm"
                variant={String(planId) === String(p.planId) ? 'primary' : 'secondary'}
                onClick={() => { setPlanId(String(p.planId)); setError(''); }}
                disabled={submitting || Boolean(pending)}
                className="py-2 text-[11px] justify-between"
              >
                <span className="truncate">{p.label}</span><span className="font-bold">{money(p.price)}</span>
              </SatinButton>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-4 gap-1.5">
        {RENEW_METHODS.map((m) => (
          <SatinButton
            key={m.value} type="button" size="sm"
            variant={method === m.value ? 'primary' : 'secondary'}
            onClick={() => { setMethod(m.value); setError(''); }}
            disabled={submitting || Boolean(pending)}
            className="py-2 text-[11px] justify-center"
          >
            {m.label}
          </SatinButton>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] text-[#BDD0E2] mb-1">Payment Amount Collected</label>
          <input
            type="number" inputMode="decimal" step="0.01" min={price || 0}
            value={collected} onChange={(e) => { setCollected(e.target.value); setError(''); }}
            aria-label="Payment Amount Collected"
            className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm font-semibold focus:border-[#2D53D3] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-[11px] text-[#BDD0E2] mb-1 flex items-center gap-1"><Lock className="w-3 h-3" /> Employee PIN</label>
          <input
            type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            value={pin} onChange={(e) => { setPin(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
            placeholder="4-6 Digits" aria-label="Employee PIN"
            className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm tracking-widest font-mono focus:border-[#2D53D3] focus:outline-none"
          />
        </div>
      </div>
      {method === 'cash' && changeDue > 0 && <p className="text-xs font-semibold text-[#F2F7FF]">Change Due To Member: {money(changeDue)}</p>}

      {error && (
        <p className="text-[11px] text-[#FCA5A5] flex items-start gap-1.5" data-testid="quick-renew-error"><AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" /> {error}</p>
      )}

      <SatinButton
        type="button" variant="primary" disabled={!ready || submitting} onClick={submit}
        data-testid="quick-renew-submit"
        className="w-full min-h-[44px] justify-center text-sm font-semibold"
      >
        {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
        {plan && price !== null ? `Confirm PIN, Take ${money(price)} And Print Receipt` : (plan ? 'Checking Price' : 'Select A Plan')}
      </SatinButton>
      {onOpenCashier && !pending && (
        <SatinButton type="button" size="sm" variant="secondary" disabled={submitting} onClick={onOpenCashier} data-testid="quick-renew-open-cashier" className="w-full justify-center text-xs">
          Open In Cashier (Promo Code Or Manager Override)
        </SatinButton>
      )}
    </SatinPanel>
  );
}
