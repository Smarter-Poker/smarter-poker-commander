/**
 * Second-Staff Dual-Custody PIN Dialog for promotion, high hand, and jackpot
 * payouts meeting or exceeding the venue dual-custody threshold.
 */
import { useEffect, useState } from 'react';
import { ShieldCheck, X, Loader2, AlertTriangle, QrCode } from 'lucide-react';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../../lib/commander/hardwareWedge';

export default function PromoDualCustodyModal({
  open,
  title = 'Second Staff Approval Required',
  detail = '',
  amount = 0,
  threshold = 600,
  busy = false,
  error = '',
  onSubmitPin,
  onCancel,
}) {
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (open) setPin('');
  }, [open]);

  // Allow Supervisor Badge QR (STAFF-...) scan to approve dual custody without typing PIN
  useEffect(() => {
    if (!open || busy) return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      onSubmitPin?.(code);
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, busy, onSubmitPin]);

  if (!open) return null;

  const formattedAmount = Number(amount) > 0 ? `$${Number(amount).toLocaleString()}` : '';
  const formattedThreshold = `$${Number(threshold || 600).toLocaleString()}`;

  const handleSubmit = (e) => {
    e.preventDefault();
    const cleaned = pin.trim();
    if (cleaned.length < 4 || busy) return;
    onSubmitPin?.(cleaned);
  };

  return (
    <SatinDialog
      id="promo-dual-custody"
      open={open}
      onDismiss={busy ? undefined : onCancel}
      labelledBy="promo-dual-custody-title"
      tone="warning"
      sheetClassName="w-full max-w-md p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[#2A4560] pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#1054AE]/15 border border-[#1054AE]/40 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h3 id="promo-dual-custody-title" className="text-base font-bold text-[#F2F7FF]">
              {title}
            </h3>
            <p className="text-xs text-[#9FB3C8]">
              {`Dual-Custody Threshold: ${formattedThreshold}+`}
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={busy}
          aria-label="Close Dual-Custody Dialog"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <SatinPanel depth="inset" className="p-3.5 space-y-1.5 text-sm">
        {detail && <p className="text-[#F2F7FF] font-semibold">{detail}</p>}
        {formattedAmount && (
          <p className="text-xs text-[#F2F7FF] font-bold">
            {`Payout Amount: ${formattedAmount}`}
          </p>
        )}
        <p className="text-xs text-[#BDD0E2]">
          A Second Distinct Authorized Staff Member (Owner, Manager, Admin, Cashier, Or Dual-Rate) Must Enter Their PIN Or Scan Their Supervisor Badge QR To Approve This Payout.
        </p>
        <p className="text-[11px] font-semibold text-[#9FB3C8] flex items-center gap-1.5">
          <QrCode className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
          Socket S740 Ready - Scan Supervisor Badge QR Anytime
        </p>
      </SatinPanel>

      {error && (
        <div
          role="alert"
          data-testid="dual-custody-error"
          className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="promo-dual-custody-pin"
            className="block text-xs font-semibold text-[#BDD0E2] mb-1.5"
          >
            Second Staff PIN (4 To 6 Digits)
          </label>
          <input
            id="promo-dual-custody-pin"
            data-testid="dual-custody-pin-input"
            data-wedge-allow-badge="true"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            placeholder="Enter Second Staff PIN"
            className="cmd-input w-full min-h-[44px] text-center tracking-[0.3em] text-lg font-mono"
            autoFocus
          />
        </div>

        <div className="flex gap-3">
          <SatinButton
            variant="secondary"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 min-h-[44px] text-sm font-semibold"
          >
            Cancel
          </SatinButton>
          <SatinButton
            type="submit"
            variant="primary"
            disabled={busy || pin.trim().length < 4}
            data-testid="dual-custody-submit-btn"
            className="flex-1 min-h-[44px] text-sm font-bold flex items-center justify-center gap-2"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}
            Approve Payout
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
