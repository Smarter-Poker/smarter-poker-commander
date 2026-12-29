/**
 * Close-Day Pre-Flight Readiness & Auto-Snapshot Guardrail Card (P5-10)
 *
 * Mounted dynamically (`ssr: false`) on `pages/commander/close-day.js`.
 * Summarizes pre-close readiness:
 *  - Active cashier financial holds (`GET /api/commander/cashier/financial-holds?status=active`)
 *  - Latest logical venue configuration snapshot timestamp (`GET /api/commander/admin/venue-snapshots` when `owner`/`admin`)
 *  - 1-click "Capture Pre-Close Snapshot" (`POST /api/commander/admin/venue-snapshots` `{ action: 'capture', label: 'Pre-Close Shift Snapshot' }`)
 */
import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  ShieldCheck,
  Database,
  Lock,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  CloudOff,
  ArrowRight,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import {
  OFFLINE_QUEUE_CHANGED_EVENT,
  flushOfflineQueue,
  getOfflineOutboxSummary,
  listIdbMutations,
} from '../../../lib/commander/offlineQueue';
import { apiData, apiError, apiFailed, asArray, asNumber, asObject, readJson } from '../../../lib/commander/apiShape';

const SNAPSHOT_ROLES = ['owner', 'admin'];

function fmtCentsUsd(cents) {
  const n = asNumber(cents, 0) / 100;
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDateTime(iso) {
  if (!iso) return 'None Captured Yet';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Unavailable' : d.toLocaleString('en-US');
}

export default function CloseDayPreflightCard({ venueId, staffRole = '' }) {
  const normRole = String(staffRole || '').trim().toLowerCase();
  const canCaptureSnapshot = SNAPSHOT_ROLES.includes(normRole);

  const [activeHoldsCount, setActiveHoldsCount] = useState(0);
  const [activeHoldsCents, setActiveHoldsCents] = useState(0);
  const [latestSnapshot, setLatestSnapshot] = useState(null);
  const [loading, setLoading] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [outbox, setOutbox] = useState(() => getOfflineOutboxSummary());
  const [flushingOutbox, setFlushingOutbox] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncOutbox = () => setOutbox(getOfflineOutboxSummary());
    syncOutbox();
    listIdbMutations({ readOnly: true })
      .then(() => syncOutbox())
      .catch(() => {});
    window.addEventListener(OFFLINE_QUEUE_CHANGED_EVENT, syncOutbox);
    window.addEventListener('storage', syncOutbox);
    window.addEventListener('online', syncOutbox);
    window.addEventListener('offline', syncOutbox);
    return () => {
      window.removeEventListener(OFFLINE_QUEUE_CHANGED_EVENT, syncOutbox);
      window.removeEventListener('storage', syncOutbox);
      window.removeEventListener('online', syncOutbox);
      window.removeEventListener('offline', syncOutbox);
    };
  }, []);

  const handleFlushOutbox = async () => {
    if (flushingOutbox) return;
    setFlushingOutbox(true);
    try {
      await flushOfflineQueue(commanderFetch);
    } catch {
      /* queue event updates summary */
    } finally {
      setOutbox(getOfflineOutboxSummary());
      setFlushingOutbox(false);
    }
  };

  const loadPreflight = useCallback(async (signal = undefined) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const fetchOpts = signal ? { signal } : {};
      const holdsPromise = commanderFetch(
        `/api/commander/cashier/financial-holds?venue_id=${encodeURIComponent(String(venueId))}&status=active`,
        fetchOpts
      );
      const snapPromise = canCaptureSnapshot
        ? commanderFetch(
            `/api/commander/admin/venue-snapshots?venue_id=${encodeURIComponent(String(venueId))}`,
            fetchOpts
          ).catch(() => null)
        : Promise.resolve(null);

      const [holdsRes, snapRes] = await Promise.all([holdsPromise, snapPromise]);
      const [holdsJson, snapJson] = await Promise.all([
        readJson(holdsRes),
        snapRes ? readJson(snapRes) : Promise.resolve(null),
      ]);
      if (signal?.aborted) return;

      if (!apiFailed(holdsRes, holdsJson)) {
        const hData = apiData(holdsJson);
        const list = asArray(hData.holds).filter((h) => h?.status === 'active');
        setActiveHoldsCount(asNumber(hData.active_count, list.length));
        setActiveHoldsCents(list.reduce((sum, h) => sum + asNumber(h?.amount_cents, 0), 0));
      }

      if (canCaptureSnapshot && snapRes && !apiFailed(snapRes, snapJson)) {
        const snaps = asArray(apiData(snapJson).snapshots);
        setLatestSnapshot(snaps[0] || null);
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) return;
      setErrorMsg('Could Not Load Pre-Close Guardrail Summary');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, canCaptureSnapshot]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadPreflight(ctrl.signal);
    return () => ctrl.abort();
  }, [loadPreflight]);

  const handleCapturePreCloseSnapshot = async () => {
    if (!canCaptureSnapshot || !venueId || capturing) return;
    setCapturing(true);
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await commanderFetch('/api/commander/admin/venue-snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          action: 'capture',
          label: 'Pre-Close Shift Snapshot',
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Capture Pre-Close Snapshot'));
        return;
      }
      const snap = asObject(apiData(json).snapshot);
      setLatestSnapshot(snap);
      setStatusMsg('Captured Pre-Close Shift Configuration Snapshot');
    } catch {
      setErrorMsg('Network Error Capturing Pre-Close Configuration Snapshot');
    } finally {
      setCapturing(false);
    }
  };

  return (
    <SatinPanel depth="raised" data-testid="close-day-preflight-card" className="rounded-2xl p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-extrabold text-[#F2F7FF] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Pre-Close Cage Holds &amp; Configuration Snapshot Guardrail
          </h2>
          <p className="text-[#BDD0E2] mt-0.5">
            Verify Outstanding Cashier Holds And Seal A Pre-Close Configuration Checkpoint Before Locking The Business Day.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCaptureSnapshot && (
            <SatinButton
              variant="primary"
              size="sm"
              disabled={capturing}
              onClick={handleCapturePreCloseSnapshot}
              data-testid="close-day-capture-snapshot-btn"
              className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
            >
              {capturing ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Database className="w-4 h-4" aria-hidden="true" />}
              {capturing ? 'Capturing...' : 'Capture Pre-Close Snapshot'}
            </SatinButton>
          )}
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => loadPreflight()}
            aria-label="Refresh Pre-Close Readiness"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 text-[#BDD0E2] ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      {errorMsg && (
        <SatinPanel depth="inset" role="alert" className="p-2.5 border border-[#EF4444] text-[#F2F7FF] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </SatinPanel>
      )}

      {statusMsg && (
        <SatinPanel depth="inset" role="status" className="p-2.5 border border-[#0C55C0] text-[#F2F7FF] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#0C55C0] shrink-0" aria-hidden="true" />
          <span>{statusMsg}</span>
        </SatinPanel>
      )}

      {outbox.totalCount > 0 && (
        <SatinPanel
          depth="inset"
          role="alert"
          data-testid="close-day-unflushed-outbox-warning"
          className="p-3 border border-[#EF4444] text-[#F2F7FF] flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <CloudOff className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5">
              <div className="font-extrabold text-[#F2F7FF]">
                <span>Entries Made Here While Offline</span>
                {` (${outbox.totalCount})`}
              </div>
              <div className="text-[#BDD0E2]">
                {outbox.pendingCount > 0 && `${outbox.pendingCount} `}
                {outbox.pendingCount > 0 && <span>Pending Sync</span>}
                {outbox.pendingCount > 0 && outbox.failedCount > 0 && ' · '}
                {outbox.failedCount > 0 && `${outbox.failedCount} `}
                {outbox.failedCount > 0 && <span>Needs Attention</span>}
                {' · '}
                <span>Room Activity Changed. Recheck Readiness Before Closing</span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {outbox.pendingCount > 0 && (
              <SatinButton
                variant="primary"
                size="sm"
                disabled={flushingOutbox}
                onClick={handleFlushOutbox}
                className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${flushingOutbox ? 'animate-spin' : ''}`} aria-hidden="true" />
                {flushingOutbox ? 'Syncing...' : 'Sync Now'}
              </SatinButton>
            )}
            <Link
              href="/commander/print-station#outbox"
              className="min-h-[44px] px-3 rounded-lg bg-[#1054AE] border border-[#0C55C0] text-[#F2F7FF] text-xs font-bold inline-flex items-center gap-1.5"
            >
              <span>Open Print Station</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </SatinPanel>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <SatinPanel depth="inset" className="p-3 space-y-1">
          <div className="text-[#BDD0E2] font-semibold flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
            Active Cashier Financial Holds
          </div>
          <div className={`font-bold ${activeHoldsCount > 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
            {activeHoldsCount === 0
              ? 'Clear: 0 Active Holds'
              : `${activeHoldsCount} Active Hold(s) (${fmtCentsUsd(activeHoldsCents)})`}
          </div>
          <div className="text-[#BDD0E2]">
            {activeHoldsCount === 0
              ? 'No Unresolved Markers, NSF Returns, Or Chargebacks'
              : 'Review Active Holds In Cage Tools Before Final Close'}
          </div>
        </SatinPanel>

        <SatinPanel depth="inset" className="p-3 space-y-1">
          <div className="text-[#BDD0E2] font-semibold flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
            Latest Venue Configuration Snapshot
          </div>
          {canCaptureSnapshot ? (
            <>
              <div className="font-bold text-[#F2F7FF] truncate">
                {latestSnapshot ? (latestSnapshot.label || 'Venue Snapshot') : 'No Snapshot Captured Yet'}
              </div>
              <div className="text-[#BDD0E2]">
                {latestSnapshot ? fmtDateTime(latestSnapshot.created_at) : 'Press Capture Pre-Close Snapshot Above'}
              </div>
            </>
          ) : (
            <>
              <div className="font-bold text-[#F2F7FF]">Owner Or Admin Checkpoint</div>
              <div className="text-[#BDD0E2]">Configuration Snapshots Are Managed By Venue Owners And Admins</div>
            </>
          )}
        </SatinPanel>
      </div>
    </SatinPanel>
  );
}
