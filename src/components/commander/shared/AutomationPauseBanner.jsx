/**
 * Automation Status Pill & Pause Toggle (Phase 4 Item #23 / Phase 5 Hardened)
 *
 * Calls GET/PUT /api/commander/promotions/automation-pause.
 *  - Managers/Owners/Admins can toggle the room-level automation kill switch via PUT.
 *  - Non-manager floor staff see a read-only red alert badge when automation is paused.
 *  - When GET returns 503 (AUTOMATION_PAUSE_UNAVAILABLE), renders a visible red
 *    fail-safe paused alert with a Retry button matching server fail-closed behavior.
 *  - Never silently deletes itself on 405 or failed PUT writes.
 */
import { useState, useEffect, useCallback } from 'react';
import { PauseCircle, PlayCircle, Loader2, AlertTriangle, RefreshCw } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { canDo } from '../../../lib/commander/promotionRoles';
import { SatinButton } from './Satin';

function extractMsg(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export default function AutomationPauseBanner({ venueId, staff, onNotify }) {
  const canToggle = canDo(staff, 'promotion.automation_pause');
  const [supported, setSupported] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async (signal) => {
    if (!venueId) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const res = await commanderFetch(
        `/api/commander/promotions/automation-pause?venue_id=${encodeURIComponent(venueId)}`,
        validSignal ? { signal: validSignal } : {}
      );
      if (validSignal?.aborted) return;
      if (res.status === 404 || res.status === 501 || res.status === 403) {
        setSupported(false);
        setUnavailable(false);
        return;
      }
      const json = await readJson(res);
      if (validSignal?.aborted) return;
      if (res.status === 503 || json?.code === 'AUTOMATION_PAUSE_UNAVAILABLE') {
        setUnavailable(true);
        setPaused(true);
        setSupported(true);
        return;
      }
      if (!res.ok || json?.success === false) {
        if (res.status >= 500) {
          setUnavailable(true);
          setPaused(true);
          setSupported(true);
          return;
        }
        setSupported(false);
        return;
      }
      const d = apiData(json);
      const isPaused = Boolean(d.paused ?? d.is_paused ?? d.automation_paused ?? json.paused);
      setUnavailable(false);
      setPaused(isPaused);
      setSupported(true);
    } catch {
      if (!validSignal?.aborted) setSupported(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!venueId) return undefined;
    const ctrl = new AbortController();
    loadStatus(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, loadStatus]);

  const handleToggle = async () => {
    if (!venueId || !canToggle || busy) return;
    const nextPaused = !paused;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/promotions/automation-pause', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          paused: nextPaused,
          reason: nextPaused ? 'Paused From Staff Console' : '',
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        onNotify?.({
          type: 'error',
          text: extractMsg(json, 'Could Not Update Automation Status'),
        });
        return;
      }
      const d = apiData(json);
      const resolvedPaused = Boolean(d.paused ?? d.is_paused ?? d.automation_paused ?? nextPaused);
      setUnavailable(false);
      setPaused(resolvedPaused);
      onNotify?.({
        type: 'success',
        text: resolvedPaused ? 'Promo & Comp Automation Paused' : 'Promo & Comp Automation Resumed',
      });
    } catch {
      onNotify?.({ type: 'error', text: 'Could Not Update Automation Status' });
    } finally {
      setBusy(false);
    }
  };

  if (!venueId || !supported) return null;

  if (unavailable) {
    return (
      <div
        role="alert"
        data-testid="automation-pause-unavailable"
        className="inline-flex items-center gap-2 min-h-[44px] px-3 py-1.5 rounded-lg bg-[#2A0A0A] border border-[#DC2626] text-xs font-semibold text-[#FCA5A5]"
      >
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Automation Paused (Status Unverified)</span>
        <SatinButton
          variant="secondary"
          size="sm"
          onClick={() => loadStatus()}
          data-testid="automation-pause-retry"
          className="min-h-[44px] sm:min-h-[36px] px-2.5 text-xs font-semibold inline-flex items-center gap-1"
        >
          <RefreshCw className="w-3 h-3" aria-hidden="true" />
          Retry
        </SatinButton>
      </div>
    );
  }

  if (!canToggle) {
    if (!paused) return null;
    return (
      <span
        role="status"
        data-testid="automation-paused-readonly"
        className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-lg bg-[#2A0A0A] border border-[#DC2626] text-xs font-semibold text-[#FCA5A5]"
      >
        <PauseCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        Automation Paused
      </span>
    );
  }

  return (
    <SatinButton
      variant={paused ? 'danger' : 'secondary'}
      size="sm"
      disabled={busy}
      onClick={handleToggle}
      data-testid="automation-status-pill"
      aria-pressed={paused}
      className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
    >
      {busy ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
      ) : paused ? (
        <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />
      ) : (
        <PauseCircle className="w-3.5 h-3.5" aria-hidden="true" />
      )}
      {paused ? 'Automation Paused' : 'Automation Status: Active'}
    </SatinButton>
  );
}
