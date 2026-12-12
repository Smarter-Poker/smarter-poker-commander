/**
 * Always-Desktop TV Viewport Fitter, Smart TV Detection & Fullscreen Utilities
 *
 * Guarantees every Club Commander wall TV display ALWAYS renders in full
 * desktop 1920x1080 layout (or 1080x1920 explicit portrait) regardless of
 * Smart TV devicePixelRatio scaling (Roku TV, Hisense, Amazon Fire TV Stick /
 * Silk 960x540 / 960x484, 4K DPR=3 640x360, 720p HDMI 1280x720, 1080p, 4K).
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
 *
 * - Landscape screens (viewportWidth >= viewportHeight) and Smart TV browsers
 *   ALWAYS target a minimum 1920x1080 logical desktop canvas so Roku TV
 *   (960x540), Fire TV Silk (960x484), 4K DPR=3 (640x360), and 720p HDMI
 *   (1280x720) never collapse into mobile/tablet views.
 * - Explicit vertical wall TVs (orientation === 'portrait') target 1080x1920.
 * - Standard 1920x1080 landscape and 1080x1920 portrait stay mode === 'native'
 *   (scale 1, zero CSS transform) while still flagging desktop layout active.
 * - Narrow portrait mobile/tablet previews without explicit TV portrait mode
 *   stay native responsive so staff phones/iPads keep touch usability.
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
 */
export async function requestFullscreenForTv(el) {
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

/** True when a remote or keyboard key should enter fullscreen on a TV display. */
export function isFullscreenTriggerKey(key) {
  return FULLSCREEN_TRIGGER_KEYS.has(String(key || ''));
}

/**
 * Skip global click-to-fullscreen when the user clicked an interactive control,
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
  TV_VIEWPORT_ROUTES,
  isPreviewQuery,
  isManageQuery,
  isOverlayQuery,
  isTvViewportRoute,
  shouldUseDesktopTvViewport,
  isTvBrowserUserAgent,
  computeTvViewportFit,
  resolveWaitlistColumnCount,
  isFullscreenActive,
  supportsFullscreenApi,
  requestFullscreenForTv,
  isFullscreenTriggerKey,
  shouldSkipGestureFullscreenTarget,
};
