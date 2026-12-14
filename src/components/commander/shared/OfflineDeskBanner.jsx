/**
 * Offline desk banner (2026-12-13): "Desk Keeps Working When The Internet Drops".
 *
 * Persistent while the device is offline, with the number of queued desk
 * changes; a "Synced" confirmation once they reach the server; and a Needs
 * Attention list for anything the replay could not finish (a PIN to re-enter,
 * a sign-in, or a change the server refused, with what happened). Nothing is
 * dropped without staff seeing it. Rendered by the lazy CommanderPowerHost.
 */
import { useEffect, useState } from 'react';
import { WifiOff, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { dismissOfflineReceipt, discardOfflineItem } from '../../../lib/commander/offlineQueue';

const DESK_NOTICE_EVENT = 'commander-offline-desk-notice';

function PinRow({ row, onRetry }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const { provideDeskPin } = await import('../../../lib/commander/offlineDesk');
      if (provideDeskPin(row.id, pin)) await onRetry();
    } finally {
      setPin('');
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex items-center gap-1.5 mt-1">
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
        aria-label="Employee PIN"
        placeholder="PIN"
        data-testid="offline-attention-pin"
        className="w-20 min-h-[36px] px-2 rounded-md bg-[#040D18] border border-[#445E77] text-[#F2F7FF] text-xs"
      />
      <button type="submit" disabled={busy || pin.length < 4} className="min-h-[36px] px-3 rounded-md bg-[#2D53D3] text-[#F2F7FF] text-xs font-bold disabled:opacity-50">
        Sync Now
      </button>
    </form>
  );
}

export default function OfflineDeskBanner({ isOnline, rows = [], syncedText = null, onDismissSynced, onRetry }) {
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    const onNotice = (e) => setNotice(e?.detail?.text || null);
    window.addEventListener(DESK_NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(DESK_NOTICE_EVENT, onNotice);
  }, []);
  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const pending = rows.filter((r) => r.outcome === 'Pending');
  const attention = rows.filter((r) => r.attention);
  const queued = pending.length;

  return (
    <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[75] max-w-[92vw] flex flex-col items-center gap-2 print:hidden">
      {(!isOnline || queued > 0) && (
        <div
          role="alert"
          data-offline-banner=""
          data-testid="offline-desk-banner"
          className="px-4 py-2 rounded-full bg-[#EF4444] border border-[#F2F7FF]/25 text-[#F2F7FF] text-xs font-bold shadow-2xl flex items-center gap-2"
        >
          <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            {isOnline ? 'Syncing Queued Changes' : 'Offline: Changes Will Sync When Reconnected'}
            {queued > 0 ? <span data-testid="offline-queued-count">{` · ${queued} Queued`}</span> : null}
            {' · '}<a className="underline" href="/commander/system-info#offline-actions">Details</a>
          </span>
        </div>
      )}
      {notice && (
        <div role="status" className="px-4 py-2 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold shadow-2xl">
          {notice}
        </div>
      )}
      {isOnline && syncedText && (
        <div
          role="status"
          data-testid="offline-synced-toast"
          className="px-4 py-2 rounded-full bg-[#2D53D3] border border-[#F2F7FF]/25 text-[#F2F7FF] text-xs font-bold shadow-2xl flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{syncedText}</span>
          <button type="button" onClick={onDismissSynced} aria-label="Dismiss Synced Notice" className="p-0.5 hover:opacity-80">
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      {attention.length > 0 && (
        <div data-testid="offline-needs-attention" className="w-[min(420px,92vw)] rounded-xl bg-[#132A42] border border-[#EF4444]/45 p-3 shadow-2xl text-[#F2F7FF]">
          <p className="text-xs font-bold flex items-center gap-1.5 mb-1.5">
            <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
            Needs Attention ({attention.length})
          </p>
          <ul className="space-y-2">
            {attention.map((row) => (
              <li key={row.id} data-testid="offline-attention-item" className="text-xs">
                <p className="font-semibold">{row.label || row.category}</p>
                <p className="text-[#BDD0E2]">{row.reason}</p>
                {row.hold === 'needs_pin' && isOnline && <PinRow row={row} onRetry={onRetry} />}
                {row.hold === 'needs_sign_in' && (
                  <a href="/commander/login?expired=1" className="inline-block mt-1 underline font-bold">Sign In</a>
                )}
                <div className="flex gap-3 mt-1">
                  {row.outcome === 'Pending' ? (
                    <button type="button" onClick={() => discardOfflineItem(row.id)} className="underline text-[#BDD0E2]">Discard</button>
                  ) : (
                    <button type="button" onClick={() => dismissOfflineReceipt(row.id)} className="underline text-[#BDD0E2]">Dismiss</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
