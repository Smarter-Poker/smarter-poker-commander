/**
 * How long a room-wide TV takeover has left (Display Management hub),
 * 2026-12-11. The hub learned that a takeover ended only from its 30 second
 * poll, so a 15 second takeover kept its "Takeover Active" and "Live" labels
 * for up to 30 seconds after the TVs had gone back to their boards. Pure.
 */
export function takeoverMsLeft(takeover, nowMs = Date.now()) {
  if (!takeover || !takeover.id || !takeover.expires_at) return 0;
  const expiresMs = new Date(takeover.expires_at).getTime();
  if (!Number.isFinite(expiresMs)) return 0;
  return Math.max(0, expiresMs - nowMs);
}

export function isTakeoverLive(takeover, nowMs = Date.now()) {
  return takeoverMsLeft(takeover, nowMs) > 0;
}

const takeoverExpiry = { takeoverMsLeft, isTakeoverLive };
export default takeoverExpiry;
