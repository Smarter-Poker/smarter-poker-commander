/**
 * Unit & Source Contract Laws for Real-Time TV Display Viewport Fit & Fire TV Fullscreen
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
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
import {
  KEEP_AWAKE_VIDEO_MP4_PATH,
  KEEP_AWAKE_VIDEO_WEBM_PATH,
  resolveKeepAwakeMediaUrls,
  createTvKeepAwake,
} from '../../src/lib/commander/tvKeepAwake';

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
  it('matches all 18 full-screen TV display routes and excludes staff/manage/embed/stream/overlay routes', () => {
    expect(TV_VIEWPORT_ROUTES.length).toBe(18);
    expect(TV_VIEWPORT_ROUTES).toContain('/commander/displays/l-bar');
    expect(TV_VIEWPORT_ROUTES).toContain('/commander/displays/pair');
    for (const route of TV_VIEWPORT_ROUTES) {
      expect(isTvViewportRoute(route)).toBe(true);
    }
    expect(isTvViewportRoute('/commander/displays/announcements', { manage: '1' })).toBe(false);
    expect(isTvViewportRoute('/commander/displays/tables', { overlay: '1' })).toBe(false);
    expect(isTvViewportRoute('/commander/displays/tables', { bg: 'transparent' })).toBe(false);
    expect(isTvViewportRoute('/commander/displays/tables', { bg: 'chroma' })).toBe(false);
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
    expect(app).toContain('commander-public-screen--tv-stage');
    expect(app).toContain("bg === 'transparent' || bg === 'chroma'");
  });

  it('gives .commander-public-screen--tv-stage explicit viewport height and preserves TV stage backdrop/light selectors', () => {
    const smarterCss = read('styles/commander-smarterdesign.css');
    expect(smarterCss).toContain('.commander-public-screen--tv-stage');
    expect(smarterCss).toContain('.commander-public-screen:has(> [data-tv-stage-viewport="active"])');
    expect(smarterCss).toMatch(/\.commander-public-screen--tv-stage[\s\S]*?height:\s*100vh;[\s\S]*?height:\s*100dvh;/);
    expect(smarterCss).toContain('html[data-tv-display-active="1"] #__next');

    const materialsCss = read('styles/commander-device-materials.css');
    expect(materialsCss).toContain('.commander-public-screen [data-tv-stage-canvas] > .bg-black');
    expect(materialsCss).toContain('.commander-public-screen [data-tv-stage-canvas] > [data-tv-orientation] > .bg-black');

    const lightCss = read('styles/commander-light-mode.css');
    expect(lightCss).toContain('[data-tv-stage-canvas] > .bg-black');
    expect(lightCss).toContain('[data-tv-stage-canvas] > [data-tv-orientation] > .bg-black');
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
      'pages/commander/displays/l-bar.js',
      'pages/commander/lobby.js',
    ];
    for (const file of displayFiles) {
      const src = read(file);
      expect(src, `${file} must use requestElementFullscreen`).toContain('requestElementFullscreen');
    }
    const clock = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(clock).toContain('<TournamentClockBoard');
    const boardStyles = read('styles/TournamentClockBoard.module.css');
    expect(boardStyles).toContain('grid-template-rows: minmax(0, 66fr) minmax(0, 34fr)');
    expect(boardStyles).toContain('min-height: 0');
    expect(clock).toContain('flexShrink: 0');
    expect(clock).toMatch(/<FloorStatusStrip[^>]*showPoweredBy=\{true\}/);
    expect(clock).not.toContain('>Powered By Smarter.Poker</div>');

    const waitlist = read('pages/commander/displays/waitlist.js');
    const waitlistHeader = waitlist.slice(waitlist.indexOf('<header'), waitlist.indexOf('</header>'));
    expect(waitlistHeader).not.toMatch(/<WaitlistQr|data-tv-powered-by/);
    const waitlistFooter = waitlist.slice(waitlist.indexOf('<footer aria-label="Player Display Footer"'));
    expect(waitlistFooter).toMatch(/<WaitlistAnnouncementTicker[\s\S]*<WaitlistQr[\s\S]*data-tv-bottom-bar="1"[\s\S]*<FloorStatusStrip[^>]*inline[\s\S]*data-tv-powered-by="1"/);
    expect(waitlist.match(/<WaitlistQr\b/g)).toHaveLength(1);
    expect(waitlist.match(/data-tv-powered-by="1"/g)).toHaveLength(1);

    const floorStrip = read('src/components/commander/displays/FloorStatusStrip.jsx');
    expect(floorStrip).toContain('data-tv-bottom-bar="1"');
    expect(floorStrip).toContain('data-tv-powered-by="1"');
    expect(floorStrip).toContain('Powered By Smarter Poker');
    expect(TV_LANDSCAPE_REF).toEqual({ width: 1920, height: 1080 });
  });

  it('ships tiny H.264 + WebM keep-awake assets and strictly event-driven wake-lock wiring', () => {
    const mp4Size = statSync(join(ROOT, 'public', KEEP_AWAKE_VIDEO_MP4_PATH)).size;
    const webmSize = statSync(join(ROOT, 'public', KEEP_AWAKE_VIDEO_WEBM_PATH)).size;
    expect(mp4Size).toBeGreaterThan(200);
    expect(mp4Size).toBeLessThan(5000);
    expect(webmSize).toBeGreaterThan(200);
    expect(webmSize).toBeLessThan(5000);

    const keepAwakeSrc = read('src/lib/commander/tvKeepAwake.js');
    expect(keepAwakeSrc).not.toMatch(/\bsetInterval\b/);
    expect(keepAwakeSrc).not.toMatch(/\bsetTimeout\b/);

    const ctrlSrc = read('src/components/commander/displays/TvViewportFitController.jsx');
    expect(ctrlSrc).toContain('createTvKeepAwake');
    expect(ctrlSrc).toContain('data-tv-keep-awake-video="1"');
    expect(ctrlSrc).not.toMatch(/\bsetInterval\b/);
  });
});

function createFakeEmitter() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type, evt = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };
}

describe('createTvKeepAwake — dual-layer Fire TV never-sleep engine', () => {
  it('resolves relative and production assetPrefix keep-awake media URLs cleanly', () => {
    expect(resolveKeepAwakeMediaUrls('')).toEqual({
      mp4: '/media/tv-keepawake.mp4',
      webm: '/media/tv-keepawake.webm',
    });
    expect(resolveKeepAwakeMediaUrls('https://commander.smarter.poker/')).toEqual({
      mp4: 'https://commander.smarter.poker/media/tv-keepawake.mp4',
      webm: 'https://commander.smarter.poker/media/tv-keepawake.webm',
    });
  });

  it('acquires both Screen Wake Lock and looping silent video, re-acquires bounded on release, and cleans up on destroy', async () => {
    const doc = Object.assign(createFakeEmitter(), {
      visibilityState: 'visible',
      documentElement: { dataset: {} },
    });
    const win = createFakeEmitter();
    const sentinels = [];
    const requestWakeLock = vi.fn().mockImplementation(async () => {
      const s = Object.assign(createFakeEmitter(), {
        released: false,
        release: vi.fn().mockImplementation(async () => {
          s.released = true;
        }),
      });
      sentinels.push(s);
      return s;
    });
    const videoEl = Object.assign(createFakeEmitter(), {
      muted: false,
      defaultMuted: false,
      loop: false,
      playsInline: false,
      disableRemotePlayback: false,
      paused: true,
      ended: false,
      currentTime: 0,
      play: vi.fn().mockImplementation(async () => {
        videoEl.paused = false;
        videoEl.emit('playing');
      }),
      pause: vi.fn().mockImplementation(() => {
        videoEl.paused = true;
      }),
    });

    const modes = [];
    const engine = createTvKeepAwake({
      doc,
      win,
      nav: { wakeLock: { request: requestWakeLock } },
      videoEl,
      onStateChange: (s) => modes.push(s.mode),
    });

    engine.start();
    await Promise.resolve();
    await Promise.resolve();

    expect(requestWakeLock).toHaveBeenCalledTimes(1);
    expect(requestWakeLock).toHaveBeenCalledWith('screen');
    expect(videoEl.muted).toBe(true);
    expect(videoEl.loop).toBe(true);
    expect(videoEl.playsInline).toBe(true);
    expect(videoEl.disableRemotePlayback).toBe(true);
    expect(engine.getState()).toEqual({ screenLock: true, videoActive: true, mode: 'screen+video' });
    expect(doc.documentElement.dataset.tvWakeLock).toBe('screen+video');

    // First sentinel release while visible triggers bounded automatic re-acquire.
    sentinels[0].emit('release');
    await Promise.resolve();
    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(2);
    expect(engine.getState().screenLock).toBe(true);

    // Second immediate release does NOT spin endlessly until a recovery event arrives.
    sentinels[1].emit('release');
    await Promise.resolve();
    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(2);
    expect(engine.getState().mode).toBe('video');

    // Focus/visibility recovery resets budget and re-acquires cleanly.
    win.emit('focus');
    await Promise.resolve();
    await Promise.resolve();
    expect(requestWakeLock).toHaveBeenCalledTimes(3);
    expect(engine.getState().mode).toBe('screen+video');

    // Destroy releases active sentinel, pauses video, removes all listeners, and clears dataset.
    engine.destroy();
    expect(sentinels[2].release).toHaveBeenCalledTimes(1);
    expect(videoEl.pause).toHaveBeenCalledTimes(1);
    expect(doc.documentElement.dataset.tvWakeLock).toBeUndefined();
    expect(doc.listenerCount('visibilitychange')).toBe(0);
    expect(doc.listenerCount('click')).toBe(0);
    expect(win.listenerCount('focus')).toBe(0);
    expect(videoEl.listenerCount('pause')).toBe(0);
    expect(modes).toContain('screen+video');
  });

  it('falls back cleanly to video-only when navigator.wakeLock is missing and upgrades on gesture when autoplay is blocked', async () => {
    const doc = Object.assign(createFakeEmitter(), {
      visibilityState: 'visible',
      documentElement: { dataset: {} },
    });
    const win = createFakeEmitter();
    let allowPlay = false;
    const videoEl = Object.assign(createFakeEmitter(), {
      paused: true,
      ended: false,
      play: vi.fn().mockImplementation(async () => {
        if (!allowPlay) throw new Error('NotAllowedError');
        videoEl.paused = false;
      }),
      pause: vi.fn(),
    });

    const engine = createTvKeepAwake({ doc, win, nav: {}, videoEl });
    engine.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.getState().mode).toBe('pending');
    expect(doc.documentElement.dataset.tvWakeLock).toBe('pending');

    // User presses OK on Fire TV remote -> autoplay unlocks -> mode becomes 'video'.
    allowPlay = true;
    doc.emit('keydown');
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.getState()).toEqual({ screenLock: false, videoActive: true, mode: 'video' });
    expect(doc.documentElement.dataset.tvWakeLock).toBe('video');

    // Unexpected pause while visible resumes once automatically.
    videoEl.paused = true;
    videoEl.emit('pause');
    await Promise.resolve();
    await Promise.resolve();
    expect(videoEl.play).toHaveBeenCalledTimes(3);
    expect(engine.getState().videoActive).toBe(true);

    engine.destroy();
  });
});

describe('TV orbit has physical room inside every screen', () => {
  for (const [width, height] of [[960,484],[960,540],[1280,720],[1920,1080],[3840,2160]]) {
    for (const rotationDeg of [0,90,270]) {
      it(`keeps the entire orbit within ${width}x${height}, rotation ${rotationDeg}`, () => {
        const margin = 4 * Math.max(1,width/1920,height/1080);
        const fit = computeTvViewportFit({viewportWidth:width,viewportHeight:height,rotationDeg,safeInsetPx:margin});
        const horizontal = (rotationDeg ? fit.stageHeight : fit.stageWidth) * fit.scale;
        const vertical = (rotationDeg ? fit.stageWidth : fit.stageHeight) * fit.scale;
        expect(fit.offsetX - 4 * fit.scale).toBeGreaterThanOrEqual(-.01);
        expect(fit.offsetY - 4 * fit.scale).toBeGreaterThanOrEqual(-.01);
        expect(fit.offsetX + horizontal + 4 * fit.scale).toBeLessThanOrEqual(width+.01);
        expect(fit.offsetY + vertical + 4 * fit.scale).toBeLessThanOrEqual(height+.01);
      });
    }
  }
});
