/**
 * Offline desk banner: "Desk Keeps Working When The Internet Drops".
 *
 * Shown while the device is offline or anything still waits, with the number of
 * queued changes; a "Synced" confirmation once they reach the server; and a
 * Needs Attention list for what could not be finished (a sign-in, or a change
 * the server refused, with its reason). Nothing leaves the list unless staff
 * dismiss it. Rendered by the on-demand CommanderPowerHost.
 */
import { useState } from 'react';
import { WifiOff, CheckCircle2, AlertTriangle, RefreshCw, X } from 'lucide-react';
import { SatinButton, SatinPanel } from './Satin';
import { dismissOfflineReceipt, discardOfflineItem } from '../../../lib/commander/offlineQueue';

export default function OfflineDeskBanner({ isOnline, rows = [], syncedText = null, onDismissSynced, onRetry }) {
  const [busy, setBusy] = useState(false);
  const attention = rows.filter((r) => r.attention);
  const queued = rows.filter((r) => r.outcome === 'Pending').length;
  const syncNow = async () => {
    if (busy) return;
    setBusy(true);
    try { await onRetry?.(); } finally { setBusy(false); }
  };

  return (
    <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[75] max-w-[92vw] flex flex-col items-center gap-2 print:hidden">
      {(!isOnline || queued > 0) && (
        <div
          role="alert"
          data-offline-banner=""
          data-testid="offline-desk-banner"
          className="px-4 py-2 rounded-2xl bg-[#EF4444] border border-[#F2F7FF]/25 text-[#F2F7FF] text-xs font-bold shadow-2xl flex flex-wrap items-center gap-x-2 gap-y-1"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{isOnline ? 'Waiting To Sync' : 'Offline: Changes Will Sync When Reconnected'}</span>
          {queued > 0 && (
            <>
              <span data-testid="offline-queued-count">{`${queued} Queued`}</span>
              <span>Stay Signed In Until They Sync</span>
            </>
          )}
          <a className="underline" href="/commander/system-info#offline-actions">Details</a>
          {isOnline && queued > 0 && (
            <SatinButton size="sm" className="px-3 py-1.5" disabled={busy} onClick={syncNow} data-testid="offline-sync-now">
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" /> Sync Now
            </SatinButton>
          )}
        </div>
      )}
      {isOnline && syncedText && (
        <div
          role="status"
          data-testid="offline-synced-toast"
          className="px-4 py-2 rounded-full bg-[#0C55C0] border border-[#F2F7FF]/25 text-[#F2F7FF] text-xs font-bold shadow-2xl flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{syncedText}</span>
          <button type="button" onClick={onDismissSynced} aria-label="Dismiss Synced Notice" className="p-0.5 hover:opacity-80">
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      {attention.length > 0 && (
        <SatinPanel role="alert" data-testid="offline-needs-attention" className="w-[min(420px,92vw)] max-h-[50vh] overflow-y-auto rounded-xl border border-[#EF4444]/45 p-3 shadow-2xl text-[#F2F7FF]">
          <p className="text-xs font-bold flex items-center gap-1.5 mb-1.5">
            <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
            <span>Needs Attention</span> <span>{attention.length}</span>
          </p>
          <ul className="space-y-2">
            {attention.map((row) => (
              <li key={row.id} data-testid="offline-attention-item" className="text-xs">
                <p className="font-semibold">{row.label || row.category}</p>
                <p className="text-[#BDD0E2]">{row.reason}</p>
                <div className="flex items-center gap-3 mt-1">
                  {row.hold === 'needs_sign_in' && (
                    <a href="/commander/login?expired=1" className="underline font-bold">Sign In</a>
                  )}
                  {row.outcome === 'Pending' ? (
                    <SatinButton variant="danger" size="sm" className="px-3 py-1.5" onClick={() => discardOfflineItem(row.id)}>Discard</SatinButton>
                  ) : (
                    <SatinButton size="sm" className="px-3 py-1.5" onClick={() => dismissOfflineReceipt(row.id)}>Dismiss</SatinButton>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </SatinPanel>
      )}
    </div>
  );
}
