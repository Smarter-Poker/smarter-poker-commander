/**
 * Always-Desktop Real-Time TV Display Viewport Fitter & Fullscreen Utilities
 *
 * Keeps every Club Commander wall TV display rendered in full 1920x1080 desktop
 * layout (or 1080x1920 explicit portrait) fitted 100% edge-to-edge inside the
 * live visible browser viewport with zero clipping and zero scrolling:
 *  - Roku TV / Hisense / Fire TV Stick (Amazon Silk 960x540 fullscreen or
 *    ~960x484 with Silk toolbar visible; 4K DPR=3 640x360)
 *  - 720p TVs & laptops (1280x720, 1366x768)
 *  - 1080p TVs (1920x1080 -> 1:1 native, zero transform)
 *  - 4K TVs at dpr=1 (3840x2160 -> crisp 2x scale)
 *  - Portrait wall TVs (1080x1920 native, 540x960 Fire TV portrait scaled 0.5x)
 *  - Live dynamic resizing when browser chrome hides/shows, fullscreen toggles,
 *    or the window/TV orientation changes.
 */

export const TV_LANDSCAPE_REF = Object.freeze({ width: 1920, height: 1080 });
export const TV_PORTRAIT_REF = Object.freeze({ width: 1080, height: 1920 });

export const TV_VIEWPORT_ROUTES = Object.freeze([
  '/commander/displays/waitlist',
  '/commander/displays/combined',
  '/commander/displays/promotions',
  '/commander/displays/tables',
  '/commander/displays/dealers',
  '/commander/displays/leaderboard',
  '/commander/displays/announcements',
  '/commander/displays/floor-wallboard',
  '/commander/displays/cashier-customer',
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
  return true;
}

/**
 * True when a route should emit `<meta name="viewport" content="width=1920, viewport-fit=cover">`
 * so Smart TV browsers (Roku TV, Hisense, Fire TV Silk, Tizen, webOS, Android TV)
 * default directly into desktop 1920px layout instead of DPR=2/3 mobile viewports.
 */
export function shouldUseDesktopTvViewport(pathname, query = {}) {
  if (!isTvViewportRoute(pathname, query)) return false;
  if (isPreviewQuery(query) || isManageQuery(query)) return false;
  return true;
}

/**
 * Detect Amazon Fire TV / Silk, Roku / Hisense, Samsung Tizen, LG webOS,
 * Android TV / Google TV, Chromecast, and common Smart TV browsers.
 */
export function isTvBrowserUserAgent(ua = '') {
  const s = String(ua || '');
  if (!s) return false;
  return /Silk\/|\bAFT[A-Z0-9]+\b|FireTV|Fire TV|SmartTV|SMART-TV|Tizen|Web0S|webOS|Android TV|GoogleTV|BRAVIA|CrKey|Roku|Hisense|VIDAA|Viera|NetCast|Philips|Xbox|PlayStation/i.test(s);
}

/**
 * Compute real-time stage dimensions and scale factor so the display canvas
 * fills 100% of (viewportWidth x viewportHeight) edge-to-edge in always-desktop
 * mode with zero clipping, zero black bars, and zero scrolling.
 */
export function computeTvViewportFit({
  viewportWidth,
  viewportHeight,
  orientation = 'landscape',
  enabled = true,
  forceDesktop = false,
} = {}) {
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  const normalizedOrientation = String(orientation || '').trim().toLowerCase() === 'portrait'
    ? 'portrait'
    : 'landscape';

  if (!enabled || vw <= 0 || vh <= 0) {
    return {
      mode: 'disabled',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: normalizedOrientation,
      isDesktop: false,
    };
  }

  const explicitPortrait = normalizedOrientation === 'portrait';
  if (!explicitPortrait && !forceDesktop && vh > vw) {
    // Portrait phone/tablet preview (e.g. 390x844 or 768x1024): keep native responsive layout.
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: 'portrait',
      isDesktop: false,
    };
  }

  const ref = explicitPortrait ? TV_PORTRAIT_REF : TV_LANDSCAPE_REF;
  const rawScale = Math.min(vw / ref.width, vh / ref.height);
  if (!Number.isFinite(rawScale) || rawScale <= 0) {
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: explicitPortrait ? 'portrait' : 'landscape',
      isDesktop: !explicitPortrait,
    };
  }

  // Exact 1:1 native viewport (e.g. 1920x1080 landscape or 1080x1920 portrait):
  // avoid unnecessary CSS transform so browser compositing stays 100% native.
  if (Math.abs(rawScale - 1) < 0.005) {
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: explicitPortrait ? 'portrait' : 'landscape',
      isDesktop: !explicitPortrait,
    };
  }

  const stageWidth = Number((vw / rawScale).toFixed(2));
  const stageHeight = Number((vh / rawScale).toFixed(2));
  return {
    mode: 'scaled',
    scale: Number(rawScale.toFixed(6)),
    stageWidth,
    stageHeight,
    orientation: explicitPortrait ? 'portrait' : 'landscape',
    isDesktop: !explicitPortrait,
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

/** True when the browser is currently running fullscreen or standalone kiosk PWA. */
export function isFullscreenActive(doc, win) {
  if (doc) {
    if (
      doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
    ) {
      return true;
    }
  }
  if (win) {
    try {
      if (win.matchMedia?.('(display-mode: fullscreen)')?.matches) return true;
      if (win.matchMedia?.('(display-mode: standalone)')?.matches) return true;
      if (win.navigator?.standalone) return true;
    } catch {
      // ignore matchMedia errors on restricted environments
    }
  }
  return false;
}

/** True when the browser exposes any fullscreen request API. */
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
        // Older engines reject options bags with TypeError; retry bare call once.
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

/**
 * Read live visible dimensions of the TV stage viewport container.
 */
export function readLiveTvViewportSize(viewportEl, win = typeof window !== 'undefined' ? window : null, doc = typeof document !== 'undefined' ? document : null) {
  if (!win) return { width: 0, height: 0 };
  const rect = viewportEl?.getBoundingClientRect?.();
  const vv = win.visualViewport;
  const width = Math.round(
    (rect && rect.width > 0 ? rect.width : 0) ||
    (vv && vv.width > 0 ? vv.width : 0) ||
    win.innerWidth ||
    doc?.documentElement?.clientWidth ||
    0
  );
  const height = Math.round(
    (rect && rect.height > 0 ? rect.height : 0) ||
    (vv && vv.height > 0 ? vv.height : 0) ||
    win.innerHeight ||
    doc?.documentElement?.clientHeight ||
    0
  );
  return { width, height };
}

/**
 * Synchronously apply Always-Desktop TV stage dimensions and scale transform to
 * the `_app.js` `[data-tv-stage-viewport]` / `[data-tv-stage-canvas]` nodes.
 * Shared by `TvDisplayShell` (synchronous pre-paint `useLayoutEffect` so Frame 1
 * is already scaled before `waitlist.js` measures rows/columns) and
 * `TvViewportFitController` (live ResizeObserver/fullscreen/print updates).
 */
export function applyTvStageFitToElements({
  viewportEl,
  canvasEl,
  orientation = 'landscape',
  isPreview = false,
  userAgent = '',
  isPrinting = false,
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
} = {}) {
  if (!viewportEl || !canvasEl) return null;

  if (isPrinting) {
    canvasEl.dataset.tvStageCanvas = 'native';
    delete canvasEl.dataset.tvDesktop;
    canvasEl.style.width = '';
    canvasEl.style.height = '';
    canvasEl.style.transform = '';
    canvasEl.style.transformOrigin = '';
    canvasEl.style.removeProperty('--tv-stage-w');
    canvasEl.style.removeProperty('--tv-stage-h');
    canvasEl.style.removeProperty('--commander-public-viewport');
    return null;
  }

  const { width, height } = readLiveTvViewportSize(viewportEl, win, doc);
  if (width <= 0 || height <= 0) return null;

  const isTvUa = isTvBrowserUserAgent(userAgent || win?.navigator?.userAgent || '');
  const isBelowHeader = viewportEl.dataset?.tvStageViewport === 'below-header';
  const fit = isBelowHeader && width >= TV_LANDSCAPE_REF.width
    ? {
        mode: 'native',
        scale: 1,
        stageWidth: width,
        stageHeight: height,
        orientation: orientation === 'portrait' ? 'portrait' : 'landscape',
        isDesktop: orientation !== 'portrait',
      }
    : computeTvViewportFit({
        viewportWidth: width,
        viewportHeight: height,
        orientation,
        enabled: true,
        forceDesktop: !isPreview && isTvUa,
      });

  canvasEl.dataset.tvStageCanvas = fit.mode === 'scaled' ? 'scaled' : 'native';
  canvasEl.dataset.tvStageOrientation = fit.orientation;
  canvasEl.dataset.tvStageScale = String(fit.scale);
  if (fit.isDesktop) {
    canvasEl.dataset.tvDesktop = '1';
  } else {
    delete canvasEl.dataset.tvDesktop;
  }
  canvasEl.style.setProperty('--tv-stage-w', `${fit.stageWidth}px`);
  canvasEl.style.setProperty('--tv-stage-h', `${fit.stageHeight}px`);

  if (fit.mode === 'scaled') {
    canvasEl.style.setProperty('--commander-public-viewport', `${fit.stageHeight}px`);
    canvasEl.style.width = `${fit.stageWidth}px`;
    canvasEl.style.height = `${fit.stageHeight}px`;
    canvasEl.style.transform = `scale(${fit.scale})`;
    canvasEl.style.transformOrigin = '0 0';
  } else {
    canvasEl.style.removeProperty('--commander-public-viewport');
    canvasEl.style.width = '100%';
    canvasEl.style.height = '100%';
    canvasEl.style.transform = '';
    canvasEl.style.transformOrigin = '';
  }

  return fit;
}

export default {
  TV_LANDSCAPE_REF,
  TV_PORTRAIT_REF,
  TV_VIEWPORT_ROUTES,
  isPreviewQuery,
  isManageQuery,
  isOverlayQuery,
  isTvViewportRoute,
  shouldUseDesktopTvViewport,
  isTvBrowserUserAgent,
  computeTvViewportFit,
  readLiveTvViewportSize,
  applyTvStageFitToElements,
  resolveWaitlistColumnCount,
  isFullscreenActive,
  supportsFullscreenApi,
  requestElementFullscreen,
  requestFullscreenForTv,
  isFullscreenTriggerKey,
  shouldSkipGestureFullscreenTarget,
};
