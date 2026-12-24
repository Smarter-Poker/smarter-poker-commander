/**
 * PrintStationQrBar - Follow-Me Secure Badge Release & 1-Tap QR Reprint Bar
 *
 * Mounted lazily inside `/commander/print-station`:
 *  1. Member QR Card Scan: pulls up the scanned member with 1-tap `Reprint Member Card`
 *     and 1-tap `Reprint Last Receipt` (matching queued or recent print jobs).
 *  2. Follow-Me Secure Hold (`STAFF-` Badge Release): holds sensitive `payout` / `w2g`
 *     jobs until an authorized staff member scans their `STAFF-` badge at the printer
 *     (verified server-side via `POST /api/commander/staff/verify-pin`).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CreditCard, Lock, Printer, QrCode, ShieldCheck, X } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import { getMemberCardQrPayload } from '../../../lib/commander/memberCardQr';
import { autoPrintMemberCard, getMemberCardPrintPrefs } from '../../../lib/commander/memberCardPrint';
import {
  HARDWARE_SCAN_EVENT,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../../lib/commander/hardwareWedge';
import { playScanTone, recordScanTelemetry } from '../../../lib/commander/scanFeedback';
import { SatinButton, SatinChip } from '../shared/Satin';

const FOLLOW_ME_STORAGE_KEY = 'commander_print_station_follow_me_v1';
const SENSITIVE_JOB_TYPES = new Set(['payout', 'w2g', 'tax', 'jackpot']);
const SENSITIVE_RECEIPT_KINDS = new Set([
  'w2g',
  'payout_w2g_slip',
  'tax_forms_5754',
  'express_payout_pass',
  'payout',
]);

export function isSensitivePrintJob(job) {
  if (!job) return false;
  if (SENSITIVE_JOB_TYPES.has(String(job.job_type || '').toLowerCase())) return true;
  const receipts = Array.isArray(job?.payload?.receipts) ? job.payload.receipts : [];
  return receipts.some((r) => SENSITIVE_RECEIPT_KINDS.has(String(r?.receipt_kind || '').toLowerCase()));
}

export default function PrintStationQrBar({
  venueId,
  venueName = 'Club Commander',
  queued = [],
  recent = [],
  onPrintJob,
  onFollowMeChange,
}) {
  const [followMeHold, setFollowMeHold] = useState(() => {
    if (typeof window === 'undefined') return false;
    try { return window.localStorage?.getItem(FOLLOW_ME_STORAGE_KEY) === '1'; } catch { return false; }
  });
  const [scannedMember, setScannedMember] = useState(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    onFollowMeChange?.(followMeHold);
  }, [followMeHold, onFollowMeChange]);

  const toggleFollowMe = () => {
    setFollowMeHold((prev) => {
      const next = !prev;
      try { window.localStorage?.setItem(FOLLOW_ME_STORAGE_KEY, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  const heldSensitiveJobs = useMemo(() => (
    asArray(queued).filter((j) => isSensitivePrintJob(j))
  ), [queued]);

  const matchedLastJob = useMemo(() => {
    if (!scannedMember) return null;
    const fullName = `${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim().toLowerCase();
    const allJobs = [...asArray(queued), ...asArray(recent)];
    return allJobs.find((j) => {
      const hay = `${j?.title || ''} ${j?.player_name || ''} ${JSON.stringify(j?.payload || '')}`.toLowerCase();
      return (scannedMember.id && hay.includes(String(scannedMember.id).toLowerCase()))
        || (fullName && hay.includes(fullName));
    }) || null;
  }, [scannedMember, queued, recent]);

  useEffect(() => {
    if (!venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!parsed) return;
      const code = parsed.code || parsed.raw;
      if (!code) return;

      if (isStaffBadgeScan(parsed)) {
        event.preventDefault();
        setBusy(true);
        setErrorMsg('');
        setStatusMsg('');
        try {
          const res = await commanderFetch('/api/commander/staff/verify-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venue_id: venueId, qr_code: code, purpose: 'override' }),
          });
          const json = await readJson(res);
          if (!mountedRef.current) return;
          const d = apiData(json);
          if (!res.ok || !json?.success || !d.valid) {
            playScanTone('error');
            setErrorMsg((typeof json?.error === 'string' && json.error) || json?.error?.message || 'Staff Badge Not Authorized');
            return;
          }
          const staffName = d.staff?.display_name || d.staff?.name || 'Staff';
          if (heldSensitiveJobs.length === 0) {
            playScanTone('staff_override');
            setStatusMsg(`Badge Verified (${staffName}) - No Held W-2G Or Payout Jobs Waiting`);
            return;
          }
          playScanTone('staff_override');
          for (const job of heldSensitiveJobs) {
            await onPrintJob?.(job);
          }
          const msg = `Released ${heldSensitiveJobs.length} Held Job${heldSensitiveJobs.length === 1 ? '' : 's'} By ${staffName}`;
          setStatusMsg(msg);
          recordScanTelemetry({
            venueId,
            eventType: 'print_station_followme_release',
            message: msg,
            metadata: { released_count: heldSensitiveJobs.length, staff_name: staffName },
          });
        } catch {
          if (mountedRef.current) {
            playScanTone('error');
            setErrorMsg('Network Error Verifying Staff Badge');
          }
        } finally {
          if (mountedRef.current) setBusy(false);
        }
        return;
      }

      if (!isMemberCardScan(parsed)) return;
      event.preventDefault();
      setBusy(true);
      setErrorMsg('');
      setStatusMsg('');
      try {
        const res = await commanderFetch('/api/commander/members/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ qr_code: code, venue_id: venueId, record_visit: false }),
        });
        const json = await readJson(res);
        if (!mountedRef.current) return;
        const member = apiData(json).member;
        if (!res.ok || !json?.success || !member?.id) {
          playScanTone('error');
          setErrorMsg((typeof json?.error === 'string' && json.error) || json?.error?.message || 'Member Card Not Found');
          return;
        }
        playScanTone('success');
        setScannedMember(member);
        const fullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';
        setStatusMsg(`Ready To Reprint Card Or Receipt For ${fullName}`);
      } catch {
        if (mountedRef.current) {
          playScanTone('error');
          setErrorMsg('Network Error Looking Up Member Card');
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [venueId, heldSensitiveJobs, onPrintJob]);

  const handleReprintMemberCard = async () => {
    if (!scannedMember || busy) return;
    setBusy(true);
    try {
      const prefs = getMemberCardPrintPrefs();
      const fullName = `${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim() || 'Member';
      const printRes = await autoPrintMemberCard(scannedMember, {
        venueName,
        format: prefs.format || '80mm',
        theme: prefs.theme || 'light',
      });
      if (!printRes?.printed) {
        playScanTone('error');
        setErrorMsg(printRes?.error || 'Could Not Reprint Member Card');
        return;
      }
      playScanTone('success');
      setStatusMsg(`Reprinted Member Card For ${fullName}`);
      recordScanTelemetry({
        venueId,
        eventType: 'print_station_qr_reprint',
        message: `Print Station QR Card Reprint: ${fullName}`,
        memberId: scannedMember.id,
      });
    } catch {
      playScanTone('error');
      setErrorMsg('Could Not Reprint Member Card');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="print-station-qr-bar"
      className="mb-4 rounded-xl border border-[#2A4560] bg-[#0A1829] p-3.5 space-y-2.5 text-xs text-[#F2F7FF]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <QrCode className="w-4 h-4 text-[#F2F7FF]" />
          <span className="font-bold">Print Station QR &amp; Follow-Me Release</span>
          <SatinChip
            selected={followMeHold}
            onClick={toggleFollowMe}
            data-testid="print-station-followme-toggle"
          >
            <Lock className="w-3 h-3 mr-1 inline" />
            {followMeHold ? 'Follow-Me Hold: On' : 'Follow-Me Hold: Off'}
          </SatinChip>
          {followMeHold && heldSensitiveJobs.length > 0 && (
            <span
              data-testid="print-station-held-count"
              className="px-2 py-0.5 rounded-full bg-[#EF4444]/20 border border-[#EF4444]/50 text-[#F2F7FF] font-bold"
            >
              {heldSensitiveJobs.length} Held Job{heldSensitiveJobs.length === 1 ? '' : 's'} - Scan STAFF- Badge To Release
            </span>
          )}
        </div>
        <span className="text-[11px] text-[#9FB3C8]">
          Scan Member Card For Instant Reprint · Scan STAFF- Badge To Release W-2G / Payouts
        </span>
      </div>

      {errorMsg && (
        <p role="alert" className="text-xs font-semibold text-[#EF4444]">{errorMsg}</p>
      )}
      {statusMsg && (
        <p role="status" className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>{statusMsg}</span>
        </p>
      )}

      {scannedMember && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#040D18] border border-[#2A4560] px-3 py-2">
          <div className="min-w-0">
            <p className="font-bold text-[#F2F7FF]">
              {`${scannedMember.first_name || ''} ${scannedMember.last_name || ''}`.trim() || 'Member'}
            </p>
            <p className="text-[11px] text-[#9FB3C8] font-mono">{scannedMember.member_number || scannedMember.qr_code}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SatinButton
              type="button"
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={handleReprintMemberCard}
              data-testid="print-station-reprint-card-btn"
            >
              <CreditCard className="w-3.5 h-3.5 mr-1 inline" /> Reprint Member Card
            </SatinButton>
            {matchedLastJob && (
              <SatinButton
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => onPrintJob?.(matchedLastJob)}
                data-testid="print-station-reprint-receipt-btn"
              >
                <Printer className="w-3.5 h-3.5 mr-1 inline" /> Reprint Last Receipt
              </SatinButton>
            )}
            <button
              type="button"
              aria-label="Clear Scanned Member"
              onClick={() => { setScannedMember(null); setStatusMsg(''); setErrorMsg(''); }}
              className="p-1 text-[#9FB3C8] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
