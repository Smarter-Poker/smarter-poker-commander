/**
 * Waitlist History Drawer (Table Captain "waitlist history restore")
 * Lazy-loaded inside /commander/waitlist/desk via next/dynamic({ ssr: false }).
 *
 * Lists names removed, passed or timed out in the last 24 hours and puts a
 * name back on its list with one tap. The row itself is restored (PATCH
 * status 'waiting'), so the player keeps their original join time and place
 * in line instead of being re-added at the back.
 *
 * Above the names: the signed game changes of the last seven days (lists
 * merged, a merge undone, a main game named or cleared, a seated player moved
 * by hand), read from GET /api/commander/waitlist/audit-trail (game_events).
 */
import { useState, useEffect, useCallback } from 'react';
import { History, X, RefreshCw, Loader2, RotateCcw, Combine, Crown, Undo2, ArrowRightLeft } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { CLUB_CHANGED } from '../../../lib/commander/clubConfirmation';
import { titleCase } from '../../../lib/commander/formatters';
import { SatinDialog } from '../shared/Satin';

const STATUS_LABEL = { removed: 'Removed', passed: 'No-Show / Passed' };

function minutesAgo(iso) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 60 ? `Joined ${m}m Ago` : `Joined ${Math.floor(m / 60)}h ${m % 60}m Ago`;
}

const EVENT_ICON = {
  waitlist_games_merged: Combine,
  waitlist_merge_undone: Undo2,
  waitlist_main_game_set: Crown,
  waitlist_manual_seat_move: ArrowRightLeft,
};

export function timeAgo(iso, now = Date.now()) {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 60) return `${m}m Ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m Ago`;
  return `${Math.floor(m / 1440)}d Ago`;
}

export default function WaitlistHistoryDrawer({ isOpen, onClose, venueId, onRestored, isCurrentClub }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [events, setEvents] = useState([]);
  const [eventsError, setEventsError] = useState(false);

  const loadEvents = useCallback(async () => {
    if (!venueId) return;
    try {
      const res = await commanderFetch(`/api/commander/waitlist/audit-trail?venue_id=${encodeURIComponent(venueId)}`);
      const json = await res.json().catch(() => ({}));
      const list = json?.data?.game_events;
      if (!res.ok || !json?.success || !Array.isArray(list)) { setEventsError(true); return; }
      setEvents(list);
      setEventsError(false);
    } catch {
      setEventsError(true);
    }
  }, [venueId]);

  const load = useCallback(async () => {
    if (!venueId) return;
    setLoading(true);
    setError(null);
    loadEvents();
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
  }, [venueId, loadEvents]);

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
    <SatinDialog
      id="waitlist-history-drawer"
      open={isOpen}
      onDismiss={onClose}
      label="Waitlist History"
      className="!z-[80] !justify-end !items-stretch !p-0"
      sheetClassName="!w-full !max-w-lg !h-full !max-h-full !rounded-none !border-l !border-[#445E77] !p-0 flex flex-col"
    >
        <div className="p-4 border-b border-[#445E77] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <History className="w-5 h-5 text-[#F2F7FF]" />
            <div>
              <h2 className="text-sm font-bold text-white">Waitlist History</h2>
              <p className="text-xs text-[#BDD0E2]">Game Changes, And Names Removed In The Last 24 Hours</p>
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
          <section aria-label="Game Changes" data-testid="waitlist-history-game-changes" className="space-y-2 pb-2">
            <div>
              <h3 className="text-xs font-bold tracking-wide text-white uppercase">Game Changes</h3>
              <p className="text-xs text-[#BDD0E2]">Merges, Main Games And Seat Moves From The Last 7 Days</p>
            </div>
            {eventsError && (
              <p className="text-xs text-[#F87171] border border-[#F87171]/40 rounded-lg p-2">Game Changes Could Not Be Loaded</p>
            )}
            {!eventsError && events.length === 0 && (
              <p className="text-sm text-[#BDD0E2]">No Game Changes In The Last 7 Days</p>
            )}
            {events.map((event) => {
              const Icon = EVENT_ICON[event.action] || History;
              return (
                <div
                  key={event.id || `${event.action}-${event.created_at}`}
                  data-testid="waitlist-history-game-change"
                  className="flex items-start gap-3 rounded-lg border border-[#445E77] p-3"
                  style={{
                    background: 'linear-gradient(180deg, #16314D 0%, #0F2236 14%, #0F2236 86%, #081524 100%)',
                    boxShadow: 'var(--sd-key-depth, inset 0 1px 0 rgba(255,255,255,0.10), 0 2px 6px rgba(0,0,0,0.45))',
                  }}
                >
                  <Icon className="w-4 h-4 mt-0.5 shrink-0 text-[#8FB8F0]" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white break-words">{event.title}</p>
                    {(event.details || []).length > 0 && (
                      <p className="text-xs text-[#BDD0E2] break-words">{event.details.join(' · ')}</p>
                    )}
                    <p className="text-xs text-[#93A9C0]">Signed By {titleCase(event.signed_by || 'Floor Staff')} · {timeAgo(event.created_at)}</p>
                  </div>
                </div>
              );
            })}
          </section>
          <div>
            <h3 className="text-xs font-bold tracking-wide text-white uppercase">Removed And No-Show Names</h3>
          </div>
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
    </SatinDialog>
  );
}
