// @ts-check
/**
 * Bounded Ring-Buffer API Latency SLO & Error-Budget Tracker (Phase 7 - P7-15)
 *
 * Tracks per-route request latencies and HTTP status codes in a fixed-size
 * ring buffer so memory remains strictly O(routes * maxSamplesPerRoute).
 * Computes exact p50 / p95 / p99 latencies and detects 5xx error-budget
 * and latency SLO breaches for critical-path Commander routes.
 */

import crypto from 'node:crypto';

export const DEFAULT_MAX_SAMPLES_PER_ROUTE = 500;
export const DEFAULT_ERROR_BUDGET_PCT = 1.0; // 99.0% availability SLO (1% 5xx error budget)
export const DEFAULT_P95_TARGET_MS = 750;

/**
 * @typedef {Object} ApiSloSample
 * @property {number} latencyMs
 * @property {number} statusCode
 * @property {number} recordedAt
 */

/**
 * @typedef {Object} RouteSloSummary
 * @property {string} route
 * @property {number} sampleCount
 * @property {number | null} p50Ms
 * @property {number | null} p95Ms
 * @property {number | null} p99Ms
 * @property {number} error5xxCount
 * @property {number} error5xxRatePct
 * @property {number} errorBudgetPct
 * @property {number} p95TargetMs
 * @property {boolean} errorBudgetBreached
 * @property {boolean} latencySloBreached
 * @property {boolean} sloBreached
 */

/**
 * Compute nearest-rank percentile on a sorted ascending numeric array.
 *
 * @param {number[]} sorted
 * @param {number} percentile - 0..100
 * @returns {number | null}
 */
export function computePercentile(sorted, percentile) {
  if (!Array.isArray(sorted) || sorted.length === 0) return null;
  const p = Math.max(0, Math.min(100, Number(percentile) || 0));
  if (p === 0) return sorted[0];
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  const clamped = Math.max(0, Math.min(sorted.length - 1, idx));
  return sorted[clamped];
}

/**
 * Create an isolated bounded ring-buffer SLO tracker instance.
 *
 * @param {{ maxSamplesPerRoute?: number, defaultErrorBudgetPct?: number, defaultP95TargetMs?: number }} [options]
 */
export function createApiSloTracker(options = {}) {
  const maxSamples = Math.max(1, Math.min(10000, Math.floor(Number(options.maxSamplesPerRoute) || DEFAULT_MAX_SAMPLES_PER_ROUTE)));
  const defaultErrorBudgetPct = Number.isFinite(Number(options.defaultErrorBudgetPct))
    ? Math.max(0, Math.min(100, Number(options.defaultErrorBudgetPct)))
    : DEFAULT_ERROR_BUDGET_PCT;
  const defaultP95TargetMs = Number.isFinite(Number(options.defaultP95TargetMs))
    ? Math.max(1, Number(options.defaultP95TargetMs))
    : DEFAULT_P95_TARGET_MS;

  /** @type {Map<string, { buffer: ApiSloSample[], head: number, count: number }>} */
  const routes = new Map();

  /**
   * @param {string} route
   * @param {{ latencyMs: number, statusCode: number, recordedAt?: number }} sample
   */
  function record(route, sample) {
    const key = String(route || '').trim();
    if (!key) return;
    const latency = Number(sample?.latencyMs);
    const status = Math.floor(Number(sample?.statusCode) || 200);
    if (!Number.isFinite(latency) || latency < 0) return;

    let entry = routes.get(key);
    if (!entry) {
      entry = { buffer: new Array(maxSamples), head: 0, count: 0 };
      routes.set(key, entry);
    }

    entry.buffer[entry.head] = {
      latencyMs: Math.round(latency * 100) / 100,
      statusCode: status,
      recordedAt: Number.isFinite(Number(sample?.recordedAt)) ? Number(sample.recordedAt) : Date.now(),
    };
    entry.head = (entry.head + 1) % maxSamples;
    if (entry.count < maxSamples) {
      entry.count += 1;
    }
  }

  /**
   * @param {string} route
   * @param {{ errorBudgetPct?: number, p95TargetMs?: number }} [overrides]
   * @returns {RouteSloSummary}
   */
  function summarizeRoute(route, overrides = {}) {
    const key = String(route || '').trim();
    const errorBudgetPct = Number.isFinite(Number(overrides.errorBudgetPct))
      ? Math.max(0, Math.min(100, Number(overrides.errorBudgetPct)))
      : defaultErrorBudgetPct;
    const p95TargetMs = Number.isFinite(Number(overrides.p95TargetMs))
      ? Math.max(1, Number(overrides.p95TargetMs))
      : defaultP95TargetMs;

    const entry = routes.get(key);
    if (!entry || entry.count === 0) {
      return {
        route: key,
        sampleCount: 0,
        p50Ms: null,
        p95Ms: null,
        p99Ms: null,
        error5xxCount: 0,
        error5xxRatePct: 0,
        errorBudgetPct,
        p95TargetMs,
        errorBudgetBreached: false,
        latencySloBreached: false,
        sloBreached: false,
      };
    }

    /** @type {number[]} */
    const latencies = [];
    let error5xxCount = 0;
    for (let i = 0; i < entry.count; i += 1) {
      const s = entry.buffer[i];
      if (!s) continue;
      latencies.push(s.latencyMs);
      if (s.statusCode >= 500 && s.statusCode <= 599) {
        error5xxCount += 1;
      }
    }

    latencies.sort((a, b) => a - b);
    const p50Ms = computePercentile(latencies, 50);
    const p95Ms = computePercentile(latencies, 95);
    const p99Ms = computePercentile(latencies, 99);
    const error5xxRatePct = Math.round(((error5xxCount / entry.count) * 100) * 1000) / 1000;
    const errorBudgetBreached = error5xxRatePct > errorBudgetPct;
    const latencySloBreached = p95Ms !== null && p95Ms > p95TargetMs;

    return {
      route: key,
      sampleCount: entry.count,
      p50Ms,
      p95Ms,
      p99Ms,
      error5xxCount,
      error5xxRatePct,
      errorBudgetPct,
      p95TargetMs,
      errorBudgetBreached,
      latencySloBreached,
      sloBreached: errorBudgetBreached || latencySloBreached,
    };
  }

  /**
   * @returns {RouteSloSummary[]}
   */
  function summarizeAll() {
    return Array.from(routes.keys()).map((key) => summarizeRoute(key));
  }

  function reset() {
    routes.clear();
  }

  return {
    maxSamples,
    record,
    summarizeRoute,
    summarizeAll,
    reset,
  };
}

const defaultTracker = createApiSloTracker();

/**
 * @param {string} route
 * @param {{ latencyMs: number, statusCode: number, recordedAt?: number }} sample
 */
export function recordApiSample(route, sample) {
  defaultTracker.record(route, sample);
}

/**
 * Alias for `recordApiSample` used by `withApiSloTiming` and Phase 11 routes.
 *
 * @param {string} route
 * @param {{ latencyMs: number, statusCode: number, recordedAt?: number }} sample
 */
export function recordApiSloSample(route, sample) {
  defaultTracker.record(route, sample);
}

/**
 * Higher-order Next.js API route wrapper that sets `Server-Timing: app;dur=<ms>`
 * and `X-Request-Id` on every response and records latency + status into the
 * bounded ring-buffer SLO tracker.
 *
 * @param {string} routeName
 * @param {(req: any, res: any) => Promise<any> | any} handler
 * @returns {(req: any, res: any) => Promise<any>}
 */
export function withApiSloTiming(routeName, handler) {
  const normalizedRoute = String(routeName || 'unknown').trim() || 'unknown';

  return async function timedApiHandler(req, res) {
    const startMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

    const incomingReqId = String(
      req?.headers?.['x-request-id'] || req?.headers?.['X-Request-Id'] || ''
    ).trim();
    const requestId = incomingReqId && /^[a-zA-Z0-9._:-]{1,128}$/.test(incomingReqId)
      ? incomingReqId
      : crypto.randomUUID();

    if (res && typeof res.setHeader === 'function' && !res.headersSent) {
      res.setHeader('X-Request-Id', requestId);
    }

    let recorded = false;
    const finalizeTiming = () => {
      if (recorded) return;
      recorded = true;
      const endMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
      const durationMs = Math.max(0, Math.round((endMs - startMs) * 100) / 100);
      if (res && typeof res.setHeader === 'function' && !res.headersSent) {
        res.setHeader('Server-Timing', `app;dur=${durationMs}`);
      }
      const statusCode = Number(res?.statusCode) || 200;
      recordApiSloSample(normalizedRoute, { latencyMs: durationMs, statusCode });
    };

    const origJson = typeof res?.json === 'function' ? res.json.bind(res) : null;
    const origSend = typeof res?.send === 'function' ? res.send.bind(res) : null;
    const origEnd = typeof res?.end === 'function' ? res.end.bind(res) : null;

    if (origJson) {
      res.json = (/** @type {any} */ body) => {
        finalizeTiming();
        return origJson(body);
      };
    }
    if (origSend) {
      res.send = (/** @type {any} */ body) => {
        finalizeTiming();
        return origSend(body);
      };
    }
    if (origEnd) {
      res.end = (/** @type {any[]} */ ...args) => {
        finalizeTiming();
        return origEnd(...args);
      };
    }

    try {
      return await handler(req, res);
    } finally {
      finalizeTiming();
    }
  };
}

/**
 * @param {string} route
 * @param {{ errorBudgetPct?: number, p95TargetMs?: number }} [overrides]
 */
export function getRouteSloSummary(route, overrides) {
  return defaultTracker.summarizeRoute(route, overrides);
}

export function getAllSloSummaries() {
  return defaultTracker.summarizeAll();
}

export function resetApiSloTracker() {
  defaultTracker.reset();
}

export default defaultTracker;
