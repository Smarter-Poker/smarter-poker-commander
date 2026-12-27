/**
 * Lazy-loaded Offline Queue & Sync Log Drawer for `/commander/table-tablets` (Phase 3 - Item #8)
 *
 * Extracted from `pages/commander/table-tablets.js` so offline queue inspection
 * and conflict discard controls load on demand rather than on initial tablet paint.
 */
import React from 'react';
import { SatinButton } from '../shared/Satin';

export default function TabletOfflineQueueDrawer({
  venueId,
  offlineQueueItems = [],
  retryingOfflineQueue = false,
  setRetryingOfflineQueue,
  setOfflineQueueItems,
  setOfflineQueueCount,
  setOfflineQueueDrawerOpen,
  retryPendingAction,
  removePendingAction,
  listPendingActions,
}) {
  return (
    <div
      role="region"
      aria-label="Offline Queue Log"
      data-testid="offline-queue-drawer"
      style={{
        position: 'fixed',
        bottom: 58,
        left: 12,
        zIndex: 2147482800,
        width: 320,
        maxWidth: 'calc(100vw - 24px)',
        padding: 12,
        borderRadius: 12,
        background: '#0A1829',
        border: '2px solid #1054AE',
        color: '#F2F7FF',
        boxShadow: '0 10px 28px rgba(0, 0, 0, 0.65)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 800 }}>
          Offline Queue &amp; Sync Log ({offlineQueueItems.length})
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          {offlineQueueItems.length > 0 && (
            <SatinButton
              variant="primary"
              size="sm"
              disabled={retryingOfflineQueue}
              data-testid="offline-queue-retry-now-btn"
              onClick={async () => {
                if (retryingOfflineQueue || !venueId) return;
                setRetryingOfflineQueue(true);
                try {
                  for (const item of offlineQueueItems) {
                    if (item?.id) await retryPendingAction(venueId, item.id).catch(() => {});
                  }
                  const remaining = listPendingActions(venueId);
                  const safeList = Array.isArray(remaining) ? remaining : [];
                  setOfflineQueueItems(safeList);
                  setOfflineQueueCount(safeList.length);
                } finally {
                  setRetryingOfflineQueue(false);
                }
              }}
              className="min-h-[44px] sm:min-h-[30px]"
              style={{ fontSize: 11 }}
            >
              {retryingOfflineQueue ? 'Retrying...' : 'Retry Now'}
            </SatinButton>
          )}
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={() => setOfflineQueueDrawerOpen(false)}
            className="min-h-[44px] sm:min-h-[30px]"
            style={{ fontSize: 11 }}
          >
            Close
          </SatinButton>
        </div>
      </div>
      {offlineQueueItems.length === 0 ? (
        <div style={{ fontSize: 11, color: '#BDD0E2' }}>All Offline Actions Synced.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 180, overflowY: 'auto' }}>
          {offlineQueueItems.map((it, idx) => (
            <div
              key={it.id || idx}
              style={{
                padding: '6px 8px',
                borderRadius: 8,
                background: '#061220',
                border: '1px solid #2A4560',
                fontSize: 11,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, color: '#F2F7FF' }}>{it.label || it.type || 'Queued Action'}</div>
                <div style={{ color: it.lastError ? '#FCA5A5' : '#BDD0E2' }}>
                  {it.lastError ? `Error: ${it.lastError}` : 'Waiting For Connection'}
                </div>
              </div>
              {it.id && (
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    removePendingAction(venueId, it.id);
                    const remaining = listPendingActions(venueId);
                    const safeList = Array.isArray(remaining) ? remaining : [];
                    setOfflineQueueItems(safeList);
                    setOfflineQueueCount(safeList.length);
                  }}
                  className="min-h-[44px] sm:min-h-[28px]"
                  style={{ fontSize: 11, flexShrink: 0 }}
                >
                  Discard
                </SatinButton>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
