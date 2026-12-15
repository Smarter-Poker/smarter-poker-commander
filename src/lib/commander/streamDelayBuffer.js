/**
 * Deterministic time-shifted snapshot ring buffer for delayed hole-card
 * livestreams (5m / 15m / 30m / up to 60m broadcast security delay).
 *
 * Pure: no timers, no network, no storage.
 */

export const MAX_STREAM_DELAY_SECONDS = 3600;
export const MAX_STREAM_DELAY_ENTRIES = 400;

export function clampStreamDelaySeconds(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_STREAM_DELAY_SECONDS, Math.max(1, Math.round(n)));
}

/**
 * Create a deterministic time-shifted snapshot buffer.
 * - When `delaySeconds <= 0`, `push(snapshot, nowMs)` returns `snapshot`
 *   immediately and `read(nowMs)` returns the latest `snapshot`.
 * - When `delaySeconds > 0` (clamped `1..3600`), stores `{ atMs: nowMs, snapshot }`
 *   (bounded to 400 entries) and `read(nowMs)` returns the latest entry with
 *   `entry.atMs <= nowMs - delaySeconds * 1000` (plus `bufferingSecondsLeft`
 *   when `nowMs - firstEntry.atMs < delaySeconds * 1000`).
 */
export function createStreamDelayBuffer(delaySeconds = 0) {
  const delaySec = clampStreamDelaySeconds(delaySeconds);
  const delayMs = delaySec * 1000;

  if (delaySec <= 0) {
    let latestSnapshot = null;
    let latestAtMs = null;
    return {
      delaySeconds: 0,
      push(snapshot, nowMs = Date.now()) {
        latestSnapshot = snapshot;
        latestAtMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
        return snapshot;
      },
      read() {
        return latestSnapshot;
      },
      readState() {
        return {
          atMs: latestAtMs,
          snapshot: latestSnapshot,
          buffering: false,
          bufferingSecondsLeft: 0,
          delaySeconds: 0,
        };
      },
      size() {
        return latestSnapshot === null ? 0 : 1;
      },
      clear() {
        latestSnapshot = null;
        latestAtMs = null;
      },
    };
  }

  const entries = [];

  function computeBufferingSecondsLeft(ts) {
    if (entries.length === 0) return delaySec;
    const elapsed = ts - entries[0].atMs;
    if (elapsed >= delayMs) return 0;
    return Math.max(1, Math.ceil((delayMs - Math.max(0, elapsed)) / 1000));
  }

  function read(nowMs = Date.now()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const cutoffMs = ts - delayMs;
    let found = null;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].atMs <= cutoffMs) {
        found = entries[i];
        break;
      }
    }
    const bufferingSecondsLeft = found ? 0 : computeBufferingSecondsLeft(ts);
    if (found) {
      return {
        atMs: found.atMs,
        snapshot: found.snapshot,
        buffering: false,
        bufferingSecondsLeft: 0,
      };
    }
    return {
      atMs: null,
      snapshot: null,
      buffering: true,
      bufferingSecondsLeft,
    };
  }

  function push(snapshot, nowMs = Date.now()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    entries.push({ atMs: ts, snapshot });
    if (entries.length > MAX_STREAM_DELAY_ENTRIES) {
      entries.splice(0, entries.length - MAX_STREAM_DELAY_ENTRIES);
    }
    return read(ts);
  }

  function readState(nowMs = Date.now()) {
    return { ...read(nowMs), delaySeconds: delaySec };
  }

  return {
    delaySeconds: delaySec,
    push,
    read,
    readState,
    size: () => entries.length,
    clear: () => { entries.length = 0; },
  };
}
