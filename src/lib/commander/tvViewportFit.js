import { isFullscreenActive, isNativeTvKiosk, hasBrowserFullscreenElement } from './tvFullscreenPolicy';
export { isFullscreenActive, isNativeTvKiosk, hasBrowserFullscreenElement } from './tvFullscreenPolicy';

/**
 * Real-Time TV Display Viewport Fitter, Rotation, Overscan, Audio Unlock,
 * Burn-In Orbit, Remote Key Map & Fullscreen Utilities
 *
 * Keeps every Club Commander wall TV display fitted 100% edge-to-edge inside
 * the live visible browser viewport with zero clipping and zero scrolling:
 *  - Fire TV Stick (Amazon Silk Browser, 960x540 fullscreen or ~960x484 with
 *    Silk toolbar visible)
 *  - 720p TVs & laptops (1280x720, 1366x768)
 *  - 1080p TVs (1920x1080 -> 1:1 native, zero transform when unrotated/0% overscan)
 *  - 4K TVs at dpr=1 (3840x2160 -> crisp 2x scale)
 *  - Portrait wall TVs (1080x1920 native, 540x960 Fire TV portrait scaled 0.5x)
 *  - Software 90deg / 270deg GPU rotation for Fire TV Sticks plugged into
 *    vertically mounted portrait wall TVs (Fire OS lacks HDMI portrait output)
 *  - Remote per-TV overscan / bezel safe-area calibration (0%..5%)
 *  - Subtle +-4px burn-in pixel orbit for 24/7 never-sleep wall panels
 *  - Live dynamic resizing when browser chrome hides/shows, fullscreen toggles,
 *    or TV orientation/rotation/overscan changes.
 */

export const TV_LANDSCAPE_REF = Object.freeze({ width: 1920, height: 1080 });
export const TV_PORTRAIT_REF = Object.freeze({ width: 1080, height: 1920 });
export const TV_ROTATIONS = Object.freeze([0, 90, 270]);
export const TV_OVERSCAN_STEPS = Object.freeze([0, 1, 2, 2.5, 3, 4, 5]);
export const TV_REMOTE_FONT_SCALES = Object.freeze([1, 1.12, 1.25]);
export const TV_TEXT_SCALE_PCTS = Object.freeze([100, 112, 125]);

export const TV_VIEWPORT_ROUTES = Object.freeze([
  '/tv',
  '/commander/displays/waitlist',
  '/commander/displays/combined',
  '/commander/displays/promotions',
  '/commander/displays/tables',
  '/commander/displays/dealers',
  '/commander/displays/leaderboard',
  '/commander/displays/announcements',
  '/commander/displays/floor-wallboard',
  '/commander/displays/cashier-customer',
  '/commander/displays/live-clock',
  '/commander/displays/pair',
  '/commander/tournaments/[id]/clock-display',
  '/commander/tournaments/[id]/seating-display',
  '/commander/tournaments/[id]/structure-display',
  '/commander/lobby',
]);

const TV_VIEWPORT_ROUTE_SET = new Set(TV_VIEWPORT_ROUTES);

const FULLSCREEN_TRIGGER_KEYS = new Set([
  'Enter',
  ' ',
  'Spacebar',
  'Select',
  'Accept',
  'MediaPlayPause',
  'f',
  'F',
]);

const HUD_TRIGGER_KEYS = new Set([
  'ContextMenu',
  'Menu',
  'Info',
  'i',
  'I',
]);

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'option',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[contenteditable="true"]',
].join(',');

// 8-point subtle +-4px diamond/square orbit for 24/7 LCD/OLED burn-in protection.
const BURN_IN_ORBIT_POINTS = Object.freeze([
  Object.freeze({ x: 0, y: 0 }),
  Object.freeze({ x: 3, y: 0 }),
  Object.freeze({ x: 4, y: 3 }),
  Object.freeze({ x: 0, y: 4 }),
  Object.freeze({ x: -3, y: 3 }),
  Object.freeze({ x: -4, y: 0 }),
  Object.freeze({ x: -3, y: -3 }),
  Object.freeze({ x: 0, y: -4 }),
]);

/** Normalize software TV rotation degrees to 0, 90 (CW), or 270 (CCW). */
export function normalizeTvRotation(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = Number(raw);
  if (n === 90) return 90;
  if (n === 270 || n === -90) return 270;
  return 0;
}

/** Normalize overscan safe-area inset percentage to [0, 5] in 0.5% steps. */
export function normalizeOverscanPct(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const clamped = Math.min(5, Math.max(0, n));
  return Math.round(clamped * 2) / 2;
}

/**
 * Normalize readability text scale to approved percentages (100, 112, 125).
 * Accepts either percentage (100/112/125) or CSS multiplier (1/1.12/1.25).
 */
export function normalizeTvTextScale(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 100;
  const pct = n > 0 && n <= 2 ? Math.round(n * 100) : Math.round(n);
  if (pct >= 120) return 125;
  if (pct >= 106) return 112;
  return 100;
}

/**
 * True when a Commander route renders a full-screen TV board that must fit
 * 100% inside the live viewport without clipping or scrolling.
 */
export function isTvViewportRoute(pathname, query = {}) {
  if (!pathname || !TV_VIEWPORT_ROUTE_SET.has(pathname)) return false;
  if (pathname === '/commander/displays/announcements' && String(query?.manage || '') === '1') {
    return false;
  }
  if (pathname === '/commander/displays/tables') {
    const ov = String(query?.overlay || '').trim().toLowerCase();
    const bg = String(query?.bg || '').trim().toLowerCase();
    if (ov === '1' || ov === 'true' || bg === 'transparent' || bg === 'chroma') {
      return false;
    }
  }
  return true;
}

/**
 * True when the route is opened in staff preview mode (?preview=1 or true).
 */
export function isPreviewQuery(query = {}) {
  const val = Array.isArray(query?.preview) ? query.preview[0] : query?.preview;
  return val === '1' || val === 'true';
}

/**
 * Compute real-time stage dimensions, scale, rotation, and overscan inset so
 * the display canvas fills 100% of (viewportWidth x viewportHeight) edge-to-edge
 * with zero clipping, zero black bars, and zero scrolling.
 *
 * - Supports software 90deg / 270deg portrait rotation for Fire TV Sticks
 *   connected to vertically mounted wall TVs.
 * - Supports per-TV overscan inset (0..5%) for bezel-cropped commercial TVs.
 * - Keeps standard 1920x1080 landscape and 1080x1920 portrait (with 0 rotation
 *   and 0 overscan) in mode === 'native' (scale 1, zero CSS transform).
 */
export function resolveVisibleViewportSize({
  rectWidth = 0,
  rectHeight = 0,
  visualWidth = 0,
  visualHeight = 0,
  innerWidth = 0,
  innerHeight = 0,
  clientWidth = 0,
  clientHeight = 0,
  isBelowHeader = false,
} = {}) {
  const positive = (vals) => vals
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0);

  const visibleWidths = positive([visualWidth, innerWidth, clientWidth]);
  const visibleHeights = positive([visualHeight, innerHeight, clientHeight]);
  const rW = Number(rectWidth);
  const rH = Number(rectHeight);

  if (isBelowHeader) {
    const baseW = Number.isFinite(rW) && rW > 0 ? rW : (visibleWidths[0] || 0);
    const clampedW = visibleWidths.length > 0 ? Math.min(baseW, ...visibleWidths) : baseW;
    const baseH = Number.isFinite(rH) && rH > 0 ? rH : (visibleHeights[0] || 0);
    const clampedH = visibleHeights.length > 0 ? Math.min(baseH, ...visibleHeights) : baseH;
    return { width: Math.round(clampedW), height: Math.round(clampedH) };
  }

  // On full-screen TV stages, prefer the tightest positive visible viewport metric
  // so stale 100vw/100vh layout boxes during Amazon Silk toolbar transitions can
  // never compute an oversized scale that cuts off the left/right/bottom edges.
  const allWidths = positive([visualWidth, innerWidth, clientWidth, rectWidth]);
  const allHeights = positive([visualHeight, innerHeight, clientHeight, rectHeight]);
  return {
    width: allWidths.length > 0 ? Math.round(Math.min(...allWidths)) : 0,
    height: allHeights.length > 0 ? Math.round(Math.min(...allHeights)) : 0,
  };
}

/**
 * Guard against dynamic content growth (long titles, 125% remote text boost,
 * or wide tables) pushing content past the stage bounds. Returns null when
 * no adjustment is needed, or a clamped { scale, transform } that keeps 100%
 * of rendered width/height inside the visible viewport.
 */
export function computeOverflowSafeScale({
  baseScale = 1,
  stageWidth = 0,
  stageHeight = 0,
  contentWidth = 0,
  contentHeight = 0,
  viewportWidth = 0,
  viewportHeight = 0,
  overscanPct = 0,
  safeInsetPx = 0,
} = {}) {
  const scale = Number(baseScale) || 1;
  const sw = Number(stageWidth) || 0;
  const sh = Number(stageHeight) || 0;
  const cw = Number(contentWidth) || 0;
  const ch = Number(contentHeight) || 0;
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  if (sw <= 0 || sh <= 0 || vw <= 0 || vh <= 0) return null;

  const overW = cw > sw + 4;
  const overH = ch > sh + 4;
  if (!overW && !overH) return null;

  const overscan = normalizeOverscanPct(overscanPct);
  const safeInset = Math.max(0, Number(safeInsetPx) || 0);
  const insetX = Math.max(safeInset, overscan > 0 ? Number(((vw * overscan) / 100).toFixed(2)) : 0);
  const insetY = Math.max(safeInset, overscan > 0 ? Number(((vh * overscan) / 100).toFixed(2)) : 0);
  const effW = Math.max(1, vw - insetX * 2);
  const effH = Math.max(1, vh - insetY * 2);

  const reqW = overW ? cw : sw;
  const reqH = overH ? ch : sh;
  const safeScale = Number(Math.max(0.2, Math.min(scale, effW / reqW, effH / reqH)).toFixed(6));
  if (safeScale >= scale - 0.001) return null;

  const nextOffsetX = Number(Math.max(insetX, (vw - reqW * safeScale) / 2).toFixed(2));
  const nextOffsetY = Number(Math.max(insetY, (vh - reqH * safeScale) / 2).toFixed(2));
  return {
    scale: safeScale,
    stageWidth: Math.ceil(reqW),
    stageHeight: Math.ceil(reqH),
    transform: `translate(${nextOffsetX}px, ${nextOffsetY}px) scale(${safeScale})`,
  };
}

export function computeTvViewportFit({
  viewportWidth,
  viewportHeight,
  orientation = 'landscape',
  rotationDeg = 0,
  overscanPct = 0,
  safeInsetPx = 0,
  enabled = true,
} = {}) {
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  const rot = normalizeTvRotation(rotationDeg);
  const overscan = normalizeOverscanPct(overscanPct);
  const rotated = rot === 90 || rot === 270;
  const normalizedOrientation = rotated
    ? 'portrait'
    : (String(orientation || '').trim().toLowerCase() === 'portrait' ? 'portrait' : 'landscape');

  if (!enabled || vw <= 0 || vh <= 0) {
    return {
      mode: 'disabled',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: normalizedOrientation,
      rotationDeg: rot,
      overscanPct: overscan,
      offsetX: 0,
      offsetY: 0,
      transform: '',
    };
  }

  // Apply symmetric overscan bezel safe-area inset when calibrated (> 0%).
  // Reserve actual room for the 4px burn-in orbit instead of moving edges outside the screen.
  const safeInset = Math.min(Math.max(0, Number(safeInsetPx) || 0), Math.max(0, Math.min(vw, vh) / 2 - 1));
  const insetX = Math.max(safeInset, Number(((vw * overscan) / 100).toFixed(2)));
  const insetY = Math.max(safeInset, Number(((vh * overscan) / 100).toFixed(2)));
  const effW = Math.max(1, vw - insetX * 2);
  const effH = Math.max(1, vh - insetY * 2);

  // Software 90deg / 270deg GPU rotation: render a 1080x1920 portrait canvas
  // rotated cleanly into the landscape HDMI viewport (e.g. 960x540 or 1920x1080).
  if (rotated) {
    // Visual width after rotation comes from canvas height; visual height from canvas width.
    const ref = TV_PORTRAIT_REF;
    const rawScale = Math.min(effW / ref.height, effH / ref.width);
    const stageWidth = Number((effH / rawScale).toFixed(2));
    const stageHeight = Number((effW / rawScale).toFixed(2));
    const scale = Number(rawScale.toFixed(6));
    const tx = rot === 90 ? Number((insetX + effW).toFixed(2)) : insetX;
    const ty = rot === 90 ? insetY : Number((insetY + effH).toFixed(2));
    return {
      mode: 'scaled',
      scale,
      stageWidth,
      stageHeight,
      orientation: 'portrait',
      rotationDeg: rot,
      overscanPct: overscan,
      offsetX: insetX,
      offsetY: insetY,
      transform: `translate(${tx}px, ${ty}px) rotate(${rot}deg) scale(${scale})`,
    };
  }

  const explicitPortrait = normalizedOrientation === 'portrait';
  if (!explicitPortrait && vh > vw && overscan === 0 && safeInset === 0) {
    // Portrait phone/tablet preview (e.g. 390x844 or 768x1024): keep native responsive layout.
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: 'portrait',
      rotationDeg: 0,
      overscanPct: 0,
      offsetX: 0,
      offsetY: 0,
      transform: '',
    };
  }

  const ref = explicitPortrait ? TV_PORTRAIT_REF : TV_LANDSCAPE_REF;
  const rawScale = Math.min(effW / ref.width, effH / ref.height);
  if (!Number.isFinite(rawScale) || rawScale <= 0) {
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: explicitPortrait ? 'portrait' : 'landscape',
      rotationDeg: 0,
      overscanPct: overscan,
      offsetX: 0,
      offsetY: 0,
      transform: '',
    };
  }

  // Exact 1:1 native viewport with 0% overscan (e.g. 1920x1080 landscape or
  // 1080x1920 portrait): avoid CSS transform so browser compositing stays native.
  if (overscan === 0 && safeInset === 0 && Math.abs(rawScale - 1) < 0.005) {
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: explicitPortrait ? 'portrait' : 'landscape',
      rotationDeg: 0,
      overscanPct: 0,
      offsetX: 0,
      offsetY: 0,
      transform: '',
    };
  }

  const scale = Number(rawScale.toFixed(6));
  const stageWidth = Number((effW / rawScale).toFixed(2));
  const stageHeight = Number((effH / rawScale).toFixed(2));
  const transform = insetX > 0 || insetY > 0
    ? `translate(${insetX}px, ${insetY}px) scale(${scale})`
    : `scale(${scale})`;

  return {
    mode: 'scaled',
    scale,
    stageWidth,
    stageHeight,
    orientation: explicitPortrait ? 'portrait' : 'landscape',
    rotationDeg: 0,
    overscanPct: overscan,
    offsetX: insetX,
    offsetY: insetY,
    transform,
  };
}

/** Intersect the stage with the visible browser area, including Silk toolbar transitions. */
export function measureTvVisibleViewport(rect, viewport = {}) {
  const valid = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
  const left = Number(rect?.left) || 0;
  const top = Number(rect?.top) || 0;
  const visibleLeft = Math.max(left, Number(viewport.offsetLeft) || 0);
  const visibleTop = Math.max(top, Number(viewport.offsetTop) || 0);
  const right = Math.min(left + valid(rect?.width, Infinity), (Number(viewport.offsetLeft) || 0) + valid(viewport.width, Infinity));
  const bottom = Math.min(top + valid(rect?.height, Infinity), (Number(viewport.offsetTop) || 0) + valid(viewport.height, Infinity));
  return {
    width: Number.isFinite(right) ? Math.max(0, Math.floor(right - visibleLeft)) : 0,
    height: Number.isFinite(bottom) ? Math.max(0, Math.floor(bottom - visibleTop)) : 0,
    offsetX: Math.max(0, visibleLeft - left),
    offsetY: Math.max(0, visibleTop - top),
  };
}

/**
 * Return the subtle +-4px pixel-orbit offset for a given orbit step index.
 */
export function computeBurnInOrbit(stepIndex = 0) {
  const n = Number.isFinite(Number(stepIndex)) ? Math.abs(Math.floor(Number(stepIndex))) : 0;
  return BURN_IN_ORBIT_POINTS[n % BURN_IN_ORBIT_POINTS.length];
}

/**
 * Unlock browser WebAudio (AudioContext) and speechSynthesis inside a user
 * gesture (e.g. Fire TV remote OK press for fullscreen) so tournament clock
 * horns and PA callouts play cleanly without a second interaction.
 * Safe no-op on SSR or browsers without WebAudio.
 */
let _unlockedAudioCtx = null;
export function unlockTvAudio(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  let unlocked = false;
  try {
    const AudioCtx = win.AudioContext || win.webkitAudioContext;
    if (typeof AudioCtx === 'function') {
      const ctx = _unlockedAudioCtx && _unlockedAudioCtx.state !== 'closed'
        ? _unlockedAudioCtx
        : new AudioCtx();
      _unlockedAudioCtx = ctx;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        Promise.resolve(ctx.resume()).catch(() => {});
      }
      if (typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        if (typeof src.start === 'function') src.start(0);
      }
      unlocked = true;
    }
  } catch {
    // ignore restricted WebAudio environments
  }
  try {
    if (win.speechSynthesis && typeof win.speechSynthesis.getVoices === 'function') {
      win.speechSynthesis.getVoices();
      unlocked = true;
    }
  } catch {
    // ignore
  }
  return unlocked;
}

/**
 * Determine whether a wall TV should perform its once-per-day quiet closed-hours
 * memory refresh (keeps 1 GB Fire Sticks fresh across weeks of 24/7 operation).
 * Pure function — never refreshes if offline, not quiet, outside closed hours,
 * or already refreshed on the same venue local calendar date.
 */
export function shouldRunQuietOvernightRefresh({
  now = new Date(),
  closedStart = '',
  closedEnd = '',
  timeZone = 'America/Chicago',
  lastRefreshDateKey = '',
  isOnline = true,
  isQuiet = true,
  dimmed = false,
} = {}) {
  if (!isOnline || !isQuiet) return { shouldRefresh: false, dateKey: '' };
  if (!dimmed && (!closedStart || !closedEnd)) return { shouldRefresh: false, dateKey: '' };

  let dateKey = '';
  let localMinutes = -1;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'America/Chicago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (t) => parts.find((p) => p.type === t)?.value || '';
    dateKey = `${get('year')}-${get('month')}-${get('day')}`;
    const h = Number(get('hour')) % 24;
    const m = Number(get('minute'));
    localMinutes = h * 60 + m;
  } catch {
    return { shouldRefresh: false, dateKey: '' };
  }

  if (!dateKey || lastRefreshDateKey === dateKey) {
    return { shouldRefresh: false, dateKey };
  }

  // If the server already marked the TV dimmed (inside closed hours), refresh
  // cleanly once per calendar day as soon as the TV is quiet and online.
  if (dimmed) {
    return { shouldRefresh: true, dateKey };
  }

  const parseHHMM = (s) => {
    const m = /^(\d{2}):(\d{2})$/.exec(String(s || '').trim());
    if (!m) return -1;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 ? hh * 60 + mm : -1;
  };
  const startMin = parseHHMM(closedStart);
  const endMin = parseHHMM(closedEnd);
  if (startMin < 0 || endMin < 0 || startMin === endMin) {
    return { shouldRefresh: false, dateKey };
  }
  const inClosed = startMin < endMin
    ? (localMinutes >= startMin && localMinutes < endMin)
    : (localMinutes >= startMin || localMinutes < endMin);
  return { shouldRefresh: inClosed, dateKey };
}

/**
 * Detect Amazon Fire TV / Silk Browser and common Smart TV / HDMI stick browsers.
 */
export function isTvBrowserUserAgent(ua = '') {
  const s = String(ua || '');
  if (!s) return false;
  return /Silk\/|\bAFT[A-Z0-9]+\b|FireTV|Fire TV|SmartTV|SMART-TV|Tizen|Web0S|Android TV|GoogleTV|BRAVIA|CrKey|Roku|Viera|NetCast|CommanderTvKiosk/i.test(s);
}

/**
 * True when routine background version-skew / overnight reloads must be
 * deferred so a live wall TV locked in browser Fullscreen Mode (Amazon Silk)
 * is never kicked out of fullscreen back to the web address bar.
 * Native Kiosk APKs and windowed browsers return false and reload normally.
 */
export function shouldDeferBrowserFullscreenReload(doc, win) {
  if (isNativeTvKiosk(win)) return false;
  return hasBrowserFullscreenElement(doc);
}

/**
 * True when the browser exposes any fullscreen request API.
 */
export function supportsFullscreenApi(el) {
  if (!el) return false;
  return Boolean(
    typeof el.requestFullscreen === 'function' ||
    typeof el.webkitRequestFullscreen === 'function' ||
    typeof el.mozRequestFullScreen === 'function' ||
    typeof el.msRequestFullscreen === 'function'
  );
}

/**
 * Request true browser fullscreen with navigation chrome hidden (`navigationUI: 'hide'`)
 * and vendor fallbacks for Amazon Silk / older Chromium / WebKit TV browsers.
 * Always resolves to a boolean (never throws an unhandled rejection).
 */
export async function requestElementFullscreen(el) {
  if (!el) return false;
  try {
    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen({ navigationUI: 'hide' });
        return true;
      } catch (err) {
        if (err && err.name === 'TypeError') {
          await el.requestFullscreen();
          return true;
        }
        return false;
      }
    }
    if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
      return true;
    }
    if (typeof el.mozRequestFullScreen === 'function') {
      await el.mozRequestFullScreen();
      return true;
    }
    if (typeof el.msRequestFullscreen === 'function') {
      await el.msRequestFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * True when a remote or keyboard key should enter fullscreen on a TV display.
 */
export function isFullscreenTriggerKey(key) {
  return FULLSCREEN_TRIGGER_KEYS.has(String(key || ''));
}

/**
 * Classify a Fire TV remote / keyboard key into a clean TV wall action.
 */
export function classifyTvRemoteKey(key) {
  const k = String(key || '');
  if (FULLSCREEN_TRIGGER_KEYS.has(k)) return 'fullscreen';
  if (HUD_TRIGGER_KEYS.has(k)) return 'hud';
  if (k === 'ArrowRight' || k === 'ChannelUp') return 'next';
  if (k === 'ArrowLeft' || k === 'ChannelDown') return 'prev';
  if (k === 'ArrowUp') return 'scale_up';
  if (k === 'ArrowDown') return 'scale_down';
  if (k === 'MediaFastForward' || k === 'MediaRewind') return 'refresh';
  return null;
}

/**
 * Skip global click-to-fullscreen when the user intentionally clicked an
 * interactive control (e.g. page navigation, search box, print, TD clock control),
 * unless the element explicitly carries `data-tv-fullscreen-trigger`.
 */
export function shouldSkipGestureFullscreenTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  if (target.closest('[data-tv-fullscreen-trigger]')) return false;
  return Boolean(target.closest(INTERACTIVE_SELECTOR));
}

export default {
  TV_LANDSCAPE_REF,
  TV_PORTRAIT_REF,
  TV_ROTATIONS,
  TV_OVERSCAN_STEPS,
  TV_REMOTE_FONT_SCALES,
  TV_VIEWPORT_ROUTES,
  normalizeTvRotation,
  normalizeOverscanPct,
  isTvViewportRoute,
  isPreviewQuery,
  resolveVisibleViewportSize,
  computeOverflowSafeScale,
  computeTvViewportFit,
  computeBurnInOrbit,
  unlockTvAudio,
  shouldRunQuietOvernightRefresh,
  isTvBrowserUserAgent,
  isNativeTvKiosk,
  hasBrowserFullscreenElement,
  shouldDeferBrowserFullscreenReload,
  isFullscreenActive,
  supportsFullscreenApi,
  requestElementFullscreen,
  isFullscreenTriggerKey,
  classifyTvRemoteKey,
  shouldSkipGestureFullscreenTarget,
};
