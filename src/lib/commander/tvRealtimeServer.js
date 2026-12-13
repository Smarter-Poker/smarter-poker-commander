/**
 * Server-Side Guaranteed TV Realtime Broadcast Helper
 *
 * Mirrors src/lib/commander/tableTabletAuth.js (`broadcastTableSync`): sends a
 * non-fatal, fire-and-forget zero-PII push to Supabase Realtime's HTTP broadcast
 * endpoint right after a TV config, takeover, emergency, slide, or pairing
 * mutation commits in PostgreSQL.
 *
 * Guarantees <1s Fire TV / Wall TV wake-up even if the staff client's browser
 * WebSocket is throttled, backgrounded (mobile Safari), or behind a proxy.
 */
const TV_BROADCAST_TIMEOUT_MS = 2000;

function postRealtimeBroadcast({ topic, event, payload }) {
  try {
    if (!topic || !event) return false;
    const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!supabaseUrl || !serviceKey || typeof fetch !== 'function') return false;

    // Skip live network calls to RFC 2606 .invalid placeholder hosts in tests unless fetch is mocked.
    const isPlaceholderHost = /^https?:\/\/[^/]*\.invalid(?:\/|$)/i.test(supabaseUrl);
    if (isPlaceholderHost && !fetch.mock && typeof fetch.mockClear !== 'function') return false;

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          try { controller.abort(); } catch { /* ignore */ }
        }, TV_BROADCAST_TIMEOUT_MS)
      : null;
    if (timer && typeof timer.unref === 'function') timer.unref();

    const body = JSON.stringify({
      messages: [
        {
          topic: String(topic),
          event: String(event),
          payload: payload && typeof payload === 'object' ? payload : {},
        },
      ],
    });

    Promise.resolve(
      fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body,
        ...(controller ? { signal: controller.signal } : {}),
      })
    )
      .catch(() => {})
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
    return true;
  } catch {
    return false;
  }
}

/**
 * Push a venue-wide TV Realtime signal (`commander-tv-venue-<venueId>`).
 * Zero PII / zero credentials: signals only tell TVs which board/config to refresh.
 */
export function broadcastTvSignalServer({ venueId, event, payload = {} } = {}) {
  const key = String(venueId ?? '').trim();
  const evt = String(event ?? '').trim();
  if (!key || !evt) return false;
  return postRealtimeBroadcast({
    topic: `commander-tv-venue-${key}`,
    event: evt,
    payload: {
      ...(payload && typeof payload === 'object' ? payload : {}),
      venue_id: key,
      event: evt,
      ts: Date.now(),
    },
  });
}

/**
 * Push an instant pair-claim wake-up signal (`commander-tv-pair-<CODE>`).
 * Carries ZERO credentials or secrets — only wakes `/tv` to call GET /api/commander/displays/pair immediately.
 */
export function broadcastTvPairClaimServer({ pairCode } = {}) {
  const code = String(pairCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (code.length !== 6) return false;
  return postRealtimeBroadcast({
    topic: `commander-tv-pair-${code}`,
    event: 'paired',
    payload: {
      pair_code: code,
      ts: Date.now(),
    },
  });
}

const tvRealtimeServer = {
  broadcastTvSignalServer,
  broadcastTvPairClaimServer,
};

export default tvRealtimeServer;
