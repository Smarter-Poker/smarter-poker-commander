/**
 * Waitlist History Drawer (Table Captain "waitlist history restore")
 * Lazy-loaded inside /commander/waitlist/desk via next/dynamic({ ssr: false }).
 *
 * Lists names removed, passed or timed out in the last 24 hours and puts a
 * name back on its list with one tap. The row itself is restored (PATCH
 * status 'waiting'), so the player keeps their original join time and place
 * in line instead of being re-added at the back.
 */
import { useState, useEffect, useCallback } from 'react';
import { History, X, RefreshCw, Loader2, RotateCcw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { CLUB_CHANGED } from '../../../lib/commander/clubConfirmation';
import { titleCase } from '../../../lib/commander/formatters';

const STATUS_LABEL = { removed: 'Removed', passed: 'No-Show / Passed' };

function minutesAgo(iso) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `Joined ${m}m Ago` : `Joined ${Math.floor(m / 60)}h ${m % 60}m Ago`;
}

export default function WaitlistHistoryDrawer({ isOpen, onClose, venueId, onRestored, isCurrentClub }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await commanderFetch(`/api/commander/waitlist?venue_id=${encodeURIComponent(venueId)}&history=1`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Failed To Load Waitlist History');
        return;
      }
      if (!Array.isArray(json.data)) {
        setError('Waitlist History Unavailable');
        return;
      }
      setRows(json.data);
    } catch {
      setError('Connection Error Loading Waitlist History');
    } finally {
      setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  const restore = async (row) => {
    if (!row?.id || busyId) return;
    if (isCurrentClub && !isCurrentClub()) return setError(CLUB_CHANGED);
    setBusyId(row.id);
    setError(null);
    try {
      const res = await commanderFetch(`/api/commander/waitlist/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'waiting', expected_status: row.status }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) {
        setError(json?.error?.message || 'Failed To Restore Player');
        return;
      }
      setRows((prev) => prev.filter((r) => r.id !== row.id));
      if (onRestored) onRestored(row);
    } catch {
      setError('Connection Error Restoring Player');
    } finally {
      setBusyId(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Waitlist History"
      className="fixed inset-0 z-[80] bg-black/70 flex justify-end"
    >
      <div className="w-full max-w-lg bg-[#0A1829] border-l border-[#445E77] h-full flex flex-col">
        <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#F2F7FF]" />
            <div>
              <h2 className="text-sm font-bold text-white">Waitlist History</h2>
              <p className="text-xs text-[#BDD0E2]">Removed And No-Show Names From The Last 24 Hours</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={load}
              aria-label="Refresh Waitlist History"
              className="p-2 rounded-lg border border-[#445E77] text-[#F2F7FF] hover:bg-[#0F2236]"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Waitlist History"
              className="p-2 rounded-lg border border-[#445E77] text-[#BDD0E2] hover:bg-[#0F2236]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {error && (
            <p className="text-xs text-[#F87171] border border-[#F87171]/40 rounded-lg p-2">{error}</p>
          )}
          {loading && rows.length === 0 && (
            <div className="flex items-center gap-2 text-[#BDD0E2] text-sm">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading History
            </div>
          )}
          {!loading && rows.length === 0 && !error && (
            <p className="text-sm text-[#BDD0E2]">No Removed Or No-Show Names In The Last 24 Hours</p>
          )}
          {rows.map((row) => (
            <div
              key={row.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-[#445E77] bg-[#0F2236] p-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-bold text-white truncate">{titleCase(row.player_name || 'Player')}</p>
                <p className="text-xs text-[#BDD0E2]">
                  {String(row.game_type || '').toUpperCase()} {row.stakes || ''}
                  {' - '}
                  {STATUS_LABEL[row.status] || titleCase(String(row.status || ''))}
                </p>
                <p className="text-xs text-[#93A9C0]">{minutesAgo(row.created_at)}</p>
              </div>
              <button
                type="button"
                onClick={() => restore(row)}
                disabled={Boolean(busyId)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0C55C0] border border-[#1054AE] text-white text-xs font-bold disabled:opacity-60"
              >
                {busyId === row.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                Restore
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
