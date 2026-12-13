/**
 * Active PIN Lockouts Management Banner
 *
 * Loads active PIN lockouts for the venue (Owners, Managers, and Admins only).
 * Renders nothing when zero active lockouts exist. When lockouts are present,
 * displays a SatinPanel alert card with scope, remaining wait time, failure
 * count, and Clear Lockout / Clear All Lockouts actions.
 */
import { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, Clock, Loader2, ShieldAlert, Unlock } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { MANAGER_ROLES, hasRole } from '../../../lib/commander/roleGuard';

function formatWaitRemaining(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s >= 7200) return `${Math.ceil(s / 3600)} Hours Remaining`;
  if (s >= 3600) return '1 Hour Remaining';
  if (s >= 120) return `${Math.ceil(s / 60)} Minutes Remaining`;
  if (s >= 60) return '1 Minute Remaining';
  return `${Math.max(1, s)} Seconds Remaining`;
}

function scopeDisplayLabel(item) {
  if (typeof item?.label === 'string' && item.label.trim()) return item.label.trim();
  if (item?.scope === 'venue') return 'Venue-Wide PIN Lockout';
  if (item?.scope === 'device') return 'Enrolled Terminal';
  if (item?.scope === 'staff') return 'Staff Session';
  if (item?.scope === 'terminal') return 'Terminal Rate Limit';
  return 'PIN Lockout';
}

export default function PinLockoutBanner({ staffSession, onCleared }) {
  const canManageLockouts = hasRole(staffSession, MANAGER_ROLES);
  const venueId = staffSession?.venue_id ?? null;

  const [lockouts, setLockouts] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [clearingId, setClearingId] = useState(null);
  const [clearError, setClearError] = useState('');

  const fetchLockouts = useCallback(async (signal) => {
    if (!canManageLockouts || venueId === null || venueId === undefined) return;
    try {
      const res = await commanderFetch(
        '/api/commander/staff/pin-lockouts',
        signal ? { signal } : {},
      );
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setLoaded(true);
        return;
      }
      const payload = apiData(json);
      setLockouts(asArray(payload.lockouts));
      setLoaded(true);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setLoaded(true);
    }
  }, [canManageLockouts, venueId]);

  useEffect(() => {
    if (!canManageLockouts || venueId === null || venueId === undefined) return undefined;
    const controller = new AbortController();
    fetchLockouts(controller.signal);
    return () => {
      controller.abort();
    };
  }, [canManageLockouts, venueId, fetchLockouts]);

  const handleClear = useCallback(async (targetId) => {
    if (clearingId !== null) return;
    setClearingId(targetId ? String(targetId) : 'ALL');
    setClearError('');
    try {
      const url = targetId
        ? `/api/commander/staff/pin-lockouts?id=${encodeURIComponent(String(targetId))}`
        : '/api/commander/staff/pin-lockouts';
      const res = await commanderFetch(url, { method: 'DELETE' });
      const json = await readJson(res);
      if (apiFailed(res, json)) {
        setClearError(extractErrorMessage(json, 'Failed To Clear PIN Lockout. Please Try Again.'));
        return;
      }
      if (targetId) {
        setLockouts((prev) => prev.filter((item) => String(item.id) !== String(targetId)));
        onCleared?.('PIN Lockout Cleared');
      } else {
        setLockouts([]);
        onCleared?.('All PIN Lockouts Cleared');
      }
    } catch {
      setClearError('Connection Error. Please Try Again.');
    } finally {
      setClearingId(null);
    }
  }, [clearingId, onCleared]);

  if (!canManageLockouts || !loaded || lockouts.length === 0) {
    return null;
  }

  return (
    <SatinPanel
      depth="raised"
      role="region"
      aria-label="Active PIN Lockouts"
      data-testid="pin-lockout-banner"
      className="rounded-2xl p-4 border border-[#EF4444]/40 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <ShieldAlert className="w-5 h-5 text-[#EF4444] flex-shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-white">
              Active PIN Lockouts ({lockouts.length})
            </h2>
            <p className="text-xs text-[#BDD0E2] mt-0.5">
              Clear A Lockout To Restore Immediate PIN Sign-In For Staff Or Terminals.
            </p>
          </div>
        </div>
        {lockouts.length > 1 ? (
          <SatinButton
            variant="danger"
            size="sm"
            onClick={() => handleClear(null)}
            disabled={clearingId !== null}
            className="min-h-[40px] px-3.5 inline-flex items-center justify-center gap-1.5 text-xs font-semibold flex-shrink-0"
          >
            {clearingId === 'ALL' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {clearingId === 'ALL' ? 'Clearing...' : 'Clear All Lockouts'}
          </SatinButton>
        ) : null}
      </div>

      {clearError ? (
        <div
          role="alert"
          className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 flex items-center gap-2 text-xs text-[#FCA5A5]"
        >
          <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" aria-hidden="true" />
          <span>{clearError}</span>
        </div>
      ) : null}

      <div className="space-y-2">
        {lockouts.map((item) => {
          const isBusy = clearingId === String(item.id) || clearingId === 'ALL';
          const count = Number(item.request_count) || 0;
          const maxCount = Number(item.max_requests) || 0;
          return (
            <SatinPanel
              key={item.id}
              depth="row"
              className="rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-semibold text-white truncate">
                  {scopeDisplayLabel(item)}
                </p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#BDD0E2]">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    {formatWaitRemaining(item.remaining_seconds)}
                  </span>
                  <span>
                    {maxCount > 0 ? `${count} / ${maxCount} Failed Attempts` : `${count} Failed Attempts`}
                  </span>
                </div>
              </div>
              <SatinButton
                variant="danger"
                size="sm"
                onClick={() => handleClear(item.id)}
                disabled={clearingId !== null}
                className="min-h-[40px] px-3.5 inline-flex items-center justify-center gap-1.5 text-xs font-semibold flex-shrink-0"
              >
                {isBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {isBusy ? 'Clearing...' : 'Clear Lockout'}
              </SatinButton>
            </SatinPanel>
          );
        })}
      </div>
    </SatinPanel>
  );
}
