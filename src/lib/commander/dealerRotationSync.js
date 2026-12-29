/**
 * One sync call for every dealer rotation write (server only).
 *
 * A rotation change has to reach three kinds of screen:
 *   - table tablets and TD screens  -> `commander-table-sync-<venue>` / `table_sync`
 *   - wall TVs                      -> `commander-tv-venue-<venue>`  / `dealer_rotation`
 *   - staff screens                 -> the page's own refresh plus Realtime rows
 *
 * Until 2026-12-22 the dealer endpoints only sent the first. The wall TVs
 * listened for `dealer_rotation` (displays/dealers, tables, waitlist, combined)
 * and nothing ever sent it, so a push reached the TVs on their next poll.
 * Every dealer write now calls broadcastDealerRotationSync and both go out
 * together. Fire-and-forget, zero PII, never throws, never blocks the response.
 */
import { broadcastTableSync } from './tableTabletAuth';

export const TV_DEALER_ROTATION_EVENT = 'dealer_rotation';
const TV_SYNC_TIMEOUT_MS = 2000;

/** Same channel name the wall TVs subscribe to (tvRealtime.tvVenueChannelName). */
export function tvVenueTopic(venueId) {
  const id = String(venueId ?? '').trim();
  return id ? `commander-tv-venue-${id}` : '';
}

/** Send the `dealer_rotation` signal to a room's wall TVs. */
export function broadcastTvDealerRotation({ venueId, reason = 'dealer_rotation', tableNumber = null, downMinutes = null } = {}) {
  try {
    const topic = tvVenueTopic(venueId);
    if (!topic) return Promise.resolve();
    const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!supabaseUrl || !serviceKey || typeof fetch !== 'function') return Promise.resolve();

    // Skip live network calls to RFC 2606 .invalid placeholder hosts in tests unless fetch is mocked.
    const isPlaceholderHost = /^https?:\/\/[^/]*\.invalid(?:\/|$)/i.test(supabaseUrl);
    if (isPlaceholderHost && !fetch.mock && typeof fetch.mockClear !== 'function') return Promise.resolve();

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          try { controller.abort(); } catch { /* ignore */ }
        }, TV_SYNC_TIMEOUT_MS)
      : null;
    if (timer && typeof timer.unref === 'function') timer.unref();

    const parsedTable = tableNumber != null && tableNumber !== '' ? Number(tableNumber) : null;
    const parsedDown = downMinutes != null && downMinutes !== '' ? Number(downMinutes) : null;
    const payload = {
      venue_id: String(venueId).trim(),
      event: TV_DEALER_ROTATION_EVENT,
      reason: String(reason || TV_DEALER_ROTATION_EVENT).slice(0, 48),
      ts: Date.now(),
    };
    if (Number.isInteger(parsedTable) && parsedTable > 0) payload.table_number = parsedTable;
    if (Number.isInteger(parsedDown) && parsedDown > 0) payload.down_minutes = parsedDown;

    return Promise.resolve(
      fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({ messages: [{ topic, event: TV_DEALER_ROTATION_EVENT, payload }] }),
        ...(controller ? { signal: controller.signal } : {}),
      })
    )
      .catch(() => {})
      .finally(() => {
        if (timer) clearTimeout(timer);
      });
  } catch {
    // Non-fatal by contract: never throw or block HTTP responses.
    return Promise.resolve();
  }
}

/**
 * Tell the table tablets AND the wall TVs that the rotation changed.
 * tableNumber null means the whole room (a string push): every tablet refreshes.
 * @param {{ venueId?: any, tableNumber?: any, reason?: string, eventType?: string, downMinutes?: any }} [opts]
 */
export function broadcastDealerRotationSync({ venueId, tableNumber = null, reason = 'dealer_rotation', eventType = 'dealer_rotation', downMinutes = null } = {}) {
  if (venueId === undefined || venueId === null || venueId === '') return Promise.resolve();
  let tablets = Promise.resolve();
  let tvs = Promise.resolve();
  try {
    tablets = Promise.resolve(broadcastTableSync({ venueId, tableNumber, reason, event_type: eventType })).catch(() => {});
  } catch { /* never blocks the write */ }
  try {
    tvs = broadcastTvDealerRotation({ venueId, reason, tableNumber, downMinutes });
  } catch { /* never blocks the write */ }
  return Promise.all([tablets, tvs]).then(() => undefined, () => undefined);
}

export default broadcastDealerRotationSync;
