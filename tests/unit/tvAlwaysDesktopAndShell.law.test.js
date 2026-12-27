/**
 * ALWAYS-DESKTOP TV DISPLAYS & UNIVERSAL TvDisplayShell LAW (2026-12-12)
 *
 * Prevents regression back to mobile/tablet layouts on Smart TVs (Roku TV,
 * Hisense, Amazon Fire TV / Silk 960x540 / 960x484, 4K DPR=3 640x360, 720p HDMI)
 * and enforces 100% TvDisplayShell parity, zero direct-TV interactive chrome,
 * version-skew deduplication, and dead-code cleanliness across all 13 room TVs.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  TV_LANDSCAPE_REF,
  TV_PORTRAIT_REF,
  TV_VIEWPORT_ROUTES,
  isTvViewportRoute,
  shouldUseDesktopTvViewport,
  isTvBrowserUserAgent,
  computeTvViewportFit,
  resolveWaitlistColumnCount,
  isFullscreenTriggerKey,
  shouldSkipGestureFullscreenTarget,
  requestFullscreenForTv,
} from '../../src/lib/commander/tvViewportFit';
import { TV_REALTIME_EVENTS } from '../../src/lib/commander/tvRealtime';
import { getTvAudioPrefs, isTvSecondaryAudioMuted, triggerTvAudioAlert } from '../../src/lib/commander/tvAudio';
import { isTvQuiet } from '../../src/lib/commander/tvScreen';
import {
  resolveRemoteDisplayPrefs,
  matchesIdentifyTarget,
} from '../../src/components/commander/displays/TvDisplayShell';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const ALL_13_TV_FILES = [
  'pages/commander/displays/waitlist.js',
  'pages/commander/displays/promotions.js',
  'pages/commander/displays/announcements.js',
  'pages/commander/displays/combined.js',
  'pages/commander/displays/dealers.js',
  'pages/commander/displays/leaderboard.js',
  'pages/commander/displays/tables.js',
  'pages/commander/displays/floor-wallboard.js',
  'pages/commander/displays/cashier-customer.js',
  'pages/commander/displays/l-bar.js',
  'pages/commander/lobby.js',
  'pages/commander/tournaments/[id]/clock-display.js',
  'pages/commander/tournaments/[id]/seating-display.js',
  'pages/commander/tournaments/[id]/structure-display.js',
];

describe('Always-Desktop TV Viewport Math & Smart TV Detection', () => {
  it('scales Roku TV (960x540), Fire TV Silk bar (960x484), DPR=3 4K (640x360), and 720p (1280x720) to a full 1920x1080 desktop stage', () => {
    for (const [w, h] of [[960, 540], [960, 484], [854, 480], [640, 360], [1280, 720], [1366, 768]]) {
      const fit = computeTvViewportFit({ viewportWidth: w, viewportHeight: h, orientation: 'landscape' });
      expect(fit.mode, `${w}x${h}`).toBe('scaled');
      expect(fit.isDesktop, `${w}x${h}`).toBe(true);
      expect(fit.stageWidth, `${w}x${h}`).toBeGreaterThanOrEqual(TV_LANDSCAPE_REF.width - 0.1);
      expect(fit.stageHeight, `${w}x${h}`).toBeGreaterThanOrEqual(TV_LANDSCAPE_REF.height - 0.1);
      expect(Math.round(fit.stageWidth * fit.scale), `${w}x${h} scaled width`).toBe(w);
      expect(Math.round(fit.stageHeight * fit.scale), `${w}x${h} scaled height`).toBe(h);
    }
  });

  it('keeps native 1920x1080 landscape and 1080x1920 portrait unscaled with zero transform', () => {
    const hd = computeTvViewportFit({ viewportWidth: 1920, viewportHeight: 1080, orientation: 'landscape' });
    expect(hd.mode).toBe('native');
    expect(hd.scale).toBe(1);
    expect(hd.isDesktop).toBe(true);

    const portraitNative = computeTvViewportFit({ viewportWidth: 1080, viewportHeight: 1920, orientation: 'portrait' });
    expect(portraitNative.mode).toBe('native');
    expect(portraitNative.scale).toBe(1);

    const portraitScaled = computeTvViewportFit({ viewportWidth: 540, viewportHeight: 960, orientation: 'portrait' });
    expect(portraitScaled.mode).toBe('scaled');
    expect(portraitScaled.stageWidth).toBe(TV_PORTRAIT_REF.width);
    expect(portraitScaled.stageHeight).toBe(TV_PORTRAIT_REF.height);
  });

  it('scales 4K TVs at dpr=1 (3840x2160) cleanly 2x and keeps narrow portrait phones native responsive', () => {
    const fourK = computeTvViewportFit({ viewportWidth: 3840, viewportHeight: 2160 });
    expect(fourK.mode).toBe('scaled');
    expect(fourK.scale).toBe(2);
    expect(fourK.isDesktop).toBe(true);

    const phone = computeTvViewportFit({ viewportWidth: 390, viewportHeight: 844, orientation: 'landscape' });
    expect(phone.mode).toBe('native');
    expect(phone.isDesktop).toBe(false);
  });

  it('Waitlist column calculator always yields 4 desktop columns on landscape TVs (never 2-col Roku/Fire TV mobile view)', () => {
    // Dan's Hisense Roku TV (960x540 CSS px): must ALWAYS compute 4 columns
    expect(resolveWaitlistColumnCount({ clientWidth: 960, stageWidth: 1920, isPortrait: false, isPreview: false, isDesktopStage: true })).toBe(4);
    expect(resolveWaitlistColumnCount({ clientWidth: 960, stageWidth: 0, isPortrait: false, isPreview: false, isDesktopStage: false })).toBe(4);
    expect(resolveWaitlistColumnCount({ clientWidth: 640, stageWidth: 1920, isPortrait: false, isPreview: false, isDesktopStage: true })).toBe(4);
    // Explicit portrait vertical TV uses 2 columns at 1080px
    expect(resolveWaitlistColumnCount({ clientWidth: 1080, stageWidth: 1080, isPortrait: true, isPreview: false, isDesktopStage: false })).toBe(2);
    // Narrow phone preview keeps 1 column
    expect(resolveWaitlistColumnCount({ clientWidth: 390, stageWidth: 0, isPortrait: false, isPreview: true, isDesktopStage: false })).toBe(1);
  });

  it('recognizes Roku, Hisense, Fire TV Silk, Tizen, webOS, Android TV, and Google TV user agents', () => {
    for (const ua of [
      'Mozilla/5.0 (Linux; Android 9; AFTMM) AppleWebKit/537.36 Silk/120.0 Safari/537.36',
      'Roku/DVP-12.5 Hisense SmartTV',
      'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36',
      'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36',
      'Mozilla/5.0 (Linux; Android 11; BRAVIA 4K) Android TV',
    ]) {
      expect(isTvBrowserUserAgent(ua), ua).toBe(true);
    }
    expect(isTvBrowserUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(false);
  });

  it('emits desktop viewport meta only on live non-preview/non-manage TV display routes', () => {
    expect(TV_VIEWPORT_ROUTES).toHaveLength(18);
    for (const route of TV_VIEWPORT_ROUTES) {
      expect(isTvViewportRoute(route), route).toBe(true);
      expect(shouldUseDesktopTvViewport(route), route).toBe(true);
      expect(shouldUseDesktopTvViewport(route, { preview: '1' }), `${route}?preview=1`).toBe(false);
    }
    expect(isTvViewportRoute('/commander/displays/announcements', { manage: '1' })).toBe(false);
    expect(isTvViewportRoute('/commander/displays/tables', { overlay: '1' })).toBe(false);
    expect(shouldUseDesktopTvViewport('/commander/dashboard')).toBe(false);
    expect(shouldUseDesktopTvViewport('/commander/kiosk')).toBe(false);
  });

  it('handles TV remote fullscreen keys and requestFullscreen fallback safely', async () => {
    for (const k of ['Enter', ' ', 'Select', 'MediaPlayPause', 'f', 'F']) {
      expect(isFullscreenTriggerKey(k), k).toBe(true);
    }
    expect(isFullscreenTriggerKey('ArrowDown')).toBe(false);

    let calledWith = null;
    const ok = await requestFullscreenForTv({
      requestFullscreen: async (opts) => { calledWith = opts; },
    });
    expect(ok).toBe(true);
    expect(calledWith).toEqual({ navigationUI: 'hide' });

    const fallbackOk = await requestFullscreenForTv({
      requestFullscreen: async (opts) => {
        if (opts) throw new TypeError('options unsupported');
      },
    });
    expect(fallbackOk).toBe(true);
    expect(shouldSkipGestureFullscreenTarget(null)).toBe(false);
  });
});

describe('TvDisplayShell Parity, Zero Direct-TV Chrome & Runtime Guards', () => {
  it('mounts TvDisplayShell across all 13 room TV display pages', () => {
    for (const rel of ALL_13_TV_FILES) {
      const src = read(rel);
      expect(src, `${rel} must import TvDisplayShell`).toContain('TvDisplayShell');
      expect(src, `${rel} must render <TvDisplayShell`).toMatch(/<TvDisplayShell\b/);
    }
  });

  it('hides direct-TV interactive chrome on announcements, floor-wallboard, and leaderboard unless preview/manage', () => {
    const ann = read('pages/commander/displays/announcements.js');
    expect(ann).toContain('const showManageControls = (isPreview || isManageQuery) && !isTvOnly;');
    expect(ann).toContain('{showManageControls && (');

    const wb = read('pages/commander/displays/floor-wallboard.js');
    expect(wb).toContain('const isPreview = router.query.preview === \'1\';');
    expect(wb).toMatch(/\{isPreview && (!isTvMode && )?\(\s*<SatinButton[\s\S]*?Back To Floor Map/);

    const lb = read('pages/commander/displays/leaderboard.js');
    expect(lb).toMatch(/\{isPreview && \(\s*<div[\s\S]*?<SatinChip[\s\S]*?Room Boards[\s\S]*?POY Standings/);
  });

  it('wires DisplayPreviewBackButton (with iframe suppression) onto lobby, clock, seating, structure, and cashier displays', () => {
    const backBtn = read('src/components/commander/displays/DisplayPreviewBackButton.jsx');
    expect(backBtn).toContain('window.self !== window.top');
    expect(backBtn).toContain('if (inIframe) return null;');

    for (const rel of [
      'pages/commander/lobby.js',
      'pages/commander/displays/cashier-customer.js',
      'pages/commander/tournaments/[id]/clock-display.js',
      'pages/commander/tournaments/[id]/seating-display.js',
      'pages/commander/tournaments/[id]/structure-display.js',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must render DisplayPreviewBackButton`).toContain('<DisplayPreviewBackButton');
    }
  });

  it('deduplicates versionSkew 5-minute polling on TV routes, renders desktop viewport meta in TvDisplayShell, and keeps GlobalHeader dynamically loaded', () => {
    const app = read('pages/_app.js');
    expect(app).toContain('<ThemeSyncBridge');
    expect(app).toContain('isDisplayRoute={isDisplayRoute}');
    expect(app).toContain('isOutputOnlyScreen');
    expect(app).toContain('TvViewportFitController');
    expect(app).toContain('data-tv-stage-viewport');
    expect(app).toContain('data-tv-stage-canvas');
    const themeBridge = read('src/components/commander/shared/ThemeSyncBridge.jsx');
    expect(themeBridge).toContain('disablePolling: isDisplayRoute');
    const shell = read('src/components/commander/displays/TvDisplayShell.jsx');
    // Blink/Chromium suppresses window.resize & ResizeObserver when <meta name="viewport">
    // pins a fixed width=1920; desktop 1920x1080 scaling is owned by [data-tv-stage-canvas="scaled"].
    expect(shell).toContain('content="width=device-width, initial-scale=1, viewport-fit=cover"');
    expect(shell).not.toContain('content="width=1920');
    expect(shell).toContain("window.addEventListener('resize'");
    const sdCss = read('styles/commander-smarterdesign.css');
    expect(sdCss).toContain('@media (orientation: portrait)');
    expect(sdCss).toContain('data-tv-force-desktop="1"');
    expect(shell).toContain('TvErrorBoundary');
    expect(shell).toContain('data-tv-identify-overlay');
    expect(shell).toContain('useLayoutEffect');
    expect(shell).toContain('applyTvStageFitToElements');
    const ctrl = read('src/components/commander/displays/TvViewportFitController.jsx');
    expect(ctrl).toContain('applyTvStageFitToElements');
    const gh = read('src/components/commander/shared/GlobalHeader.jsx');
    expect(gh).toMatch(/export default dynamic\(/);

    const skewRaw = read('src/lib/commander/versionSkew.js');
    const skew = skewRaw.includes('@smarter-poker/commander-shared/lib/commander/versionSkew')
      ? `${skewRaw}\n${read('vendor/commander-shared/src/lib/commander/versionSkew.js')}`
      : skewRaw;
    expect(skew).toContain('disablePolling = false');
    expect(skew).toContain('if (!disablePolling)');
  });

  it('supports identify realtime broadcast, primary_audio mute guard, remote displayPrefs, and isTvQuiet emergency/identify protection', () => {
    expect(TV_REALTIME_EVENTS).toContain('identify');
    expect(matchesIdentifyTarget({ all: true }, 'tv-1')).toBe(true);
    expect(matchesIdentifyTarget({ device_id: 'tv-1' }, 'tv-1')).toBe(true);
    expect(matchesIdentifyTarget({ device_id: 'tv-2' }, 'tv-1')).toBe(false);

    const remotePrefs = resolveRemoteDisplayPrefs({
      config: { display_prefs: { overscanPct: 2.5, highContrast: true, burnInShift: true } },
    });
    expect(remotePrefs).toEqual({ overscanPct: 2.5, highContrast: true, burnInShift: true });

    expect(getTvAudioPrefs({
      config: { audio_chimes: true, voice_callouts: true },
    })).toEqual({ audioChimes: true, voiceCallouts: true });
    expect(isTvSecondaryAudioMuted({
      config: { audio_chimes: true, voice_callouts: true, primary_audio_only: true, primary_audio: false },
    })).toBe(true);
    expect(triggerTvAudioAlert('high_hand', { hand: 'Aces' }, {
      config: { audio_chimes: true, voice_callouts: true, primary_audio_only: true, primary_audio: false },
    })).toEqual({ chimed: false, spoken: false });

    const mockDoc = {
      querySelector: (sel) => (sel.includes('[data-tv-emergency]') && sel.includes('[data-tv-identify-overlay]') ? {} : null),
      getAnimations: () => [],
    };
    expect(isTvQuiet(mockDoc)).toBe(false);
  });

  it('removes dead CobaltDashboardHeader files cleanly', () => {
    expect(existsSync(join(ROOT, 'src/components/commander/dashboard/CobaltDashboardHeader.jsx'))).toBe(false);
    expect(existsSync(join(ROOT, 'src/components/commander/dashboard/CobaltDashboardHeader.module.css'))).toBe(false);
  });
});
