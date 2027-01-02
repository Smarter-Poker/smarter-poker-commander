/**
 * Offline Outbox Inspector & Local Print-Bridge Pre-Check Panel (P6-10)
 *
 * Mounted dynamically (`ssr: false`) on `pages/commander/print-station.js`
 * and `pages/commander/waitlist/desk.js`.
 *
 * Inspects:
 *  1. Queued offline mutations across IndexedDB / localStorage (`offlineQueue.js`),
 *     venue-scoped pending writes (`offlineActionQueue.js`), and tablet queues
 *     (`tabletOfflineQueue.js`), with manual 1-tap Sync / Retry Now.
 *  2. Localhost Companion Print Bridge (`http://127.0.0.1:18100/health`) using
 *     `AbortSignal.timeout(2500)` (with `AbortController` fallback) and clear
 *     browser / CSP-safe fallback status messaging.
 *  3. Hardware peripheral capability pre-check (M280 WebUSB, WebHID, Web Serial).
 */
import { useState, useEffect, useCallback } from 'react';
import {
  Wifi,
  Printer,
  Usb,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { SatinPanel, SatinButton } from '../shared/Satin';
import {
  OFFLINE_QUEUE_EVENT,
  getOfflineQueueStats,
  flushOfflineQueue,
} from '../../../lib/commander/offlineQueue';
import {
  PENDING_ACTIONS_EVENT,
  listPendingActions,
  retryPendingAction,
} from '../../../lib/commander/offlineActionQueue';
import {
  TABLET_QUEUE_PREFIX,
  TABLET_QUEUE_CHANGE_EVENT,
} from '../../../lib/commander/tabletOfflineQueue';
import {
  LAN_BRIDGE_BASE_URL,
  getSavedLanBridgeConfig,
} from '../../../lib/commander/lanPrintClient';
import { isClubJaqkDemoBrowserSession } from '../../../lib/commander/clubJaqkDemoSession';

const BRIDGE_HEALTH_URL = `${LAN_BRIDGE_BASE_URL}/health`;

function createTimeoutSignal(ms = 2500) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return { signal: AbortSignal.timeout(ms), clear: () => {} };
  }
  if (typeof AbortController === 'function') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return { signal: ctrl.signal, clear: () => clearTimeout(timer) };
  }
  return { signal: undefined, clear: () => {} };
}

function countTabletQueuedItems() {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  let total = 0;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(TABLET_QUEUE_PREFIX)) {
        const parsed = JSON.parse(window.localStorage.getItem(key) || '[]');
        if (Array.isArray(parsed)) total += parsed.length;
      }
    }
  } catch {
    return 0;
  }
  return total;
}

function detectHardwareSupport() {
  if (typeof navigator === 'undefined') {
    return { webUsbM280: false, webHid: false, webSerial: false, online: true };
  }
  return {
    webUsbM280: Boolean(navigator.usb && typeof navigator.usb.getDevices === 'function'),
    webHid: Boolean(navigator.hid && typeof navigator.hid.getDevices === 'function'),
    webSerial: Boolean(navigator.serial && typeof navigator.serial.getPorts === 'function'),
    online: navigator.onLine !== false,
  };
}

export async function probePrintBridgePrecheck(fetchImpl = typeof fetch === 'function' ? fetch : null) {
  if (typeof window !== 'undefined' && isClubJaqkDemoBrowserSession()) {
    return {
      online: false,
      paired: false,
      version: '',
      note: 'Sample Sandbox Virtual Print Preview Active. Browser Print & Cloud Queue Remain Ready.',
    };
  }
  if (!fetchImpl) {
    return {
      online: false,
      paired: false,
      version: '',
      note: 'Browser Print & Cloud Queue Active (Fetch Unavailable)',
    };
  }
  const saved = getSavedLanBridgeConfig();
  const headers = { Accept: 'application/json' };
  if (saved.bridgeToken) {
    headers['X-Bridge-Token'] = saved.bridgeToken;
  }
  const timeout = createTimeoutSignal(2500);
  try {
    const res = await fetchImpl(BRIDGE_HEALTH_URL, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      headers,
      ...(timeout.signal ? { signal: timeout.signal } : {}),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      return {
        online: false,
        paired: false,
        version: '',
        note: 'Local Bridge Unreachable On 127.0.0.1:18100. Browser Print & Cloud Queue Remain Ready.',
      };
    }
    return {
      online: true,
      paired: Boolean(json.paired),
      version: typeof json.version === 'string' ? json.version : '',
      note: json.paired
        ? 'Local Print Bridge Online & Paired On 127.0.0.1:18100'
        : 'Local Print Bridge Online On 127.0.0.1:18100 (Token Unpaired, Browser Print Ready)',
    };
  } catch {
    return {
      online: false,
      paired: false,
      version: '',
      note: 'Local Print Bridge Not Running Or Blocked By Browser CSP. Standard Browser & Cloud Print Queue Remain Ready.',
    };
  } finally {
    timeout.clear();
  }
}

export default function OfflineOutboxAndPrintBridgePanel({
  venueId,
  compact = false,
}) {
  const [expanded, setExpanded] = useState(!compact);
  const [outbox, setOutbox] = useState({
    idbCount: 0,
    localCount: 0,
    venuePendingCount: 0,
    tabletCount: 0,
    totalPending: 0,
    storageEngine: 'indexeddb',
  });
  const [bridge, setBridge] = useState({
    checked: false,
    online: false,
    paired: false,
    version: '',
    note: 'Checking Local Print Bridge (127.0.0.1:18100)...',
  });
  const [hardware, setHardware] = useState(() => detectHardwareSupport());
  const [probing, setProbing] = useState(false);
  const [flushing, setFlushing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const refreshOutbox = useCallback(async () => {
    try {
      const stats = await getOfflineQueueStats({ readOnly: true });
      const venuePending = venueId ? listPendingActions(venueId) : [];
      const tabletCount = countTabletQueuedItems();
      const basePending = Math.max(Number(stats.idbCount) || 0, Number(stats.localStorageCount) || 0);
      const totalPending = basePending + venuePending.length + tabletCount;
      setOutbox({
        idbCount: Number(stats.idbCount) || 0,
        localCount: Number(stats.localStorageCount) || 0,
        venuePendingCount: venuePending.length,
        tabletCount,
        totalPending,
        storageEngine: stats.storageEngine || 'localStorage',
      });
      setHardware(detectHardwareSupport());
    } catch {
      setHardware(detectHardwareSupport());
    }
  }, [venueId]);

  const runBridgeCheck = useCallback(async () => {
    setProbing(true);
    try {
      const [, bridgeRes] = await Promise.all([
        refreshOutbox(),
        probePrintBridgePrecheck(),
      ]);
      setBridge({ checked: true, ...bridgeRes });
    } finally {
      setProbing(false);
    }
  }, [refreshOutbox]);

  useEffect(() => {
    let active = true;
    Promise.all([refreshOutbox(), probePrintBridgePrecheck()])
      .then(([, bridgeRes]) => {
        if (active) {
          setBridge({ checked: true, ...bridgeRes });
        }
      })
      .catch(() => {});

    const onQueueEvent = () => {
      refreshOutbox();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(OFFLINE_QUEUE_EVENT, onQueueEvent);
      window.addEventListener(PENDING_ACTIONS_EVENT, onQueueEvent);
      window.addEventListener(TABLET_QUEUE_CHANGE_EVENT, onQueueEvent);
      window.addEventListener('online', onQueueEvent);
      window.addEventListener('offline', onQueueEvent);
    }
    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener(OFFLINE_QUEUE_EVENT, onQueueEvent);
        window.removeEventListener(PENDING_ACTIONS_EVENT, onQueueEvent);
        window.removeEventListener(TABLET_QUEUE_CHANGE_EVENT, onQueueEvent);
        window.removeEventListener('online', onQueueEvent);
        window.removeEventListener('offline', onQueueEvent);
      }
    };
  }, [refreshOutbox]);

  const handleFlushOutbox = async () => {
    if (flushing) return;
    setFlushing(true);
    setStatusMsg('');
    try {
      const flushRes = await flushOfflineQueue();
      let retriedVenue = 0;
      if (venueId) {
        const pending = listPendingActions(venueId).filter((a) => !a.requiresPinReauth);
        for (const item of pending) {
          const r = await retryPendingAction(venueId, item.id);
          if (r.ok) retriedVenue += 1;
        }
      }
      await refreshOutbox();
      const totalSynced = (Number(flushRes?.flushed) || 0) + retriedVenue;
      setStatusMsg(
        totalSynced > 0
          ? `Synced ${totalSynced} Queued Offline Mutation${totalSynced === 1 ? '' : 's'}`
          : 'Outbox Checked. Zero Replayable Mutations Pending.'
      );
    } catch {
      setStatusMsg('Could Not Replay Offline Outbox While Connection Is Unstable');
    } finally {
      setFlushing(false);
    }
  };

  return (
    <SatinPanel
      depth="raised"
      data-testid="offline-outbox-print-bridge-panel"
      className="p-3.5 space-y-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
            <Printer className="w-4 h-4 text-[#0C55C0]" aria-hidden="true" />
            Offline Outbox &amp; Print-Bridge Pre-Check
          </span>
          <span
            className={`px-2.5 py-0.5 rounded-full font-semibold border ${
              outbox.totalPending > 0
                ? 'bg-[#0D192E] border-[#EF4444] text-[#EF4444]'
                : 'bg-[#102238] border-[#1054AE] text-[#F2F7FF]'
            }`}
          >
            {outbox.totalPending} Queued In Outbox
          </span>
          <span className="px-2.5 py-0.5 rounded-full font-semibold bg-[#102238] border border-[#1E3A5F] text-[#BDD0E2]">
            {bridge.online ? 'Bridge 18100 Online' : 'Browser Print Mode'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={probing}
            onClick={runBridgeCheck}
            data-testid="outbox-bridge-recheck-btn"
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Pre-Check
          </SatinButton>
          {compact && (
            <SatinButton
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="min-h-[44px] px-2.5 text-xs font-semibold flex items-center gap-1"
            >
              {expanded ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
              {expanded ? 'Hide' : 'Details'}
            </SatinButton>
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <SatinPanel depth="inset" className="p-3 space-y-1">
              <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                Offline Mutation Outboxes
              </div>
              <div className="text-[#BDD0E2]">
                IndexedDB / Queue: <strong className="text-[#F2F7FF]">{Math.max(outbox.idbCount, outbox.localCount)}</strong>
                {' | '}Desk Pending: <strong className="text-[#F2F7FF]">{outbox.venuePendingCount}</strong>
                {' | '}Tablet: <strong className="text-[#F2F7FF]">{outbox.tabletCount}</strong>
              </div>
              <div className="text-[#9FB3C8]">
                Network: {hardware.online ? 'Online' : 'Offline'} ({outbox.storageEngine})
              </div>
            </SatinPanel>

            <SatinPanel depth="inset" className="p-3 space-y-1">
              <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Printer className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                Local Print Bridge (127.0.0.1:18100)
              </div>
              <div className="text-[#BDD0E2]">{bridge.note}</div>
            </SatinPanel>

            <SatinPanel depth="inset" className="p-3 space-y-1">
              <div className="font-bold text-[#F2F7FF] flex items-center gap-1.5">
                <Usb className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                Scanner &amp; HID Hardware Readiness
              </div>
              <div className="text-[#BDD0E2]">
                M280 WebUSB: <strong className="text-[#F2F7FF]">{hardware.webUsbM280 ? 'Available' : 'Wedge / Camera'}</strong>
              </div>
              <div className="text-[#BDD0E2]">
                WebHID: <strong className="text-[#F2F7FF]">{hardware.webHid ? 'Available' : 'Keyboard Wedge Active'}</strong>
                {' | '}Serial: <strong className="text-[#F2F7FF]">{hardware.webSerial ? 'Available' : 'Unavailable'}</strong>
              </div>
            </SatinPanel>
          </div>

          {outbox.totalPending > 0 && hardware.online && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[#BDD0E2] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
                {outbox.totalPending} Offline Write{outbox.totalPending === 1 ? '' : 's'} Ready For Idempotent Replay
              </span>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={flushing}
                onClick={handleFlushOutbox}
                data-testid="outbox-sync-now-btn"
                className="min-h-[44px] px-3.5 text-xs font-semibold flex items-center gap-1.5"
              >
                {flushing ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                Sync Queued Writes
              </SatinButton>
            </div>
          )}

          {statusMsg && (
            <div role="status" className="text-[#F2F7FF] font-semibold">
              {statusMsg}
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
