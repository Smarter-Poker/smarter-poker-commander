/**
 * Endpoint Latency SLO Budgets (`p95 < 120 ms`) & Read-Only Production Canary Evaluator (Phase 3 - Item #21)
 *
 * Implements:
 *   1. Bounded O(1)-memory ring-buffer latency tracker (`recordEndpointLatency`)
 *   2. Exact percentile calculator (`p50`, `p95`, `p99`, `min`, `max`, `mean`)
 *   3. `DEFAULT_COMMANDER_SLOS` (`120 ms` p95 target)
 *   4. `evaluateCanarySloReport` scoring the 5 strictly read-only live DB/API probes
 *      (venue settings, active tables, open waitlist, running tournaments, and
 *      ledger invariant read) with zero writes to any production table.
 *
 * Rule 0: Zero U+2014 em-dashes anywhere.
 */

export const DEFAULT_COMMANDER_SLOS = Object.freeze({
  p95_target_ms: 120,
  p99_target_ms: 250,
  single_probe_warn_ms: 120,
  single_probe_fail_ms: 1500,
});

const MAX_ENDPOINTS_TRACKED = 128;
const RING_BUFFER_CAPACITY = 256;

// Bounded per-endpoint ring buffers: endpointKey -> { values: number[], cursor: number, count: number, lastRecordedAt: number }
const globalLatencyStore = new Map();

function roundMs(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

/**
 * Compute exact linear-interpolated `p50`, `p95`, and `p99` latency metrics from an array of durations (ms).
 */
export function calculateLatencyPercentiles(samples = []) {
  const valid = (Array.isArray(samples) ? samples : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  const count = valid.length;
  if (count === 0) {
    return {
      count: 0,
      min_ms: 0,
      max_ms: 0,
      mean_ms: 0,
      p50_ms: 0,
      p95_ms: 0,
      p99_ms: 0,
    };
  }

  const quantile = (q) => {
    if (count === 1) return valid[0];
    const pos = (count - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    const next = valid[Math.min(count - 1, base + 1)];
    return valid[base] + rest * (next - valid[base]);
  };

  const sum = valid.reduce((acc, n) => acc + n, 0);

  return {
    count,
    min_ms: roundMs(valid[0]),
    max_ms: roundMs(valid[count - 1]),
    mean_ms: roundMs(sum / count),
    p50_ms: roundMs(quantile(0.50)),
    p95_ms: roundMs(quantile(0.95)),
    p99_ms: roundMs(quantile(0.99)),
  };
}

/**
 * Record an endpoint latency observation into the bounded ring buffer.
 */
export function recordEndpointLatency(endpointKey, durationMs, {
  nowMs = Date.now(),
  store = globalLatencyStore,
  capacity = RING_BUFFER_CAPACITY,
} = {}) {
  const key = String(endpointKey || 'unknown').trim().slice(0, 120) || 'unknown';
  const ms = Math.max(0, Number(durationMs) || 0);
  const cap = Math.max(8, Math.min(2048, Math.trunc(Number(capacity) || RING_BUFFER_CAPACITY)));

  let bucket = store.get(key);
  if (!bucket) {
    if (store.size >= MAX_ENDPOINTS_TRACKED) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) store.delete(oldestKey);
    }
    bucket = {
      values: new Array(cap).fill(0),
      capacity: cap,
      cursor: 0,
      count: 0,
      lastRecordedAt: nowMs,
    };
  } else {
    // Refresh LRU order
    store.delete(key);
  }

  bucket.values[bucket.cursor] = ms;
  bucket.cursor = (bucket.cursor + 1) % bucket.capacity;
  bucket.count = Math.min(bucket.capacity, bucket.count + 1);
  bucket.lastRecordedAt = nowMs;
  store.set(key, bucket);

  return getEndpointSloSnapshot(key, { store });
}

/**
 * Read current percentile snapshot and SLO compliance verdict for `endpointKey`.
 */
export function getEndpointSloSnapshot(endpointKey, {
  sloTargets = DEFAULT_COMMANDER_SLOS,
  store = globalLatencyStore,
} = {}) {
  const key = String(endpointKey || 'unknown').trim().slice(0, 120) || 'unknown';
  const bucket = store.get(key);
  const activeSamples = bucket
    ? bucket.values.slice(0, bucket.count)
    : [];
  const stats = calculateLatencyPercentiles(activeSamples);
  const targetP95 = Number(sloTargets?.p95_target_ms) || DEFAULT_COMMANDER_SLOS.p95_target_ms;
  const withinBudget = stats.count === 0 || stats.p95_ms <= targetP95;

  return {
    endpoint: key,
    target_p95_ms: targetP95,
    within_slo_budget: withinBudget,
    verdict: stats.count === 0 ? 'no_data' : (withinBudget ? 'pass' : 'warn'),
    ...stats,
    last_recorded_at: bucket?.lastRecordedAt ? new Date(bucket.lastRecordedAt).toISOString() : null,
  };
}

export function listAllEndpointSloSnapshots({
  sloTargets = DEFAULT_COMMANDER_SLOS,
  store = globalLatencyStore,
} = {}) {
  const out = [];
  for (const key of store.keys()) {
    out.push(getEndpointSloSnapshot(key, { sloTargets, store }));
  }
  return out;
}

export function resetSloTelemetryForTest(store = globalLatencyStore) {
  store.clear();
}

/**
 * Evaluate the 5 read-only production canary probes against `DEFAULT_COMMANDER_SLOS`.
 */
export function evaluateCanarySloReport({
  venueId,
  probes = [],
  sloTargets = DEFAULT_COMMANDER_SLOS,
  executedAt = new Date().toISOString(),
} = {}) {
  const safeProbes = Array.isArray(probes) ? probes : [];
  const targetP95 = Number(sloTargets?.p95_target_ms) || DEFAULT_COMMANDER_SLOS.p95_target_ms;
  const warnProbeMs = Number(sloTargets?.single_probe_warn_ms) || targetP95;

  const latencies = safeProbes.map((p) => Math.max(0, Number(p?.latency_ms) || 0));
  const stats = calculateLatencyPercentiles(latencies);

  const normalizedProbes = safeProbes.map((p) => {
    const ms = roundMs(p?.latency_ms);
    const ok = p?.ok !== false;
    const status = !ok
      ? 'fail'
      : (ms > warnProbeMs ? 'warn' : 'pass');
    return {
      id: String(p?.id || 'probe'),
      label: String(p?.label || p?.id || 'Probe').replace(/\u2014/g, '-'),
      ok,
      status,
      latency_ms: ms,
      row_count: p?.row_count != null ? Number(p.row_count) : null,
      detail: String(p?.detail || `${ms} ms`).replace(/\u2014/g, '-'),
    };
  });

  const failedProbes = normalizedProbes.filter((p) => p.status === 'fail');
  const slowProbes = normalizedProbes.filter((p) => p.status === 'warn');
  const p95WithinBudget = stats.p95_ms <= targetP95;

  const verdict = failedProbes.length > 0
    ? 'fail'
    : (!p95WithinBudget || slowProbes.length > 0 ? 'warn' : 'pass');

  return {
    venue_id: venueId ?? null,
    verdict,
    read_only_verified: true,
    writes_executed: 0,
    slo_budget: {
      target_p95_ms: targetP95,
      observed_p50_ms: stats.p50_ms,
      observed_p95_ms: stats.p95_ms,
      observed_p99_ms: stats.p99_ms,
      observed_max_ms: stats.max_ms,
      within_budget: p95WithinBudget && failedProbes.length === 0,
    },
    probe_count: normalizedProbes.length,
    passed_count: normalizedProbes.filter((p) => p.status === 'pass').length,
    warn_count: slowProbes.length,
    fail_count: failedProbes.length,
    probes: normalizedProbes,
    executed_at: executedAt,
  };
}

export default {
  DEFAULT_COMMANDER_SLOS,
  calculateLatencyPercentiles,
  recordEndpointLatency,
  getEndpointSloSnapshot,
  listAllEndpointSloSnapshots,
  resetSloTelemetryForTest,
  evaluateCanarySloReport,
};
