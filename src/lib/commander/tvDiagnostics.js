/**
 * Hardware & Wi-Fi Self-Diagnostics Telemetry Classifier for Wall TVs
 *
 * Pure health classification and bounded percentile utilities used by
 * TvViewportFitController to passively summarize FPS, JS heap pressure,
 * Realtime WebSocket drops, and API p95 latency onto window.__commanderTvTelemetry.
 */

export const TV_HEALTH_STATUSES = Object.freeze(['healthy', 'degraded']);
export const TV_DEGRADED_REASONS = Object.freeze([
  'low_fps',
  'high_latency',
  'ws_drops',
  'low_ram',
]);

export const TV_DIAGNOSTICS_THRESHOLDS = Object.freeze({
  MIN_HEALTHY_FPS: 24,
  MAX_HEALTHY_HEAP_MB: 450,
  MAX_HEALTHY_WS_RECONNECTS: 5,
  MAX_HEALTHY_API_P95_MS: 2500,
});

/**
 * Compute an upper percentile (default p95) over a bounded array of finite
 * non-negative numbers. Returns null when no valid samples exist.
 */
export function computeLatencyPercentile(samples, percentile = 95) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const clean = samples
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const p = Math.min(100, Math.max(0, Number(percentile) || 95));
  const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil((p / 100) * clean.length) - 1));
  return Math.round(clean[idx]);
}

/**
 * Classify live TV hardware and network health from passive telemetry samples.
 *
 * @param {object} [metrics]
 * @param {number|null} [metrics.fps=null]
 * @param {number|null} [metrics.heapMb=null]
 * @param {number|null} [metrics.wsReconnects=0]
 * @param {number|null} [metrics.apiLatencyP95Ms=null]
 * @returns {{ status: 'healthy'|'degraded', reason: 'low_fps'|'high_latency'|'ws_drops'|'low_ram'|null }}
 */
export function classifyTvHealth({
  fps = null,
  heapMb = null,
  wsReconnects = 0,
  apiLatencyP95Ms = null,
} = {}) {
  const numFps = fps !== null && fps !== undefined && fps !== '' ? Number(fps) : NaN;
  const numHeap = heapMb !== null && heapMb !== undefined && heapMb !== '' ? Number(heapMb) : NaN;
  const numWs = wsReconnects !== null && wsReconnects !== undefined && wsReconnects !== '' ? Number(wsReconnects) : NaN;
  const numP95 = apiLatencyP95Ms !== null && apiLatencyP95Ms !== undefined && apiLatencyP95Ms !== '' ? Number(apiLatencyP95Ms) : NaN;

  if (Number.isFinite(numFps) && numFps > 0 && numFps < TV_DIAGNOSTICS_THRESHOLDS.MIN_HEALTHY_FPS) {
    return { status: 'degraded', reason: 'low_fps' };
  }
  if (Number.isFinite(numHeap) && numHeap > TV_DIAGNOSTICS_THRESHOLDS.MAX_HEALTHY_HEAP_MB) {
    return { status: 'degraded', reason: 'low_ram' };
  }
  if (Number.isFinite(numWs) && numWs >= TV_DIAGNOSTICS_THRESHOLDS.MAX_HEALTHY_WS_RECONNECTS) {
    return { status: 'degraded', reason: 'ws_drops' };
  }
  if (Number.isFinite(numP95) && numP95 > TV_DIAGNOSTICS_THRESHOLDS.MAX_HEALTHY_API_P95_MS) {
    return { status: 'degraded', reason: 'high_latency' };
  }
  return { status: 'healthy', reason: null };
}

/**
 * Read passive `/api/commander/` resource timing entries from the browser's
 * Performance API (bounded to the latest `maxSamples`, zero fetch patching).
 */
export function collectRecentApiLatencies(perf = typeof performance !== 'undefined' ? performance : null, maxSamples = 20) {
  if (!perf || typeof perf.getEntriesByType !== 'function') return [];
  try {
    const entries = perf.getEntriesByType('resource') || [];
    const matching = [];
    for (let i = entries.length - 1; i >= 0 && matching.length < maxSamples; i -= 1) {
      const entry = entries[i];
      if (!entry || typeof entry.name !== 'string') continue;
      if (!entry.name.includes('/api/commander/')) continue;
      if (Number.isFinite(entry.duration) && entry.duration >= 0) {
        matching.push(entry.duration);
      }
    }
    return matching;
  } catch {
    return [];
  }
}

export default {
  TV_HEALTH_STATUSES,
  TV_DEGRADED_REASONS,
  TV_DIAGNOSTICS_THRESHOLDS,
  computeLatencyPercentile,
  classifyTvHealth,
  collectRecentApiLatencies,
};
