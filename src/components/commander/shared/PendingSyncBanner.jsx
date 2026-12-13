/**
 * Explicit Weak-Wi-Fi Pending Sync Banner (Phase 4 Item #15)
 *
 * Displays queued write actions that failed due to a network drop on weak
 * room Wi-Fi. Staff explicitly tap Retry Now (re-sending the exact original
 * Idempotency-Key) or Discard. ZERO background timers or automatic retries.
 */
import { useEffect, useState, useCallback } from 'react';
import { WifiOff, RefreshCw, Trash2, Loader2 } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';
import {
  PENDING_ACTIONS_EVENT,
  listPendingActions,
  removePendingAction,
  retryPendingAction,
} from '../../../lib/commander/offlineActionQueue';

export default function PendingSyncBanner({ venueId, onSynced, onNotify }) {
  const [items, setItems] = useState([]);
  const [busyId, setBusyId] = useState(null);

  const reload = useCallback(() => {
    if (!venueId) {
      setItems([]);
      return;
    }
    setItems(listPendingActions(venueId));
  }, [venueId]);

  useEffect(() => {
    reload();
    if (typeof window === 'undefined') return undefined;
    const onQueueChange = () => reload();
    window.addEventListener(PENDING_ACTIONS_EVENT, onQueueChange);
    window.addEventListener('storage', onQueueChange);
    return () => {
      window.removeEventListener(PENDING_ACTIONS_EVENT, onQueueChange);
      window.removeEventListener('storage', onQueueChange);
    };
  }, [reload]);

  if (!venueId || items.length === 0) return null;

  const handleRetry = async (item) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      const result = await retryPendingAction(venueId, item.id);
      reload();
      if (result.ok) {
        onNotify?.({ type: 'success', text: `Synced: ${item.label}` });
        onSynced?.(result);
      } else {
        onNotify?.({ type: 'error', text: result.error || 'Retry Failed' });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDiscard = (item) => {
    if (busyId) return;
    removePendingAction(venueId, item.id);
    reload();
    onNotify?.({ type: 'success', text: `Discarded Queued Action: ${item.label}` });
  };

  return (
    <SatinPanel
      data-testid="pending-sync-banner"
      className="rounded-xl p-3.5 border border-[#EF4444]/45 space-y-2.5 mb-4"
    >
      <div className="flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-lg bg-[#EF4444]/15 flex items-center justify-center shrink-0">
          <WifiOff className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-white">
            Pending Offline Actions ({items.length})
          </p>
          <p className="text-xs text-[#BDD0E2]">
            Saved With Original Idempotency Key. Tap Retry Now Once Wi-Fi Returns.
          </p>
        </div>
      </div>

      <div className="space-y-2">
        {items.map((item) => {
          const isBusy = busyId === item.id;
          return (
            <div
              key={item.id}
              data-testid="pending-sync-item"
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-[#040D18] border border-[#2A4560]"
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-white truncate">{item.label}</p>
                <p className="text-xs text-[#93A9C0]">
                  Queued {item.createdAt ? new Date(item.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}
                </p>
                {item.lastError && (
                  <p className="text-xs text-[#EF4444] mt-0.5">{item.lastError}</p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <SatinButton
                  variant="primary"
                  size="sm"
                  disabled={busyId !== null}
                  onClick={() => handleRetry(item)}
                  data-testid="pending-sync-retry-btn"
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  {isBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Retry Now
                </SatinButton>
                <SatinButton
                  variant="danger"
                  size="sm"
                  disabled={busyId !== null}
                  onClick={() => handleDiscard(item)}
                  data-testid="pending-sync-discard-btn"
                  className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Discard
                </SatinButton>
              </div>
            </div>
          );
        })}
      </div>
    </SatinPanel>
  );
}
