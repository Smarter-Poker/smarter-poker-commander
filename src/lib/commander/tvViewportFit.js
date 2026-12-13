import { isFullscreenActive, isNativeTvKiosk, hasBrowserFullscreenElement } from './tvFullscreenPolicy';
export { isFullscreenActive, isNativeTvKiosk, hasBrowserFullscreenElement } from './tvFullscreenPolicy';

/**
 * Always-Desktop Real-Time TV Display Viewport Fitter, Rotation, Overscan,
 * Audio Unlock, Burn-In Orbit, Remote Key Map & Fullscreen Utilities
 *
 * Keeps every Club Commander wall TV display rendered in full 1920x1080 desktop
 * layout (or 1080x1920 explicit portrait) fitted 100% edge-to-edge inside the
 * live visible browser viewport with zero clipping and zero scrolling:
 *  - Roku TV / Hisense / Fire TV Stick (Amazon Silk 960x540 fullscreen or
 *    ~960x484 with Silk toolbar visible; 4K DPR=3 640x360)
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
  '/commander/tv',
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
  '/commander/displays/l-bar',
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

/** True when the route is opened in staff preview mode (?preview=1 or true). */
export function isPreviewQuery(query = {}) {
  const val = Array.isArray(query?.preview) ? query.preview[0] : query?.preview;
  return val === '1' || val === 'true';
}

/** True when the route is opened in staff manage mode (?manage=1 or true). */
export function isManageQuery(query = {}) {
  const val = Array.isArray(query?.manage) ? query.manage[0] : query?.manage;
  return val === '1' || val === 'true';
}

/** True when a route is an OBS/vMix transparent stream overlay (?overlay=1). */
export function isOverlayQuery(query = {}) {
  const val = Array.isArray(query?.overlay) ? query.overlay[0] : query?.overlay;
  return val === '1' || val === 'true';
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
 * 100% inside the live viewport in always-desktop mode without clipping.
 */
export function isTvViewportRoute(pathname, query = {}) {
  if (!pathname || !TV_VIEWPORT_ROUTE_SET.has(pathname)) return false;
  if (pathname === '/commander/displays/announcements' && isManageQuery(query)) {
    return false;
  }
  if (pathname === '/commander/displays/tables' && isOverlayQuery(query)) {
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
 * True when a route should activate the always-desktop 1920x1080 CSS TV stage
 * with `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`
 * so Smart TV browsers (Roku TV, Hisense, Fire TV Silk, Tizen, webOS, Android TV)
 * render full 1920x1080 desktop layouts while keeping native resize/ResizeObserver
 * events active across Silk toolbar and HDMI resolution transitions.
 */
export function shouldUseDesktopTvViewport(pathname, query = {}) {
  if (!isTvViewportRoute(pathname, query)) return false;
  if (isPreviewQuery(query) || isManageQuery(query)) return false;
  return true;
}

/**
 * Detect Amazon Fire TV / Silk, Roku / Hisense, Samsung Tizen, LG webOS,
 * Android TV / Google TV, Chromecast, native CommanderTvKiosk APK, and common Smart TV browsers.
 */
export function isTvBrowserUserAgent(ua = '') {
  const s = String(ua || '');
  if (!s) return false;
  return /Silk\/|\bAFT[A-Z0-9]+\b|FireTV|Fire TV|SmartTV|SMART-TV|Tizen|Web0S|webOS|Android TV|GoogleTV|BRAVIA|CrKey|Roku|Hisense|VIDAA|Viera|NetCast|Philips|Xbox|PlayStation|CommanderTvKiosk/i.test(s);
}

/**
 * Compute real-time stage dimensions, scale, rotation, and overscan inset so
 * the display canvas fills 100% of (viewportWidth x viewportHeight) edge-to-edge
 * in always-desktop mode with zero clipping, zero black bars, and zero scrolling.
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
  forceDesktop = false,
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
      isDesktop: false,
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
      isDesktop: false,
      rotationDeg: rot,
      overscanPct: overscan,
      offsetX: insetX,
      offsetY: insetY,
      transform: `translate(${tx}px, ${ty}px) rotate(${rot}deg) scale(${scale})`,
    };
  }

  const explicitPortrait = normalizedOrientation === 'portrait';
  if (!explicitPortrait && !forceDesktop && vh > vw && overscan === 0 && safeInset === 0) {
    // Portrait phone/tablet preview (e.g. 390x844 or 768x1024): keep native responsive layout.
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: 'portrait',
      isDesktop: false,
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
      isDesktop: !explicitPortrait,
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
      isDesktop: !explicitPortrait,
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
    isDesktop: !explicitPortrait,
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
 * Determine Waitlist TV column count from live container & desktop stage width.
 * Never collapses landscape TVs (Roku 960x540, Fire TV 960x484, DPR=3 640x360)
 * into 1- or 2-column mobile/tablet layouts.
 */
export function resolveWaitlistColumnCount({
  clientWidth = 0,
  stageWidth = 0,
  isPortrait = false,
  isPreview = false,
  isDesktopStage = false,
} = {}) {
  const cw = Number(clientWidth) || 0;
  const sw = Number(stageWidth) || 0;
  if (isPortrait) {
    const eff = Math.max(cw, sw);
    return eff < 720 ? 1 : 2;
  }
  if (isDesktopStage) return 4;
  // Live non-preview landscape TVs default immediately to 4 desktop columns
  // before the async stage controller hydrates so there is zero 2-col flash.
  const eff = Math.max(cw, sw, !isPreview && cw >= 560 ? TV_LANDSCAPE_REF.width : 0);
  if (eff < 560) return 1;
  if (eff < 1080) return 2;
  return 4;
}

/**
 * Auto-density "Crowd Mode" for Waitlist wall TVs on busy nights.
 * Smoothly tightens fontScale down to a 0.84 floor (min 22px player names,
 * min 46px row height) when gameCount >= 8 or maxEntries >= 16 while keeping
 * large-scale (?scale=large) and staff previews (?preview=1) 100% untouched.
 */
export function resolveWaitlistCrowdDensity({
  gameCount = 0,
  maxEntries = 0,
  baseFontPx = 28,
  isLargeScale = false,
  isPreview = false,
} = {}) {
  const base = Math.max(18, Number(baseFontPx) || 28);
  if (isLargeScale) {
    const playerFontPx = Math.round(base * 1.25);
    const rowHeight = Math.max(56, Math.ceil(playerFontPx * 1.25) + 24);
    return {
      crowdMode: false,
      fontScale: 1.25,
      playerFontPx,
      rowHeight,
      densityTier: 'large',
    };
  }
  if (isPreview) {
    const playerFontPx = Math.round(base);
    const rowHeight = Math.max(56, Math.ceil(playerFontPx * 1.25) + 24);
    return {
      crowdMode: false,
      fontScale: 1,
      playerFontPx,
      rowHeight,
      densityTier: 'normal',
    };
  }

  const games = Math.max(0, Number(gameCount) || 0);
  const entries = Math.max(0, Number(maxEntries) || 0);
  if (games >= 8 || entries >= 16) {
    const gamePressure = games >= 8 ? Math.min(1, (games - 7) / 5) : 0;
    const entryPressure = entries >= 16 ? Math.min(1, (entries - 15) / 10) : 0;
    const pressure = Math.max(gamePressure, entryPressure);
    const fontScale = Number(Math.max(0.84, 0.94 - pressure * 0.10).toFixed(3));
    const playerFontPx = Math.max(22, Math.round(base * fontScale));
    const rowHeight = Math.max(46, Math.ceil(playerFontPx * 1.22) + 16);
    return {
      crowdMode: true,
      fontScale,
      playerFontPx,
      rowHeight,
      densityTier: pressure >= 0.6 ? 'peak' : 'crowd',
    };
  }

  const playerFontPx = Math.round(base);
  const rowHeight = Math.max(56, Math.ceil(playerFontPx * 1.25) + 24);
  return {
    crowdMode: false,
    fontScale: 1,
    playerFontPx,
    rowHeight,
    densityTier: 'normal',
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
 * and vendor fallbacks for Amazon Silk / Roku / older Chromium / WebKit TV browsers.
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

export const requestFullscreenForTv = requestElementFullscreen;

/** True when a remote or keyboard key should enter fullscreen on a TV display. */
export function isFullscreenTriggerKey(key) {
  return FULLSCREEN_TRIGGER_KEYS.has(String(key || ''));
}

/** Classify a Fire TV remote / keyboard key into a clean TV wall action. */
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

/** Read live visible dimensions + offset of the TV stage viewport container (tightest positive viewport metric intersected with visualViewport). */
export function readLiveTvViewportSize(viewportEl, win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null) {
  if (!win) return { width: 0, height: 0, offsetX: 0, offsetY: 0 };
  const rect = viewportEl?.getBoundingClientRect?.();
  const vv = win.visualViewport;
  const visible = resolveVisibleViewportSize({
    visualWidth: vv?.width || 0,
    visualHeight: vv?.height || 0,
    innerWidth: win.innerWidth || 0,
    innerHeight: win.innerHeight || 0,
    clientWidth: doc?.documentElement?.clientWidth || 0,
    clientHeight: doc?.documentElement?.clientHeight || 0,
  });
  return measureTvVisibleViewport(rect, {
    width: visible.width,
    height: visible.height,
    offsetLeft: vv?.offsetLeft || 0,
    offsetTop: vv?.offsetTop || 0,
  });
}

/**
 * Synchronously apply Always-Desktop TV stage dimensions, rotation, overscan,
 * burn-in orbit safe inset, and scale transform to the `_app.js`
 * `[data-tv-stage-viewport]` / `[data-tv-stage-canvas]` nodes. Shared by
 * `TvDisplayShell` (synchronous pre-paint `useLayoutEffect` so Frame 1 is
 * already scaled before `waitlist.js` measures rows/columns) and
 * `TvViewportFitController` (live observer updates).
 */
export function applyTvStageFitToElements({
  viewportEl,
  canvasEl,
  orientation = 'landscape',
  rotationDeg = 0,
  overscanPct = 0,
  isPreview = false,
  userAgent = '',
  isPrinting = false,
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  if (!viewportEl || !canvasEl) return null;
  const html = doc?.documentElement || null;

  if (isPrinting) {
    canvasEl.dataset.tvStageCanvas = 'native';
    delete canvasEl.dataset.tvDesktop;
    delete canvasEl.dataset.tvStageRotation;
    delete canvasEl.dataset.tvStageOverscan;
    if (html) delete html.dataset.tvRotated;
    canvasEl.style.width = '';
    canvasEl.style.height = '';
    canvasEl.style.transform = '';
    canvasEl.style.transformOrigin = '';
    canvasEl.style.removeProperty('--tv-stage-w');
    canvasEl.style.removeProperty('--tv-stage-h');
    canvasEl.style.removeProperty('--commander-public-viewport');
    return null;
  }

  const { width, height, offsetX = 0, offsetY = 0 } = readLiveTvViewportSize(viewportEl, win, doc);
  if (width <= 0 || height <= 0) return null;

  const rotDeg = normalizeTvRotation(rotationDeg);
  const overPct = normalizeOverscanPct(overscanPct);
  const isTvUa = isTvBrowserUserAgent(userAgent || win?.navigator?.userAgent || '');
  const isBelowHeader = viewportEl.dataset?.tvStageViewport === 'below-header';
  const responsivePortrait = height > width && rotDeg === 0 && orientation !== 'portrait';
  const safeInsetPx = isPreview || responsivePortrait ? 0 : 4 * Math.max(1, width / 1920, height / 1080);

  const fit = isBelowHeader && safeInsetPx === 0 && width >= TV_LANDSCAPE_REF.width && rotDeg === 0 && overPct === 0
    ? {
        mode: 'native',
        scale: 1,
        stageWidth: width,
        stageHeight: height,
        orientation: orientation === 'portrait' ? 'portrait' : 'landscape',
        isDesktop: orientation !== 'portrait',
        rotationDeg: 0,
        overscanPct: 0,
        offsetX: 0,
        offsetY: 0,
        transform: '',
      }
    : computeTvViewportFit({
        viewportWidth: width,
        viewportHeight: height,
        orientation,
        rotationDeg: rotDeg,
        overscanPct: overPct,
        safeInsetPx,
        enabled: true,
        forceDesktop: !isPreview && isTvUa,
      });

  canvasEl.dataset.tvStageCanvas = fit.mode === 'scaled' ? 'scaled' : 'native';
  canvasEl.dataset.tvStageOrientation = fit.orientation;
  canvasEl.dataset.tvStageScale = String(fit.scale);
  canvasEl.dataset.tvStageRotation = String(fit.rotationDeg || 0);
  canvasEl.dataset.tvStageOverscan = String(fit.overscanPct || 0);
  if (fit.isDesktop) {
    canvasEl.dataset.tvDesktop = '1';
  } else {
    delete canvasEl.dataset.tvDesktop;
  }
  if (!isPreview && isTvUa) {
    canvasEl.dataset.tvForceDesktop = '1';
  } else {
    delete canvasEl.dataset.tvForceDesktop;
  }
  canvasEl.style.setProperty('--tv-stage-w', `${fit.stageWidth}px`);
  canvasEl.style.setProperty('--tv-stage-h', `${fit.stageHeight}px`);

  if (html) {
    if (fit.rotationDeg === 90 || fit.rotationDeg === 270) {
      html.dataset.tvRotated = String(fit.rotationDeg);
    } else {
      delete html.dataset.tvRotated;
    }
  }

  if (fit.mode === 'scaled') {
    canvasEl.style.setProperty('--commander-public-viewport', `${fit.stageHeight}px`);
    canvasEl.style.width = `${fit.stageWidth}px`;
    canvasEl.style.height = `${fit.stageHeight}px`;
    const baseTransform = fit.transform || `scale(${fit.scale})`;
    canvasEl.style.transform = (offsetX || offsetY)
      ? `translate(${offsetX}px, ${offsetY}px) ${baseTransform}`
      : baseTransform;
    canvasEl.style.transformOrigin = '0 0';
  } else {
    canvasEl.style.removeProperty('--commander-public-viewport');
    canvasEl.style.width = '100%';
    canvasEl.style.height = '100%';
    canvasEl.style.transform = '';
    canvasEl.style.transformOrigin = '';
  }

  return { fit, width, height, offsetX, offsetY, safeInsetPx };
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
  isPreviewQuery,
  isManageQuery,
  isOverlayQuery,
  isTvViewportRoute,
  shouldUseDesktopTvViewport,
  isTvBrowserUserAgent,
  resolveVisibleViewportSize,
  computeOverflowSafeScale,
  computeTvViewportFit,
  resolveWaitlistColumnCount,
  resolveWaitlistCrowdDensity,
  computeBurnInOrbit,
  unlockTvAudio,
  shouldRunQuietOvernightRefresh,
  isNativeTvKiosk,
  hasBrowserFullscreenElement,
  shouldDeferBrowserFullscreenReload,
  isFullscreenActive,
  supportsFullscreenApi,
  requestElementFullscreen,
  requestFullscreenForTv,
  isFullscreenTriggerKey,
  classifyTvRemoteKey,
  shouldSkipGestureFullscreenTarget,
  readLiveTvViewportSize,
  applyTvStageFitToElements,
};
