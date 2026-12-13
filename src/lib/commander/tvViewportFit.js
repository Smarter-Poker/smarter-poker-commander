/**
 * Real-Time TV Display Viewport Fitter & Fullscreen Utilities
 *
 * Keeps every Club Commander wall TV display fitted 100% edge-to-edge inside
 * the live visible browser viewport with zero clipping and zero scrolling:
 *  - Fire TV Stick (Amazon Silk Browser, 960x540 fullscreen or ~960x484 with
 *    Silk toolbar visible)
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

/**
 * True when a Commander route renders a full-screen TV board that must fit
 * 100% inside the live viewport without clipping or scrolling.
 */
export function isTvViewportRoute(pathname, query = {}) {
  if (!pathname || !TV_VIEWPORT_ROUTE_SET.has(pathname)) return false;
  if (pathname === '/commander/displays/announcements' && String(query?.manage || '') === '1') {
    return false;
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
 * Compute real-time stage dimensions and scale factor so the display canvas
 * fills 100% of (viewportWidth x viewportHeight) edge-to-edge with zero
 * clipping, zero black bars, and zero scrolling.
 *
 * - Landscape screens (viewportWidth >= viewportHeight) target a minimum
 *   1920x1080 logical canvas so fixed-size TV boards never clip on 960x540
 *   Fire TV Sticks, 960x484 Silk toolbar viewports, or 1280x720 TVs.
 * - Explicit vertical wall TVs (orientation === 'portrait') target a minimum
 *   1080x1920 logical canvas.
 * - Standard 1920x1080 landscape and 1080x1920 portrait screens resolve to
 *   mode === 'native' (scale 1, zero CSS transform).
 * - Narrow portrait mobile/tablet previews without explicit TV portrait mode
 *   stay native responsive so phone/iPad layouts keep readable touch controls.
 */
export function computeTvViewportFit({
  viewportWidth,
  viewportHeight,
  orientation = 'landscape',
  enabled = true,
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
    };
  }

  const explicitPortrait = normalizedOrientation === 'portrait';
  if (!explicitPortrait && vh > vw) {
    // Portrait phone/tablet preview (e.g. 390x844 or 768x1024): keep native responsive layout.
    return {
      mode: 'native',
      scale: 1,
      stageWidth: vw,
      stageHeight: vh,
      orientation: 'portrait',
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
  };
}

/**
 * Detect Amazon Fire TV / Silk Browser and common Smart TV / HDMI stick browsers.
 */
export function isTvBrowserUserAgent(ua = '') {
  const s = String(ua || '');
  if (!s) return false;
  return /Silk\/|\bAFT[A-Z0-9]+\b|FireTV|Fire TV|SmartTV|SMART-TV|Tizen|Web0S|Android TV|GoogleTV|BRAVIA|CrKey|Roku|Viera|NetCast/i.test(s);
}

/**
 * True when the browser is currently running fullscreen or standalone kiosk PWA.
 */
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

/**
 * True when a remote or keyboard key should enter fullscreen on a TV display.
 */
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

export default {
  TV_LANDSCAPE_REF,
  TV_PORTRAIT_REF,
  TV_VIEWPORT_ROUTES,
  isTvViewportRoute,
  isPreviewQuery,
  computeTvViewportFit,
  isTvBrowserUserAgent,
  isFullscreenActive,
  supportsFullscreenApi,
  requestElementFullscreen,
  isFullscreenTriggerKey,
  shouldSkipGestureFullscreenTarget,
};
