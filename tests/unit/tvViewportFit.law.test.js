/**
 * Unit & Source Contract Laws for Real-Time TV Display Viewport Fit & Fire TV Fullscreen
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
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
} from '../../src/lib/commander/tvViewportFit';

const ROOT = join(__dirname, '../..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('computeTvViewportFit — real-time TV scaling across hardware viewports', () => {
  it('scales Fire TV Stick fullscreen (960x540) to exact 1920x1080 edge-to-edge canvas', () => {
    const fit = computeTvViewportFit({ viewportWidth: 960, viewportHeight: 540 });
    expect(fit.mode).toBe('scaled');
    expect(fit.orientation).toBe('landscape');
    expect(fit.scale).toBeCloseTo(0.5, 4);
    expect(fit.stageWidth).toBe(1920);
    expect(fit.stageHeight).toBe(1080);
    expect(fit.stageWidth * fit.scale).toBeCloseTo(960, 1);
    expect(fit.stageHeight * fit.scale).toBeCloseTo(540, 1);
  });

  it('scales Fire TV Stick with Amazon Silk top bar open (960x484) edge-to-edge with zero black bars', () => {
    const fit = computeTvViewportFit({ viewportWidth: 960, viewportHeight: 484 });
    expect(fit.mode).toBe('scaled');
    expect(fit.stageHeight).toBe(1080);
    expect(fit.stageWidth).toBeGreaterThan(1920);
    expect(fit.stageWidth * fit.scale).toBeCloseTo(960, 1);
    expect(fit.stageHeight * fit.scale).toBeCloseTo(484, 1);
  });

  it('scales 720p TV / TD mirror (1280x720) to 1920x1080 at 0.6667x', () => {
    const fit = computeTvViewportFit({ viewportWidth: 1280, viewportHeight: 720 });
    expect(fit.mode).toBe('scaled');
    expect(fit.scale).toBeCloseTo(1280 / 1920, 4);
    expect(fit.stageWidth).toBeCloseTo(1920, 1);
    expect(fit.stageHeight).toBeCloseTo(1080, 1);
  });

  it('keeps standard 1920x1080 TV native (scale 1, zero transform)', () => {
    const fit = computeTvViewportFit({ viewportWidth: 1920, viewportHeight: 1080 });
    expect(fit.mode).toBe('native');
    expect(fit.scale).toBe(1);
    expect(fit.stageWidth).toBe(1920);
    expect(fit.stageHeight).toBe(1080);
  });

  it('scales 4K TV at dpr=1 (3840x2160) cleanly 2x for room legibility', () => {
    const fit = computeTvViewportFit({ viewportWidth: 3840, viewportHeight: 2160 });
    expect(fit.mode).toBe('scaled');
    expect(fit.scale).toBe(2);
    expect(fit.stageWidth).toBe(1920);
    expect(fit.stageHeight).toBe(1080);
  });

  it('keeps ultrawide 2560x1080 native without distorting aspect ratio', () => {
    const fit = computeTvViewportFit({ viewportWidth: 2560, viewportHeight: 1080 });
    expect(fit.mode).toBe('native');
    expect(fit.scale).toBe(1);
  });

  it('keeps explicit vertical 1080x1920 wall TV native and scales Fire TV portrait 540x960 cleanly', () => {
    const nativePortrait = computeTvViewportFit({
      viewportWidth: 1080,
      viewportHeight: 1920,
      orientation: 'portrait',
    });
    expect(nativePortrait.mode).toBe('native');
    expect(nativePortrait.scale).toBe(1);
    expect(nativePortrait.orientation).toBe('portrait');

    const firePortrait = computeTvViewportFit({
      viewportWidth: 540,
      viewportHeight: 960,
      orientation: 'portrait',
    });
    expect(firePortrait.mode).toBe('scaled');
    expect(firePortrait.scale).toBeCloseTo(0.5, 4);
    expect(firePortrait.stageWidth).toBe(TV_PORTRAIT_REF.width);
    expect(firePortrait.stageHeight).toBe(TV_PORTRAIT_REF.height);
  });

  it('preserves native responsive layout for portrait phone and tablet previews (390x844, 768x1024)', () => {
    const phone = computeTvViewportFit({ viewportWidth: 390, viewportHeight: 844 });
    expect(phone.mode).toBe('native');
    expect(phone.scale).toBe(1);

    const ipad = computeTvViewportFit({ viewportWidth: 768, viewportHeight: 1024 });
    expect(ipad.mode).toBe('native');
    expect(ipad.scale).toBe(1);
  });

  it('returns disabled cleanly when disabled or zero dimensions', () => {
    expect(computeTvViewportFit({ viewportWidth: 0, viewportHeight: 540 }).mode).toBe('disabled');
    expect(computeTvViewportFit({ viewportWidth: 960, viewportHeight: 540, enabled: false }).mode).toBe('disabled');
  });
});

describe('isTvViewportRoute & TV browser fullscreen helpers', () => {
  it('matches all 13 full-screen TV display routes and excludes staff/manage/embed/stream routes', () => {
    expect(TV_VIEWPORT_ROUTES.length).toBe(13);
    for (const route of TV_VIEWPORT_ROUTES) {
      expect(isTvViewportRoute(route)).toBe(true);
    }
    expect(isTvViewportRoute('/commander/displays/announcements', { manage: '1' })).toBe(false);
    expect(isTvViewportRoute('/commander/displays')).toBe(false);
    expect(isTvViewportRoute('/commander/displays/embed')).toBe(false);
    expect(isTvViewportRoute('/commander/displays/stream-overlay')).toBe(false);
    expect(isTvViewportRoute('/commander/kiosk')).toBe(false);
    expect(isTvViewportRoute('/commander/cashier')).toBe(false);
    expect(isPreviewQuery({ preview: '1' })).toBe(true);
    expect(isPreviewQuery({ preview: 'true' })).toBe(true);
    expect(isPreviewQuery({})).toBe(false);
  });

  it('detects Amazon Fire TV / Silk Browser and Smart TV user agents', () => {
    expect(isTvBrowserUserAgent('Mozilla/5.0 (Linux; Android 9; AFTMM) AppleWebKit/537.36 (KHTML, like Gecko) Silk/120.1.0 like Chrome/120.0.0.0 Safari/537.36')).toBe(true);
    expect(isTvBrowserUserAgent('Mozilla/5.0 (Linux; Android 11; AFTKA Build/RS8149) AppleWebKit/537.36')).toBe(true);
    expect(isTvBrowserUserAgent('Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36')).toBe(true);
    expect(isTvBrowserUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36')).toBe(false);
  });

  it('requests fullscreen with navigationUI: hide, falls back on TypeError or webkit prefix, and never throws', async () => {
    const reqHide = vi.fn().mockResolvedValue(undefined);
    expect(await requestElementFullscreen({ requestFullscreen: reqHide })).toBe(true);
    expect(reqHide).toHaveBeenCalledWith({ navigationUI: 'hide' });

    const reqLegacy = vi.fn()
      .mockRejectedValueOnce(new TypeError('Invalid options'))
      .mockResolvedValueOnce(undefined);
    expect(await requestElementFullscreen({ requestFullscreen: reqLegacy })).toBe(true);
    expect(reqLegacy).toHaveBeenCalledTimes(2);

    const webkitReq = vi.fn().mockResolvedValue(undefined);
    expect(await requestElementFullscreen({ webkitRequestFullscreen: webkitReq })).toBe(true);
    expect(webkitReq).toHaveBeenCalledTimes(1);

    const reqDenied = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    expect(await requestElementFullscreen({ requestFullscreen: reqDenied })).toBe(false);
    expect(supportsFullscreenApi({ requestFullscreen: reqHide })).toBe(true);
    expect(supportsFullscreenApi({})).toBe(false);
  });

  it('detects fullscreen state across standard, webkit, and PWA display-mode', () => {
    expect(isFullscreenActive({ fullscreenElement: {} }, {})).toBe(true);
    expect(isFullscreenActive({ webkitFullscreenElement: {} }, {})).toBe(true);
    expect(isFullscreenActive({}, { matchMedia: (q) => ({ matches: q.includes('fullscreen') }) })).toBe(true);
    expect(isFullscreenActive({}, { matchMedia: () => ({ matches: false }) })).toBe(false);
  });

  it('recognizes Fire TV remote keys and preserves interactive controls from gesture hijack', () => {
    for (const key of ['Enter', ' ', 'Select', 'MediaPlayPause', 'f', 'F']) {
      expect(isFullscreenTriggerKey(key)).toBe(true);
    }
    expect(isFullscreenTriggerKey('Escape')).toBe(false);
    expect(isFullscreenTriggerKey('ArrowDown')).toBe(false);

    const regularBtn = { closest: (sel) => (sel.includes('button') ? {} : null) };
    expect(shouldSkipGestureFullscreenTarget(regularBtn)).toBe(true);
    const fsTriggerBtn = { closest: (sel) => (sel.includes('data-tv-fullscreen-trigger') ? {} : null) };
    expect(shouldSkipGestureFullscreenTarget(fsTriggerBtn)).toBe(false);
    const plainBg = { closest: () => null };
    expect(shouldSkipGestureFullscreenTarget(plainBg)).toBe(false);
  });
});

describe('TV fullscreen & viewport fit source contracts', () => {
  it('pages/_app.js dynamically loads TvViewportFitController (ssr: false) without bloating staff First-Load JS', () => {
    const app = read('pages/_app.js');
    expect(app).toContain("import('../src/components/commander/displays/TvViewportFitController')");
    expect(app).toMatch(/TvViewportFitController[\s\S]*?ssr:\s*false/);
    expect(app).toContain('export function isTvViewportRoute');
    expect(app).toContain('data-tv-stage-viewport');
    expect(app).toContain('data-tv-stage-canvas');
  });

  it('pages/_document.js and public/manifest.json declare fullscreen-capable PWA metadata', () => {
    const doc = read('pages/_document.js');
    expect(doc).toContain('rel="manifest" href="/manifest.json"');
    expect(doc).toContain('name="mobile-web-app-capable" content="yes"');
    expect(doc).toContain('name="apple-mobile-web-app-capable" content="yes"');

    const manifest = JSON.parse(read('public/manifest.json'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.display_override).toEqual(['fullscreen', 'standalone']);
  });

  it('all TV display pages use shared requestElementFullscreen helper and clock-display prevents flex clipping', () => {
    const displayFiles = [
      'pages/commander/tournaments/[id]/clock-display.js',
      'pages/commander/tournaments/[id]/seating-display.js',
      'pages/commander/tournaments/[id]/structure-display.js',
      'pages/commander/displays/waitlist.js',
      'pages/commander/displays/combined.js',
      'pages/commander/displays/promotions.js',
      'pages/commander/displays/tables.js',
      'pages/commander/displays/dealers.js',
      'pages/commander/displays/leaderboard.js',
      'pages/commander/displays/announcements.js',
      'pages/commander/displays/floor-wallboard.js',
      'pages/commander/displays/cashier-customer.js',
      'pages/commander/lobby.js',
    ];
    for (const file of displayFiles) {
      const src = read(file);
      expect(src, `${file} must use requestElementFullscreen`).toContain('requestElementFullscreen');
    }
    const clock = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(clock).toContain('leftPanel: { display: \'flex\', flexDirection: \'column\', overflow: \'hidden\', minHeight: 0 }');
    expect(clock).toContain('blindsBlock:');
    expect(clock).toContain('flexShrink: 0');
    expect(clock).toMatch(/<FloorStatusStrip[^>]*showPoweredBy=\{true\}/);
    expect(clock).not.toContain('>Powered By Smarter.Poker</div>');

    const waitlist = read('pages/commander/displays/waitlist.js');
    expect(waitlist).toMatch(/<\/footer>\s*<FloorStatusStrip[^>]*showPoweredBy=\{true\}/);

    const floorStrip = read('src/components/commander/displays/FloorStatusStrip.jsx');
    expect(floorStrip).toContain('data-tv-bottom-bar="1"');
    expect(floorStrip).toContain('data-tv-powered-by="1"');
    expect(floorStrip).toContain('Powered By Smarter.Poker');
    expect(TV_LANDSCAPE_REF).toEqual({ width: 1920, height: 1080 });
  });
});
