/**
 * Lockstep Millisecond TV Clock Sync & Synchronized Playlist Phase Lock
 *
 * Uses an NTP-style request midpoint measurement from heartbeat / clock API
 * `server_now_ms` timestamps so every wall TV across a room stays aligned
 * within ~50ms regardless of Fire TV Stick clock drift.
 *
 * Also computes deterministic phase-locked playlist rotation slots anchored
 * to synced server epoch time so side-by-side wall TVs flip in lockstep (or
 * offset cleanly by `playlist_offset` slots so adjacent screens display
 * complementary boards simultaneously).
 */

const MAX_ACCEPTABLE_RTT_MS = 10_000;
const SMOOTHING_ALPHA = 0.35;

let _clockOffsetMs = 0;
let _sampleCount = 0;

/**
 * Update the running server-minus-local clock offset (ms) using an HTTP
 * round-trip midpoint measurement. Ignores implausible RTT samples (>10s).
 */
export function updateServerClockOffset(t0Ms, serverNowMs, t1Ms = Date.now()) {
  const t0 = Number(t0Ms);
  const srv = Number(serverNowMs);
  const t1 = Number(t1Ms);
  if (!Number.isFinite(t0) || !Number.isFinite(srv) || !Number.isFinite(t1)) {
    return _clockOffsetMs;
  }
  const rtt = Math.max(0, t1 - t0);
  if (rtt > MAX_ACCEPTABLE_RTT_MS) {
    return _clockOffsetMs;
  }
  const localMid = t0 + rtt / 2;
  const measuredOffset = srv - localMid;
  if (_sampleCount === 0 || Math.abs(measuredOffset - _clockOffsetMs) > 2000) {
    // Snap immediately on first reading or large clock step (e.g. stick reboot).
    _clockOffsetMs = Math.round(measuredOffset);
  } else {
    _clockOffsetMs = Math.round(_clockOffsetMs * (1 - SMOOTHING_ALPHA) + measuredOffset * SMOOTHING_ALPHA);
  }
  _sampleCount += 1;
  if (typeof window !== 'undefined') {
    try { window.__commanderClockOffsetMs = _clockOffsetMs; } catch { /* ignore */ }
  }
  return _clockOffsetMs;
}

/** Current server-minus-local clock offset in milliseconds. */
export function getServerClockOffsetMs() {
  return _clockOffsetMs;
}

/** Current server-synchronized epoch timestamp in milliseconds. */
export function getSyncedServerNowMs(localNowMs = Date.now()) {
  const base = Number(localNowMs);
  return (Number.isFinite(base) ? base : Date.now()) + _clockOffsetMs;
}

/** Reset offset state (used in unit tests). */
export function resetServerClockOffset() {
  _clockOffsetMs = 0;
  _sampleCount = 0;
}

/**
 * Compute the deterministic phase-locked playlist screen for a given synced
 * timestamp, interval, and optional per-TV slot offset (0..10).
 */
export function computePhaseLockedSlot(screens, intervalSec, syncedNowMs = getSyncedServerNowMs(), offsetSlots = 0) {
  const list = Array.isArray(screens)
    ? screens.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
    : String(screens || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length === 0) return { screen: null, slotIndex: 0, cycleNumber: 0 };
  const safeIntervalMs = Math.min(300, Math.max(5, Number(intervalSec) || 30)) * 1000;
  const safeNow = Number.isFinite(Number(syncedNowMs)) ? Number(syncedNowMs) : Date.now();
  const safeOffset = Math.max(0, Math.min(10, Math.floor(Number(offsetSlots) || 0)));
  const cycleNumber = Math.floor(safeNow / safeIntervalMs);
  const slotIndex = ((cycleNumber + safeOffset) % list.length + list.length) % list.length;
  return {
    screen: list[slotIndex],
    slotIndex,
    cycleNumber,
  };
}

/**
 * Milliseconds until the next synchronized playlist boundary (always >= 250ms
 * so boundary jitter never causes double flips).
 */
export function msUntilNextPhaseBoundary(intervalSec, syncedNowMs = getSyncedServerNowMs()) {
  const safeIntervalMs = Math.min(300, Math.max(5, Number(intervalSec) || 30)) * 1000;
  const safeNow = Number.isFinite(Number(syncedNowMs)) ? Number(syncedNowMs) : Date.now();
  const remainder = ((safeNow % safeIntervalMs) + safeIntervalMs) % safeIntervalMs;
  const until = safeIntervalMs - remainder;
  return until < 250 ? safeIntervalMs + until : until;
}
