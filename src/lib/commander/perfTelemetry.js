/**
 * First-Party Performance Telemetry & Server-Timing Ring Buffer
 *
 * Captures browser Web Vitals (LCP, INP/FID, CLS) and slow first-party API
 * calls (> 500ms or carrying `Server-Timing` headers) into a bounded local
 * ring buffer for `system-info.js`. Strictly first-party — zero external
 * telemetry SDKs, zero PII, SSR-safe.
 */

export const PERF_STORAGE_KEY = 'commander_first_party_perf_v1';
export const SLOW_API_THRESHOLD_MS = 500;
export const MAX_SLOW_EVENTS = 40;

let memorySnapshot = {
  vitals: { lcpMs: null, cls: null, inpMs: null, ttfbMs: null },
  slowApis: [],
  updatedAt: null,
};

function readState() {
  if (typeof window === 'undefined') return memorySnapshot;
  try {
    const raw = window.sessionStorage.getItem(PERF_STORAGE_KEY);
    if (!raw) return memorySnapshot;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        vitals: { ...memorySnapshot.vitals, ...(parsed.vitals || {}) },
        slowApis: Array.isArray(parsed.slowApis) ? parsed.slowApis.slice(-MAX_SLOW_EVENTS) : [],
        updatedAt: parsed.updatedAt || null,
      };
    }
  } catch {
    // ignore storage errors
  }
  return memorySnapshot;
}

function writeState(next) {
  memorySnapshot = next;
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(PERF_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

export function parseServerTimingHeader(headerValue) {
  const raw = String(headerValue || '').trim();
  if (!raw) return {};
  const metrics = {};
  for (const part of raw.split(',')) {
    const segments = part.trim().split(';');
    const name = (segments[0] || '').trim();
    if (!name) continue;
    let dur = null;
    for (const seg of segments.slice(1)) {
      const m = seg.trim().match(/^dur=([0-9.]+)$/i);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n)) dur = Math.round(n * 10) / 10;
      }
    }
    if (dur !== null) metrics[name] = dur;
  }
  return metrics;
}

export function recordWebVital(name, value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  const state = readState();
  const keyMap = { LCP: 'lcpMs', CLS: 'cls', INP: 'inpMs', TTFB: 'ttfbMs' };
  const field = keyMap[String(name || '').toUpperCase()];
  if (!field) return null;
  const rounded = field === 'cls' ? Math.round(num * 1000) / 1000 : Math.round(num);
  const next = {
    ...state,
    vitals: { ...state.vitals, [field]: rounded },
    updatedAt: new Date().toISOString(),
  };
  writeState(next);
  return next;
}

export function recordApiTiming({ path, method = 'GET', status = 200, durationMs, serverTiming = '' } = {}) {
  const dur = Math.round(Number(durationMs) || 0);
  const parsedTiming = parseServerTimingHeader(serverTiming);
  const isSlow = dur >= SLOW_API_THRESHOLD_MS || Number(status) >= 500;
  if (!isSlow && Object.keys(parsedTiming).length === 0) return null;

  const state = readState();
  const entry = {
    path: String(path || '').split('?')[0].slice(0, 120),
    method: String(method || 'GET').toUpperCase(),
    status: Number(status) || 0,
    durationMs: dur,
    serverTiming: parsedTiming,
    at: new Date().toISOString(),
  };
  const next = {
    ...state,
    slowApis: [...state.slowApis, entry].slice(-MAX_SLOW_EVENTS),
    updatedAt: entry.at,
  };
  writeState(next);
  return entry;
}

export function getPerfSnapshot() {
  return readState();
}

export function clearPerfSnapshot() {
  const empty = {
    vitals: { lcpMs: null, cls: null, inpMs: null, ttfbMs: null },
    slowApis: [],
    updatedAt: null,
  };
  writeState(empty);
  return empty;
}

/**
 * Installs lightweight passive browser PerformanceObservers (LCP, CLS, Navigation TTFB).
 * Returns a cleanup disconnect function.
 */
export function startFirstPartyVitalsObserver() {
  if (typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return () => {};
  }
  const observers = [];
  const tryObserve = (entryTypes, handler) => {
    try {
      const obs = new PerformanceObserver((list) => handler(list.getEntries()));
      obs.observe({ entryTypes });
      observers.push(obs);
    } catch {
      // entry type unsupported in this browser
    }
  };

  tryObserve(['largest-contentful-paint'], (entries) => {
    const last = entries[entries.length - 1];
    if (last?.startTime) recordWebVital('LCP', last.startTime);
  });

  let clsAcc = 0;
  tryObserve(['layout-shift'], (entries) => {
    for (const e of entries) {
      if (!e.hadRecentInput && Number.isFinite(e.value)) {
        clsAcc += e.value;
      }
    }
    recordWebVital('CLS', clsAcc);
  });

  try {
    const nav = performance.getEntriesByType?.('navigation')?.[0];
    if (nav && Number.isFinite(nav.responseStart)) {
      recordWebVital('TTFB', nav.responseStart);
    }
  } catch {
    // ignore
  }

  return () => {
    for (const obs of observers) {
      try { obs.disconnect(); } catch { /* ignore */ }
    }
  };
}

export default {
  PERF_STORAGE_KEY,
  SLOW_API_THRESHOLD_MS,
  parseServerTimingHeader,
  recordWebVital,
  recordApiTiming,
  getPerfSnapshot,
  clearPerfSnapshot,
  startFirstPartyVitalsObserver,
};
