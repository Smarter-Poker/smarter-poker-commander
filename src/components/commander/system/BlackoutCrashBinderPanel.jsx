/**
 * Rolling 60-Second "ISP Fiber Blackout" Crash Binder Panel (Phase 2 — Item #10)
 *
 * Mounted via `next/dynamic(..., { ssr: false })` inside `pages/commander/system-info.js`
 * and `pages/commander/td/[tournamentId]/index.js`.
 * Built exclusively with `SatinPanel` and `SatinButton`.
 */
import { useState, useEffect, useCallback } from 'react';
import { Printer, RefreshCw, ShieldCheck, HardDriveDownload } from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  BLACKOUT_BINDER_INTERVAL_MS,
  captureLiveBlackoutSnapshot,
  loadBlackoutSnapshot,
  openBlackoutBinderPrintWindow,
} from '../../../lib/commander/blackoutCrashBinder';

export default function BlackoutCrashBinderPanel({
  venueId,
  venueName = '',
  tournamentId = null,
}) {
  const [snapshot, setSnapshot] = useState(null);
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState('');

  const syncSnapshot = useCallback(async (manual = false) => {
    if (!venueId) return;
    if (manual) setCapturing(true);
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const cached = await loadBlackoutSnapshot(venueId);
        if (cached) setSnapshot(cached);
        if (manual) setNotice('Offline Mode Active - Loaded Latest Cached Checksummed Binder.');
        return;
      }
      const fresh = await captureLiveBlackoutSnapshot({
        venueId,
        venueName,
        fetcher: commanderFetch,
        tournamentId,
      });
      if (fresh) {
        setSnapshot(fresh);
        if (manual) setNotice('Disaster Recovery Snapshot Updated & SHA-256 Verified.');
      }
    } catch {
      const cached = await loadBlackoutSnapshot(venueId);
      if (cached) setSnapshot(cached);
    } finally {
      if (manual) setCapturing(false);
    }
  }, [venueId, venueName, tournamentId]);

  useEffect(() => {
    if (!venueId) return undefined;
    let disposed = false;
    loadBlackoutSnapshot(venueId)
      .then((cached) => {
        if (!disposed && cached) setSnapshot(cached);
      })
      .catch(() => {});
    syncSnapshot(false);
    const timer = setInterval(() => {
      if (!disposed) syncSnapshot(false);
    }, BLACKOUT_BINDER_INTERVAL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [venueId, syncSnapshot]);

  if (!venueId) return null;

  const payload = snapshot?.payload || {};
  const tourneyCount = Array.isArray(payload.tournament_entries) ? payload.tournament_entries.length : 0;
  const cashCount = Array.isArray(payload.cash_sessions) ? payload.cash_sessions.length : 0;
  const waitlistCount = Array.isArray(payload.waitlist) ? payload.waitlist.length : 0;
  const drawerCount = Array.isArray(payload.drawers) ? payload.drawers.length : 0;
  const capturedLabel = payload.captured_at
    ? new Date(payload.captured_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : 'Pending First Sync';

  const handlePrint = () => {
    const opened = openBlackoutBinderPrintWindow(snapshot || { payload: { venue_id: venueId, venue_name: venueName } });
    if (!opened) {
      setNotice('Pop-Up Blocked - Allow Pop-Ups For This Terminal To Print The Offline Binder.');
    }
  };

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="blackout-crash-binder-panel"
      className="p-4 space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#F2F7FF] flex items-center gap-2">
            <HardDriveDownload className="w-4 h-4 text-[#0C55C0]" />
            ISP Fiber Blackout Emergency Floor &amp; Cage Binder (Rolling 60s Cache)
          </h3>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            Local IndexedDB + Storage Disaster Snapshot · Last Sync: <strong className="text-[#F2F7FF]">{capturedLabel}</strong>
            {snapshot?.sha256 ? ` · SHA-256 ${snapshot.sha256.slice(0, 12)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={capturing}
            onClick={() => syncSnapshot(true)}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${capturing ? 'animate-spin' : ''}`} />
            {capturing ? 'Snapshotting...' : 'Capture Snapshot Now'}
          </SatinButton>
          <SatinButton
            variant="primary"
            size="sm"
            onClick={handlePrint}
            data-testid="print-blackout-binder-btn"
            className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Offline Blackout Binder
          </SatinButton>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between">
          <span className="text-[#BDD0E2]">Tournament Stacks</span>
          <strong className="text-[#F2F7FF]">{tourneyCount}</strong>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between">
          <span className="text-[#BDD0E2]">Cash Seats</span>
          <strong className="text-[#F2F7FF]">{cashCount}</strong>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between">
          <span className="text-[#BDD0E2]">Waitlist Queue</span>
          <strong className="text-[#F2F7FF]">{waitlistCount}</strong>
        </div>
        <div className="p-2.5 rounded-lg bg-[#0D192E] border border-[#1E3A5F] flex items-center justify-between">
          <span className="text-[#BDD0E2]">Cage Drawers</span>
          <strong className="text-[#F2F7FF]">{drawerCount}</strong>
        </div>
      </div>

      {notice && (
        <p role="status" className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" />
          {notice}
        </p>
      )}
    </SatinPanel>
  );
}
