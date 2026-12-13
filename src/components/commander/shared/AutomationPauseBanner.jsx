/**
 * Automation Status Pill & Pause Toggle (Phase 4 Item #23 UI Integration)
 *
 * Calls /api/commander/promotions/automation-pause for managers/owners.
 * Gracefully hides with zero errors when the endpoint returns 404/405/501
 * prior to backend deployment, and becomes live immediately once deployed.
 */
import { useState, useEffect, useCallback } from 'react';
import { PauseCircle, PlayCircle, Loader2 } from 'lucide-react';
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
  const canToggle = canDo(staff, 'promotion.settings') || canDo(staff, 'comp.expiry');
  const [supported, setSupported] = useState(false);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async (signal) => {
    if (!venueId || !canToggle) return;
    const validSignal = signal instanceof AbortSignal ? signal : undefined;
    try {
      const res = await commanderFetch(
        `/api/commander/promotions/automation-pause?venue_id=${encodeURIComponent(venueId)}`,
        validSignal ? { signal: validSignal } : {}
      );
      if (validSignal?.aborted) return;
      if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 403) {
        setSupported(false);
        return;
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setSupported(false);
        return;
      }
      const d = apiData(json);
      const isPaused = Boolean(d.paused ?? d.is_paused ?? d.automation_paused ?? json.paused);
      setPaused(isPaused);
      setSupported(true);
    } catch {
      if (!validSignal?.aborted) setSupported(false);
    }
  }, [venueId, canToggle]);

  useEffect(() => {
    if (!venueId || !canToggle) return undefined;
    const ctrl = new AbortController();
    loadStatus(ctrl.signal);
    return () => ctrl.abort();
  }, [venueId, canToggle, loadStatus]);

  const handleToggle = async () => {
    if (!venueId || !canToggle || busy) return;
    const nextPaused = !paused;
    setBusy(true);
    try {
      const res = await commanderFetch('/api/commander/promotions/automation-pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: venueId,
          paused: nextPaused,
          action: nextPaused ? 'pause' : 'resume',
        }),
      });
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        setSupported(false);
        return;
      }
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        onNotify?.({ type: 'error', text: extractMsg(json, 'Could Not Update Automation Status') });
        return;
      }
      const d = apiData(json);
      const resolvedPaused = Boolean(d.paused ?? d.is_paused ?? d.automation_paused ?? nextPaused);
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

  if (!venueId || !canToggle || !supported) return null;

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
