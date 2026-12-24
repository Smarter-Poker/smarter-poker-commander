/**
 * Does this TV keep up with continuous motion?
 *
 * Tickers on a room TV always glide. A TV that measures itself slow while something scrolls
 * drops shadows and layered gradients (styles: data-tv-lite); it never trades the glide for
 * page jumps. The reading belongs to this page view only: a TV slow in a browser window is
 * measured again when it goes full screen, and a reload starts clean.
 */
export const SLOW_FPS = 18;
const WINDOW_MS = 2000;
const FIRST_CHECK_MS = 8000;
const RECHECK_MS = 6000;

let slow = false;
let timer = null;
let run = 0;
const watchers = new Set();

export function tvMotionIsLite() { return slow; }

function setLite(next) {
  slow = next;
  if (next) document.documentElement.dataset.tvLite = '1';
  else delete document.documentElement.dataset.tvLite;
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

function startMeasuring() {
  clearTimeout(timer);
  run += 1;
  const mine = run;
  let slowWindows = 0;
  const next = (ms) => { timer = setTimeout(check, ms); };
  function check() {
    measureWindow((fps) => {
      if (mine !== run || !watchers.size) return;
      if (fps === null) { next(RECHECK_MS); return; }
      slowWindows = fps < SLOW_FPS ? slowWindows + 1 : 0;
      if (slowWindows >= 2) { setLite(true); return; }
      // Keep watching a borderline TV closely and a healthy one rarely.
      next(slowWindows ? RECHECK_MS : 60000);
    });
  }
  next(FIRST_CHECK_MS);
}

// Going full screen changes what the TV has to draw, so the earlier reading no longer counts.
function onFullscreenChange() {
  setLite(false);
  startMeasuring();
}

/**
 * Measure this room TV while a ticker is on screen. Two slow windows in a row are required,
 * so a busy moment (page load, a new level) never changes how the board is drawn.
 */
export function watchTvMotion() {
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return () => {};
  if (document.documentElement?.dataset?.tvLowPower !== '1') return () => {};
  const watcher = {};
  watchers.add(watcher);
  if (watchers.size === 1) {
    document.addEventListener('fullscreenchange', onFullscreenChange);
    if (!slow) startMeasuring();
  }
  return () => {
    if (!watchers.delete(watcher) || watchers.size) return;
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    clearTimeout(timer);
    run += 1;
  };
}
