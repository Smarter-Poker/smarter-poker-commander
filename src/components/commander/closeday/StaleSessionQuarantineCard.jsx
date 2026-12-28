/**
 * Close-Day Overnight Ghost-Seat & Stale Time-Session (>18h) Quarantine Card (P4-06)
 *
 * Previews `>18h` orphaned occupied table seats and active time sessions via
 * `GET /api/commander/floor/stale-session-quarantine` and clears them in 1 click.
 */
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { apiData, apiError, apiFailed, asArray, asNumber, readJson } from '../../../lib/commander/apiShape';

export default function StaleSessionQuarantineCard({
  venueId,
  maxHours = 18,
  onQuarantined,
  onNotify,
}) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [preview, setPreview] = useState({
    staleSeatsCount: 0,
    staleSessionsCount: 0,
    staleSeats: [],
    staleSessions: [],
    cutoffAt: null,
  });

  const loadPreview = useCallback(async (signal) => {
    if (!venueId) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const opts = signal instanceof AbortSignal ? { signal } : {};
      const res = await commanderFetch(
        `/api/commander/floor/stale-session-quarantine?venue_id=${encodeURIComponent(venueId)}&max_hours=${encodeURIComponent(maxHours)}`,
        opts,
      );
      const json = await readJson(res);
      if (signal?.aborted) return;
      if (apiFailed(res, json)) {
        setErrorMsg(apiError(res, json, 'Could Not Check Stale Seats And Time Sessions'));
        return;
      }
      const d = apiData(json);
      setPreview({
        staleSeatsCount: asNumber(d.stale_seats_count, 0),
        staleSessionsCount: asNumber(d.stale_time_sessions_count, 0),
        staleSeats: asArray(d.stale_seats),
        staleSessions: asArray(d.stale_time_sessions),
        cutoffAt: d.cutoff_at || null,
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setErrorMsg('Could Not Load Stale Session Preview');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [venueId, maxHours]);

  useEffect(() => {
    const ctrl = new AbortController();
    loadPreview(ctrl.signal);
    return () => ctrl.abort();
  }, [loadPreview]);

  const handleQuarantineNow = async () => {
    if (!venueId || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await commanderFetch('/api/commander/floor/stale-session-quarantine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          max_hours: maxHours,
        }),
      });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        const msg = apiError(res, json, 'Unable To Quarantine Stale Seats And Sessions');
        setErrorMsg(msg);
        onNotify?.({ type: 'error', text: msg });
        return;
      }
      const d = apiData(json);
      const clearedSeats = asNumber(d.stale_seats_count, 0);
      const clearedSessions = asNumber(d.stale_time_sessions_count, 0);
      broadcastChange('tables');
      broadcastChange('waitlist');
      broadcastChange('time_billing');
      onNotify?.({
        type: 'success',
        text: `Quarantined ${clearedSeats} Ghost Seat(s) And ${clearedSessions} Stale Time Session(s)`,
      });
      await loadPreview();
      onQuarantined?.();
    } catch {
      const msg = 'Network Error Running Stale Session Quarantine';
      setErrorMsg(msg);
      onNotify?.({ type: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const totalStale = preview.staleSeatsCount + preview.staleSessionsCount;

  return (
    <SatinPanel
      as="section"
      depth="raised"
      data-testid="close-day-stale-session-quarantine-card"
      className="rounded-2xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {totalStale > 0 ? (
            <AlertTriangle className="w-5 h-5 text-[#EF4444] shrink-0" aria-hidden="true" />
          ) : (
            <ShieldCheck className="w-5 h-5 text-[#1054AE] shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-[#F2F7FF]">
              Overnight Ghost-Seat &amp; Stale Time-Session Guard (&gt;{maxHours}h)
            </h2>
            <p className="text-xs text-[#BDD0E2]">
              {loading
                ? 'Scanning Floor Seats And Active Time Clocks...'
                : totalStale > 0
                  ? `${preview.staleSeatsCount} Orphaned Seat(s) · ${preview.staleSessionsCount} Stale Active Time Session(s)`
                  : `Zero Orphaned Seats Or Stale Active Time Sessions Over ${maxHours} Hours`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => loadPreview()}
            disabled={loading || submitting}
            aria-label="Refresh Stale Session Check"
            className="min-h-[44px] min-w-[44px] p-2 flex items-center justify-center"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </SatinButton>
          {totalStale > 0 && (
            <SatinButton
              variant="primary"
              size="sm"
              disabled={submitting}
              onClick={handleQuarantineNow}
              data-testid="quarantine-stale-sessions-btn"
              className="min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Clock className="w-4 h-4" aria-hidden="true" />
              )}
              {submitting ? 'Quarantining...' : 'Quarantine Stale Seats & Sessions'}
            </SatinButton>
          )}
        </div>
      </div>

      {errorMsg && (
        <p role="alert" className="text-xs font-semibold text-[#EF4444]">
          {errorMsg}
        </p>
      )}

      {!loading && totalStale > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {preview.staleSeats.slice(0, 6).map((seat, idx) => (
            <SatinPanel
              key={`seat-${seat.table_number}-${seat.seat_number}-${idx}`}
              depth="inset"
              className="p-2.5 flex items-center justify-between gap-2"
            >
              <span className="font-bold text-[#F2F7FF]">
                Table {seat.table_number} · Seat {seat.seat_number}
              </span>
              <span className="text-[#BDD0E2] truncate">
                {seat.player_name || 'Occupied Seat'}
              </span>
            </SatinPanel>
          ))}
          {preview.staleSessions.slice(0, 6).map((sess, idx) => (
            <SatinPanel
              key={`sess-${sess.id || idx}`}
              depth="inset"
              className="p-2.5 flex items-center justify-between gap-2"
            >
              <span className="font-bold text-[#F2F7FF]">
                Time Clock {sess.table_number ? `· Table ${sess.table_number}` : ''}
              </span>
              <span className="text-[#BDD0E2] truncate">
                {sess.player_name || 'Active Time Session'}
              </span>
            </SatinPanel>
          ))}
        </div>
      )}

      {!loading && totalStale === 0 && !errorMsg && (
        <div className="flex items-center gap-2 text-xs text-[#BDD0E2]">
          <CheckCircle2 className="w-4 h-4 text-[#1054AE] shrink-0" aria-hidden="true" />
          <span>Floor Seats And Active Time Clocks Verified Clean For Close Day</span>
        </div>
      )}
    </SatinPanel>
  );
}
