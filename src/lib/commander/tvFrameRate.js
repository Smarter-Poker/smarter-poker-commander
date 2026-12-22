/**
 * Does this TV keep up with continuous motion?
 *
 * A Fire TV Stick that cannot draw a moving ticker falls to about one frame a
 * second, and then the countdown stutters too. Room TVs measure themselves while
 * something is scrolling; one that stays slow has its tickers change page instead
 * of glide, which leaves nothing to draw between page changes.
 */
export const SLOW_FPS = 18;
const WINDOW_MS = 2000;
const FIRST_CHECK_MS = 8000;
const RECHECK_MS = 6000;
const STORAGE_KEY = 'commander_tv_paged_motion';

let slow = null;
let watching = false;
const listeners = new Set();

function readSaved() {
  try { return window.sessionStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
}

export function tvMotionIsPaged() {
  if (typeof window === 'undefined') return false;
  if (slow === null) {
    slow = readSaved();
    if (slow) markLite();
  }
  return slow;
}

/** A TV that cannot keep up also drops shadows and layered gradients (styles: data-tv-lite). */
function markLite() {
  try { document.documentElement.dataset.tvLite = '1'; } catch { /* no document */ }
}

function declareSlow() {
  slow = true;
  markLite();
  try { window.sessionStorage.setItem(STORAGE_KEY, '1'); } catch { /* storage unavailable */ }
  listeners.forEach((cb) => { try { cb(true); } catch { /* isolate */ } });
}

function measureWindow(done) {
  const started = performance.now();
  let frames = 0;
  const step = () => {
    const elapsed = performance.now() - started;
    if (document.visibilityState === 'hidden') { done(null); return; }
    if (elapsed >= WINDOW_MS) { done((frames * 1000) / elapsed); return; }
    frames += 1;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * A settled reading for telemetry: two seconds of frames, started after the caller's own work is
 * done. Resolves { fps, gap } (gap: the longest wait between two frames, ms) or null when hidden.
 */
export function sampleFrames({ settleMs = 1500, windowMs = WINDOW_MS } = {}) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') { resolve(null); return; }
    setTimeout(() => requestAnimationFrame(() => {
      const started = performance.now();
      let last = started;
      let frames = 0;
      let gap = 0;
      const step = () => {
        const now = performance.now();
        if (document.visibilityState === 'hidden') { resolve(null); return; }
        frames += 1;
        gap = Math.max(gap, now - last);
        last = now;
        if (now - started >= windowMs) {
          resolve({ fps: Number(Math.min(240, (frames * 1000) / (now - started)).toFixed(1)), gap: Math.round(gap) });
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }), settleMs);
  });
}

let gpuName = null;
/** The graphics driver's own name, read once: tells a real chip from software drawing. */
export function tvGpuName() {
  if (gpuName !== null) return gpuName;
  gpuName = '';
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    gpuName = String((gl && (info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))) || 'none').slice(0, 60);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { gpuName = 'none'; }
  return gpuName;
}

/**
 * Subscribe a moving ticker. Two slow windows in a row are required, so a busy
 * moment (page load, a new level) never changes the motion.
 */
export function watchTvMotion(callback) {
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return () => {};
  listeners.add(callback);
  if (!watching && !tvMotionIsPaged() && document.documentElement?.dataset?.tvLowPower === '1') {
    watching = true;
    let slowWindows = 0;
    const check = () => {
      if (!listeners.size) { watching = false; return; }
      measureWindow((fps) => {
        if (fps === null) { setTimeout(check, RECHECK_MS); return; }
        slowWindows = fps < SLOW_FPS ? slowWindows + 1 : 0;
        if (slowWindows >= 2) { watching = false; declareSlow(); return; }
        // Keep watching a borderline TV closely and a healthy one rarely.
        setTimeout(check, slowWindows ? RECHECK_MS : 60000);
      });
    };
    setTimeout(check, FIRST_CHECK_MS);
  }
  return () => { listeners.delete(callback); };
}

/**
 * Page starts for a list that cannot glide. `items` are { start, end } along the
 * axis in order; each page starts on a whole item and shows as many as fit.
 */
export function tickerPageStarts(items, visible) {
  const starts = [];
  for (const item of items) {
    const page = starts[starts.length - 1];
    if (page === undefined || item.end - page > visible + 0.5) starts.push(item.start);
  }
  return starts;
}
