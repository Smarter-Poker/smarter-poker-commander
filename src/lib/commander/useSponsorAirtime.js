/**
 * The sponsor screen time meter of one room TV page (Phase 5, 2026-12-13).
 *
 * Runs only when `enabled` (the page is a real room screen, not a preview or a
 * rehearsal) and the browser holds this room's paired TV credential. Anything
 * else (a staff laptop, a public screen, an editor preview) never starts it,
 * and the server refuses those callers anyway. Time stops while the page is
 * hidden. What was measured goes out every ten minutes and when the page closes.
 */
import { useEffect } from 'react';
import { DEVICE_CREDENTIAL_HEADER, tvCredentialHeaders } from './deviceCredentialClient';
import {
  SPONSOR_SHOWN_EVENT,
  SPONSOR_AIRTIME_FLUSH_MS,
  SPONSOR_AIRTIME_SURFACES,
  createAirtimeMeter,
  currentSponsorShown,
} from './sponsorAirtime';

export function useSponsorAirtime({ venueId, deviceId = null, enabled = true }) {
  useEffect(() => {
    if (!enabled || !venueId || typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    // This TV's own credential, else the room's active paired TV (as the slide impression beacon reads it).
    const headersNow = () => {
      const own = deviceId ? tvCredentialHeaders(deviceId, venueId) : {};
      return own[DEVICE_CREDENTIAL_HEADER] ? own : tvCredentialHeaders(null, venueId);
    };
    if (!headersNow()[DEVICE_CREDENTIAL_HEADER]) return undefined;

    const meter = createAirtimeMeter();
    meter.setVisible(document.visibilityState !== 'hidden', Date.now());
    for (const surface of SPONSOR_AIRTIME_SURFACES) meter.show(surface, currentSponsorShown(surface), Date.now());
    const onShown = (event) => {
      const detail = event?.detail || {};
      meter.show(detail.surface, detail.id, Date.now());
    };
    const flush = (keepalive = false) => {
      const measured = meter.drain(Date.now());
      for (const [surface, sponsors] of Object.entries(measured)) {
        // Fresh headers each time: the TV credential renews itself on heartbeats.
        const headers = { 'Content-Type': 'application/json', ...headersNow() };
        if (!headers[DEVICE_CREDENTIAL_HEADER]) return;
        fetch('/api/commander/displays/sponsor-airtime', {
          method: 'POST',
          headers,
          keepalive,
          body: JSON.stringify({ venue_id: venueId, surface, sponsors }),
        }).catch(err => console.warn('[sponsor airtime] not recorded:', err?.message || err));
      }
    };
    const onVisibility = () => {
      const visible = document.visibilityState !== 'hidden';
      meter.setVisible(visible, Date.now());
      if (!visible) flush(true);
    };
    const onPageHide = () => flush(true);

    window.addEventListener(SPONSOR_SHOWN_EVENT, onShown);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    const timer = setInterval(() => flush(false), SPONSOR_AIRTIME_FLUSH_MS);
    return () => {
      clearInterval(timer);
      window.removeEventListener(SPONSOR_SHOWN_EVENT, onShown);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      flush(true);
    };
  }, [venueId, deviceId, enabled]);
}
