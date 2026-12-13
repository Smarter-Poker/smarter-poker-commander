/**
 * ShiftHardwareScanSummaryCard - Compact Hardware & QR Scan Audit Summary
 *
 * Mounted via next/dynamic({ ssr: false }) inside Shift Handoff and Close Day
 * (Z-Report) so supervisors see shift scan volume, lost cards rotated,
 * blocked/self-excluded hits, pending offline scans, and S740 readiness
 * without adding First-Load JS weight or failing if telemetry is restricted.
 */
import { useEffect, useState } from 'react';
import { QrCode, ShieldAlert, CheckCircle2, AlertTriangle } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, asArray, readJson } from '../../../lib/commander/apiShape';
import {
  getLocalScannerTestResult,
  SCAN_TELEMETRY_EVENT_TYPES,
} from '../../../lib/commander/scanFeedback';

const SCAN_EVENT_SET = new Set(SCAN_TELEMETRY_EVENT_TYPES);

export default function ShiftHardwareScanSummaryCard({ venueId }) {
  const [summary, setSummary] = useState(null);
  const [localTest, setLocalTest] = useState(null);
  const [pendingOfflineScans, setPendingOfflineScans] = useState(0);

  useEffect(() => {
    setLocalTest(getLocalScannerTestResult());
    if (typeof window !== 'undefined' && venueId) {
      try {
        const raw = window.localStorage.getItem(`commander_pending_actions_v1:${venueId}`);
        const list = raw ? JSON.parse(raw) : [];
        setPendingOfflineScans(Array.isArray(list) ? list.length : 0);
      } catch {
        setPendingOfflineScans(0);
      }
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    let active = true;
    commanderFetch(`/api/commander/activity?venue_id=${encodeURIComponent(venueId)}&limit=200`)
      .then((res) => readJson(res).then((json) => ({ res, json })))
      .then(({ res, json }) => {
        if (!active || !res.ok || !json?.success) return;
        const rows = asArray(apiData(json).activities || apiData(json).items || json?.data);
        const cutoff = Date.now() - 12 * 60 * 60 * 1000;
        let totalScans = 0;
        let cardsRotated = 0;
        let blockedAttempts = 0;
        for (const r of rows) {
          const ts = Date.parse(r?.created_at || '');
          if (Number.isFinite(ts) && ts < cutoff) continue;
          const ev = String(r?.event_type || '');
          if (!SCAN_EVENT_SET.has(ev)) continue;
          totalScans += 1;
          if (ev === 'qr_card_revoked') cardsRotated += 1;
          if (ev === 'qr_scan_blocked') blockedAttempts += 1;
        }
        setSummary({ totalScans, cardsRotated, blockedAttempts });
      })
      .catch(() => { /* fail-open for non-manager / offline */ });
    return () => { active = false; };
  }, [venueId]);

  return (
    <div
      data-testid="shift-hardware-scan-summary"
      className="bg-[#0A1829] rounded-xl p-4 border border-[#445E77] space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <QrCode size={16} className="text-[#F2F7FF]" />
          <span className="text-xs font-bold uppercase tracking-wider text-white">
            Hardware &amp; QR Scan Shift Summary
          </span>
        </div>
        <span className="text-[11px] font-semibold text-[#BDD0E2] inline-flex items-center gap-1">
          {localTest?.ok ? (
            <>
              <CheckCircle2 size={13} className="text-[#F2F7FF]" />
              S740 Verified{localTest.avgInterKeyMs != null ? ` (${localTest.avgInterKeyMs}ms/Key)` : ''}
            </>
          ) : (
            <>
              <AlertTriangle size={13} className="text-[#BDD0E2]" />
              S740 Not Self-Tested On This Terminal
            </>
          )}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
        <div className="bg-[#040D18] rounded-lg p-2.5 border border-[#2A4560]">
          <div className="text-base font-extrabold text-[#F2F7FF]">
            {summary ? summary.totalScans : '--'}
          </div>
          <div className="text-[11px] text-[#9FB3C8]">Shift QR Scans (12h)</div>
        </div>
        <div className="bg-[#040D18] rounded-lg p-2.5 border border-[#2A4560]">
          <div className="text-base font-extrabold text-[#F2F7FF]">
            {summary ? summary.cardsRotated : '--'}
          </div>
          <div className="text-[11px] text-[#9FB3C8]">Lost Cards Rotated</div>
        </div>
        <div className="bg-[#040D18] rounded-lg p-2.5 border border-[#2A4560]">
          <div className={`text-base font-extrabold ${summary && summary.blockedAttempts > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {summary ? summary.blockedAttempts : '--'}
          </div>
          <div className="text-[11px] text-[#9FB3C8]">Blocked / Excluded Hits</div>
        </div>
        <div className="bg-[#040D18] rounded-lg p-2.5 border border-[#2A4560]">
          <div className={`text-base font-extrabold ${pendingOfflineScans > 0 ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
            {pendingOfflineScans}
          </div>
          <div className="text-[11px] text-[#9FB3C8]">Pending Offline Scans</div>
        </div>
      </div>

      {pendingOfflineScans > 0 && (
        <div className="rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/45 px-3 py-2 flex items-center gap-2 text-xs text-[#F2F7FF]">
          <ShieldAlert size={14} className="text-[#EF4444] shrink-0" />
          <span>{pendingOfflineScans} Offline Action{pendingOfflineScans === 1 ? '' : 's'} Still Queued On This Terminal. Replay Before Closing Shift.</span>
        </div>
      )}
    </div>
  );
}
