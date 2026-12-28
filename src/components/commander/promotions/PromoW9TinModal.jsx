/**
 * IRS Form 1099-MISC Pre-Payout W-9 Taxpayer ID Gate Modal (P7-14).
 *
 * 100% browser-safe component (zero Node built-ins). Opened automatically by
 * `usePromoW9TinGate` whenever a promotional, freeroll, or league payout hits
 * `409 W9_TIN_REQUIRED_1099_MISC` (`projected_cents >= 60000` with no `v1:`
 * encrypted W-9 TIN on file).
 *
 * Offers two authoritative paths forward:
 *   1. Record 9-Digit W-9 SSN / EIN (masked input, encrypted server-side via
 *      AES-256-GCM `tinCrypto` into `commander_tax_events` before payout).
 *   2. Supervisor Override (`w9_override_reason` >= 6 characters + optional
 *      Manager/Owner PIN or badge scan when terminal session is cashier/floor),
 *      recording an immutable SHA-256 witness digest in `commander_audit_logs`.
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, Eye, EyeOff, FileCheck2, Loader2, QrCode, ShieldAlert, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinTextarea } from '../shared/SatinForms';
import { HARDWARE_SCAN_EVENT, isStaffBadgeScan } from '../../../lib/commander/hardwareWedge';

export const W9_OVERRIDE_REASON_MIN = 6;

function formatUsd(val) {
  const num = Number(val);
  const safe = Number.isFinite(num) ? num : 0;
  return `$${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function normalizeTinInputDigits(raw) {
  return String(raw || '').replace(/\D+/g, '').slice(0, 9);
}

export function isValidNineDigitTin(raw) {
  const digits = normalizeTinInputDigits(raw);
  return digits.length === 9 && digits !== '000000000';
}

export default function PromoW9TinModal({
  open,
  detail = '',
  recipientName = '',
  summary = null,
  targetMemberId = null,
  targetPlayerId = null,
  busy = false,
  error = '',
  onSubmit,
  onCancel,
}) {
  const [mode, setMode] = useState('tin');
  const [tinDigits, setTinDigits] = useState('');
  const [revealTin, setRevealTin] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [overridePin, setOverridePin] = useState('');

  useEffect(() => {
    if (open) {
      setMode('tin');
      setTinDigits('');
      setRevealTin(false);
      setOverrideReason('');
      setOverridePin('');
    }
  }, [open]);

  useEffect(() => {
    if (!open || busy || mode !== 'override') return undefined;
    const onHardwareScan = (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isStaffBadgeScan(parsed)) return;
      if (overrideReason.trim().length < W9_OVERRIDE_REASON_MIN) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;
      event.preventDefault();
      onSubmit?.({
        w9_override_reason: overrideReason.trim(),
        w9_override_pin: code,
        w9_target_member_id: targetMemberId || undefined,
        w9_target_player_id: targetPlayerId || undefined,
      });
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [open, busy, mode, overrideReason, targetMemberId, targetPlayerId, onSubmit]);

  if (!open) return null;

  const ytdUsd = summary?.ytd_usd ?? 0;
  const proposedUsd = summary?.proposed_usd ?? 0;
  const projectedUsd = summary?.projected_usd ?? 0;
  const thresholdUsd = summary?.threshold_usd ?? 600;
  const taxYear = summary?.year || new Date().getFullYear();

  const tinReady = mode === 'tin' && isValidNineDigitTin(tinDigits) && !busy;
  const overrideReady = mode === 'override'
    && overrideReason.trim().length >= W9_OVERRIDE_REASON_MIN
    && !busy;
  const ready = mode === 'tin' ? tinReady : overrideReady;

  const handleFormSubmit = (e) => {
    e.preventDefault();
    if (!ready) return;
    if (mode === 'tin') {
      onSubmit?.({
        w9_tin: normalizeTinInputDigits(tinDigits),
        w9_target_member_id: targetMemberId || undefined,
        w9_target_player_id: targetPlayerId || undefined,
      });
      return;
    }
    onSubmit?.({
      w9_override_reason: overrideReason.trim(),
      ...(overridePin.trim() ? { w9_override_pin: overridePin.trim() } : {}),
      w9_target_member_id: targetMemberId || undefined,
      w9_target_player_id: targetPlayerId || undefined,
    });
  };

  return (
    <SatinDialog
      id="promo-w9-tin"
      open={open}
      onDismiss={busy ? undefined : onCancel}
      labelledBy="promo-w9-tin-title"
      tone="danger"
      sheetClassName="w-full max-w-md p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[#2A4560] pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center justify-center shrink-0">
            <FileCheck2 className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
          </div>
          <div>
            <h3 id="promo-w9-tin-title" className="text-base font-bold text-[#F2F7FF]">
              W-9 Taxpayer ID Required (1099-MISC)
            </h3>
            <p className="text-xs text-[#9FB3C8]">
              {recipientName ? `Recipient: ${recipientName}` : 'Cumulative Promotional Threshold Reached'}
            </p>
          </div>
        </div>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={busy}
          aria-label="Close W-9 Taxpayer ID Dialog"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <SatinPanel depth="inset" className="p-3.5 space-y-2 text-xs">
        {detail && <p className="text-sm font-semibold text-[#F2F7FF]">{detail}</p>}
        <p className="text-[#BDD0E2]">
          {`IRS Form 1099-MISC Applies At ${formatUsd(thresholdUsd)} Or More In ${taxYear} Calendar-Year Promotional Winnings. Enter The Winner's 9-Digit W-9 SSN Or EIN (Encrypted Server-Side) Before Disbursing Cash.`}
        </p>
        <div className="grid grid-cols-3 gap-2 pt-1 text-center">
          <div className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
            <div className="text-[11px] text-[#9FB3C8]">Prior YTD</div>
            <div className="text-sm font-bold text-[#F2F7FF] tabular-nums">{formatUsd(ytdUsd)}</div>
          </div>
          <div className="p-2 rounded-lg bg-[#040D18] border border-[#1E3A5F]">
            <div className="text-[11px] text-[#9FB3C8]">This Payout</div>
            <div className="text-sm font-bold text-[#F2F7FF] tabular-nums">{formatUsd(proposedUsd)}</div>
          </div>
          <div className="p-2 rounded-lg bg-[#040D18] border border-[#EF4444]/60">
            <div className="text-[11px] text-[#FCA5A5]">Projected YTD</div>
            <div className="text-sm font-bold text-[#F2F7FF] tabular-nums">{formatUsd(projectedUsd)}</div>
          </div>
        </div>
      </SatinPanel>

      <div className="grid grid-cols-2 gap-2" role="tablist" aria-label="W-9 Compliance Mode">
        <SatinChip
          selected={mode === 'tin'}
          onClick={() => setMode('tin')}
          role="tab"
          aria-selected={mode === 'tin'}
          data-testid="promo-w9-mode-tin"
          className="min-h-[44px] justify-center text-xs font-bold"
        >
          Enter W-9 SSN / EIN
        </SatinChip>
        <SatinChip
          selected={mode === 'override'}
          onClick={() => setMode('override')}
          role="tab"
          aria-selected={mode === 'override'}
          data-testid="promo-w9-mode-override"
          className="min-h-[44px] justify-center text-xs font-bold"
        >
          Supervisor Override
        </SatinChip>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="promo-w9-tin-error"
          className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs font-semibold text-[#FCA5A5] flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form className="space-y-4" onSubmit={handleFormSubmit}>
        {mode === 'tin' ? (
          <div className="space-y-1.5">
            <label htmlFor="promo-w9-tin-input" className="block text-xs font-semibold text-[#BDD0E2]">
              9-Digit W-9 SSN, ITIN, Or EIN
            </label>
            <div className="flex items-center gap-2">
              <input
                id="promo-w9-tin-input"
                data-testid="promo-w9-tin-input"
                type={revealTin ? 'text' : 'password'}
                inputMode="numeric"
                autoComplete="off"
                maxLength={11}
                value={tinDigits}
                onChange={(e) => setTinDigits(normalizeTinInputDigits(e.target.value))}
                placeholder="9 Digits (Encrypted v1: At Rest)"
                className="cmd-input flex-1 min-h-[44px] px-3 text-center tracking-[0.22em] text-base font-mono"
                autoFocus
              />
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setRevealTin((v) => !v)}
                aria-label={revealTin ? 'Hide Taxpayer ID Digits' : 'Show Taxpayer ID Digits'}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center"
              >
                {revealTin ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
              </SatinButton>
            </div>
            <p className="text-[11px] text-[#9FB3C8]">
              Encrypted Immediately On The Server With AES-256-GCM (v1:). Plaintext Digits Are Never Stored Or Echoed.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label htmlFor="promo-w9-override-reason" className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
                Supervisor W-9 Override Reason
              </label>
              <SatinTextarea
                id="promo-w9-override-reason"
                data-testid="promo-w9-override-reason"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                maxLength={240}
                rows={2}
                placeholder="Signed Paper Form W-9 Verified At Cage Window"
                autoFocus
                className="w-full px-3 py-2.5 text-sm resize-y"
              />
              <p className="text-[11px] text-[#9FB3C8] mt-1">
                {`At Least ${W9_OVERRIDE_REASON_MIN} Characters. Writes An Immutable SHA-256 Audit Witness Record.`}
              </p>
            </div>
            <div>
              <label htmlFor="promo-w9-override-pin" className="block text-xs font-semibold text-[#BDD0E2] mb-1.5">
                Manager Or Owner PIN (Optional On Manager Session)
              </label>
              <input
                id="promo-w9-override-pin"
                data-testid="promo-w9-override-pin"
                data-wedge-allow-badge="true"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={overridePin}
                onChange={(e) => setOverridePin(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                placeholder="Manager PIN If Logged In As Cashier"
                className="cmd-input w-full min-h-[44px] text-center tracking-[0.25em] text-base font-mono"
              />
              <p className="text-[11px] font-semibold text-[#9FB3C8] mt-1 flex items-center gap-1.5">
                <QrCode className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                Or Write The Reason And Scan A Manager Badge QR
              </p>
            </div>
          </div>
        )}

        <div className="flex gap-3">
          <SatinButton
            type="button"
            variant="secondary"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 min-h-[44px] text-sm font-semibold"
          >
            Cancel
          </SatinButton>
          <SatinButton
            type="submit"
            variant={mode === 'tin' ? 'primary' : 'danger'}
            disabled={!ready}
            data-testid="promo-w9-tin-submit"
            className="flex-1 min-h-[44px] text-sm font-bold flex items-center justify-center gap-2"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : mode === 'tin' ? (
              <FileCheck2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <ShieldAlert className="w-4 h-4" aria-hidden="true" />
            )}
            {mode === 'tin' ? 'Save W-9 & Pay' : 'Override & Pay'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
