/**
 * ID Expired on a prize payout (2026-12-23). The server refused a cash prize
 * for a member whose ID has expired (409 ID_EXPIRED_UPDATE_REQUIRED,
 * src/lib/commander/promoPayoutIdStop.js); nothing was paid. Two ways on:
 * update the member's ID on the Members page and pay again, or a manager or
 * owner gives a reason and enters their PIN (or scans their staff badge) to
 * pay this one payout. The override is recorded; the next payout is judged
 * again. Same dialog parts as the dual-custody approval beside it.
 * NO EMOJIS - Lucide icons only.
 */
import { useEffect, useState } from 'react';
import { ShieldAlert, X, Loader2, AlertTriangle, QrCode } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinTextarea } from '../shared/SatinForms';
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../../lib/commander/hardwareWedge';
import { isUsableOverrideReason, ID_EXPIRED_OVERRIDE_REASON_MIN } from '../cashier/expiredIdStopClient';

export default function PromoIdExpiredModal({ open, detail = '', busy = false, error = '', onSubmit, onCancel }) {
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (open) { setReason(''); setPin(''); }
  }, [open]);

  // A manager's staff badge scan approves, once a reason is written.
  useEffect(() => {
    if (!open || busy) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed) || !isUsableOverrideReason(reason)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      onSubmit?.({ reason: reason.trim(), pin: code });
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, busy, reason, onSubmit]);

  if (!open) return null;
  const ready = isUsableOverrideReason(reason) && pin.trim().length >= 4 && !busy;

  return (
    <SatinDialog
      id="promo-id-expired"
      open={open}
      onDismiss={busy ? undefined : onCancel}
      labelledBy="promo-id-expired-title"
      tone="danger"
      sheetClassName="w-full max-w-md p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[#2A4560] pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h3 id="promo-id-expired-title" className="text-base font-bold text-[#F2F7FF]">ID Expired</h3>
            <p className="text-xs text-[#9FB3C8]">Nothing Was Paid</p>
          </div>
        </div>
        <SatinButton variant="ghost" size="sm" onClick={onCancel} disabled={busy} aria-label="Close ID Expired Dialog"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center">
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <SatinPanel depth="inset" className="p-3.5 space-y-1.5 text-sm">
        {detail && <p className="text-[#F2F7FF] font-semibold">{detail}</p>}
        <p className="text-xs text-[#BDD0E2]">
          The Winner&apos;s ID On File Has Expired. A Cash Prize Counts Toward Title 31, So It Is Not Paid Until The ID Is Updated On The Members Page, Or A Manager Or Owner Overrides This One Payout.
        </p>
        <p className="text-[11px] font-semibold text-[#9FB3C8] flex items-center gap-1.5">
          <QrCode className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          Or Write The Reason, Then Scan A Manager Badge QR
        </p>
      </SatinPanel>

      {error && (
        <div role="alert" data-testid="promo-id-expired-error"
          className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form
        className="space-y-4"
        onSubmit={(e) => { e.preventDefault(); if (ready) onSubmit?.({ reason: reason.trim(), pin: pin.trim() }); }}
      >
        <div>
          <label htmlFor="promo-id-expired-reason" className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">Reason For The Override</label>
          <SatinTextarea id="promo-id-expired-reason" data-testid="promo-id-expired-reason" value={reason}
            onChange={(e) => setReason(e.target.value)} maxLength={200} rows={2} autoFocus
            className="w-full px-3 py-2.5 text-sm resize-y" />
          <p className="text-[11px] text-[#9FB3C8] mt-1">{`At Least ${ID_EXPIRED_OVERRIDE_REASON_MIN} Characters. Recorded For This Payout Only.`}</p>
        </div>
        <div>
          <label htmlFor="promo-id-expired-pin" className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">Manager Or Owner PIN</label>
          <input id="promo-id-expired-pin" data-testid="promo-id-expired-pin" data-wedge-allow-badge="true"
            type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin}
            onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            placeholder="Enter Manager PIN" className="cmd-input w-full min-h-[44px] text-center tracking-[0.3em] text-lg font-mono" />
        </div>
        <div className="flex gap-3">
          <SatinButton variant="secondary" onClick={onCancel} disabled={busy} className="flex-1 min-h-[44px] text-sm font-semibold">Cancel</SatinButton>
          <SatinButton type="submit" variant="danger" disabled={!ready} data-testid="promo-id-expired-submit"
            className="flex-1 min-h-[44px] text-sm font-bold flex items-center justify-center gap-2">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ShieldAlert className="w-4 h-4" aria-hidden="true" />}
            Override And Pay
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
