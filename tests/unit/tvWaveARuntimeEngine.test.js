/**
 * Wave A TV Runtime Engine — Comprehensive Unit & Wiring Test Suite (11 Upgrades)
 *
 * Covers:
 *  1. Next-Slide Prefetching (tvSessionCache + useDisplayHeartbeat wiring)
 *  2. Offline Boot Shell (public/sw.js v4 static/font/TV-shell fallback, zero staff HTML caching)
 *  3. Waitlist Auto-Density "Crowd Mode" (tvViewportFit + waitlist.js)
 *  4. Cross-Wall Seat Ready & Must-Move Interrupt Banners (tvRealtime + TvDisplayShell + desk/must-move)
 *  5. Context-Aware Smart QR Footer + Per-TV Scan Attribution (tvSmartQr + waitlist/promotions)
 *  6. Day / Late-Night Ambient Luminance Curves (tvAmbientTheme + TvDisplayShell + CSS)
 *  7. Hardware & Wi-Fi Self-Diagnostics Telemetry (tvDiagnostics + displayPrefs + TvViewportFitController)
 *  8. Client-Side Freeze / Blank-Screen Self-Recovery Watchdog (tvFreezeWatchdog + TvDisplayShell)
 *  9. Automatic Tournament-Moment Wall Takeovers (tvRealtime + TvDisplayShell + clock-display + td clock)
 * 10. Live High Hand Leader & Bad Beat Jackpot Celebration Flash (tvRealtime + TvDisplayShell + waitlist/promotions)
 * 11. Self-Hosted Tabular TV Fonts (public/fonts/commander-tv-tabular.woff2 + CSS + clock/waitlist)
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  buildTvScreenPrefetchUrls,
  prefetchNextTvScreenData,
  getPrefetchedScreenData,
  clearTvSessionCache,
  TV_PREFETCH_TTL_MS,
} from '../../src/lib/commander/tvSessionCache';
import {
  resolveWaitlistCrowdDensity,
  resolveWaitlistColumnCount,
} from '../../src/lib/commander/tvViewportFit';
import { TV_REALTIME_EVENTS } from '../../src/lib/commander/tvRealtime';
import {
  formatSeatCallBannerPayload,
  formatTournamentMomentPayload,
  formatCelebrationPayload,
} from '../../src/components/commander/displays/TvDisplayShell';
import { resolveSmartTvQr } from '../../src/lib/commander/tvSmartQr';
import { resolveTvAmbientMode } from '../../src/lib/commander/tvAmbientTheme';
import {
  classifyTvHealth,
  computeLatencyPercentile,
} from '../../src/lib/commander/tvDiagnostics';
import { sanitizeTvTelemetry } from '../../src/lib/commander/displayPrefs';
import {
  evaluateWatchdogHealth,
  claimWatchdogRecovery,
  WATCHDOG_MAX_RECOVERIES_PER_HOUR,
} from '../../src/lib/commander/tvFreezeWatchdog';
import { isTvQuiet } from '../../src/lib/commander/tvScreen';
import { buildTvCalloutText, triggerTvAudioAlert } from '../../src/lib/commander/tvAudio';

const ROOT = join(__dirname, '..', '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

describe('1. Next-Slide Prefetching (tvSessionCache + useDisplayHeartbeat)', () => {
  beforeEach(() => {
    clearTvSessionCache();
  });

  it('resolves bounded read-only endpoints for each TV screen slug', () => {
    expect(buildTvScreenPrefetchUrls('waitlist', '42')).toEqual([
      '/api/commander/tables?venue_id=42',
      '/api/commander/waitlist?venue_id=42&include_call_tables=1&include_all_active=1',
      '/api/commander/high-hands?venue_id=42&limit=5',
    ]);
    expect(buildTvScreenPrefetchUrls('promotions', '42')).toHaveLength(3);
    expect(buildTvScreenPrefetchUrls('clock', '42', 't-99')).toEqual([
      '/api/commander/tournaments/t-99/clock',
    ]);
    expect(buildTvScreenPrefetchUrls('unknown_screen', '42')).toEqual([]);
  });

  it('prefetches next board JSON, deduplicates concurrent calls, honors TTL & AbortSignal, and clears by venueId', async () => {
    const calls = [];
    const mockFetcher = async (url) => {
      calls.push(url);
      return { ok: true, json: async () => ({ success: true, url }) };
    };

    const now = 1_700_000_000_000;
    const [r1, r2] = await Promise.all([
      prefetchNextTvScreenData('promotions', '42', null, { fetcher: mockFetcher, nowMs: now }),
      prefetchNextTvScreenData('promotions', '42', null, { fetcher: mockFetcher, nowMs: now }),
    ]);

    expect(r1).toBeTruthy();
    expect(r2).toEqual(r1);
    // Deduplicated: only 3 fetches total instead of 6
    expect(calls).toHaveLength(3);

    const cached = getPrefetchedScreenData('promotions', '42', { nowMs: now + 4000 });
    expect(cached?.screen).toBe('promotions');
    expect(Object.keys(cached?.endpoints || {})).toHaveLength(3);

    // Cooldown skips storming if called again within 8s
    await prefetchNextTvScreenData('promotions', '42', null, { fetcher: mockFetcher, nowMs: now + 2000 });
    expect(calls).toHaveLength(3);

    // Expired past TTL returns null
    expect(getPrefetchedScreenData('promotions', '42', { nowMs: now + TV_PREFETCH_TTL_MS + 1000 })).toBeNull();

    // Pre-aborted signal performs zero fetches
    const ctrl = new AbortController();
    ctrl.abort();
    const aborted = await prefetchNextTvScreenData('waitlist', '42', null, {
      fetcher: mockFetcher,
      signal: ctrl.signal,
      nowMs: now,
    });
    expect(aborted).toBeNull();
    expect(calls).toHaveLength(3);

    // Venue-scoped clear removes only that venue's prefetches
    await prefetchNextTvScreenData('announcements', '77', null, { fetcher: mockFetcher, nowMs: now });
    expect(getPrefetchedScreenData('announcements', '77', { nowMs: now + 1000 })).toBeTruthy();
    clearTvSessionCache('77');
    expect(getPrefetchedScreenData('announcements', '77', { nowMs: now + 1000 })).toBeNull();
  });

  it('wires 5-second lead prefetch into useDisplayHeartbeat and cycle-1 hydration into waitlist & promotions', () => {
    const hb = read('src/hooks/useDisplayHeartbeat.js');
    expect(hb).toContain('prefetchNextTvScreenData');
    expect(hb).toContain('Math.max(0, totalMs - 5000)');
    expect(hb).toContain('prefetchController.abort()');
    expect(read('pages/commander/displays/waitlist.js')).toContain('getPrefetchedScreenData');
    expect(read('pages/commander/displays/promotions.js')).toContain('getPrefetchedScreenData');
  });
});

describe('2. Offline Boot Shell (public/sw.js v4)', () => {
  it('caches /_next/static/, /fonts/, /media/ and provides network-first + cached-shell fallback ONLY for TV display routes', () => {
    const sw = read('public/sw.js');
    expect(sw).toContain("CACHE_NAME = 'commander-shell-v4'");
    expect(sw).toContain("'/fonts/commander-tv-tabular.woff2'");
    expect(sw).toContain("url.pathname.startsWith('/fonts/')");
    expect(sw).toContain("url.pathname.startsWith('/_next/static/')");
    expect(sw).toContain("url.pathname.startsWith('/media/')");
    expect(sw).toContain('isTvDisplayShellPath');
    expect(sw).toContain("pathname === '/tv' || pathname === '/commander/tv'");
    expect(sw).toContain("pathname.startsWith('/commander/displays/')");
    expect(sw).toContain("url.searchParams.get('manage') !== '1'");
    expect(sw).toContain('storeTvDisplayShell');
    expect(sw).toContain('buildOfflineResponse()');
    // Auth & staff protection remains intact
    expect(sw).toContain("url.pathname.startsWith('/api/')");
    expect(sw).toContain("request.headers.has('x-staff-session')");
  });
});

describe('3. Waitlist Auto-Density Crowd Mode', () => {
  it('smoothly tightens density at 8+ games or 16+ entries while enforcing 0.84 scale / 22px font / 46px row floors', () => {
    const quiet = resolveWaitlistCrowdDensity({ gameCount: 4, maxEntries: 6, baseFontPx: 28 });
    expect(quiet.crowdMode).toBe(false);
    expect(quiet.fontScale).toBe(1);
    expect(quiet.playerFontPx).toBe(28);
    expect(quiet.rowHeight).toBe(59);

    const busy8 = resolveWaitlistCrowdDensity({ gameCount: 8, maxEntries: 5, baseFontPx: 28 });
    expect(busy8.crowdMode).toBe(true);
    expect(busy8.fontScale).toBeLessThan(1);
    expect(busy8.fontScale).toBeGreaterThanOrEqual(0.84);
    expect(busy8.playerFontPx).toBeGreaterThanOrEqual(22);
    expect(busy8.rowHeight).toBeGreaterThanOrEqual(46);

    const peak = resolveWaitlistCrowdDensity({ gameCount: 14, maxEntries: 30, baseFontPx: 24 });
    expect(peak.crowdMode).toBe(true);
    expect(peak.fontScale).toBe(0.84);
    expect(peak.playerFontPx).toBe(22);
    expect(peak.rowHeight).toBeGreaterThanOrEqual(46);

    // Large scale and preview remain 100% untouched (protects waitlist-boards.spec.ts line 340)
    const large = resolveWaitlistCrowdDensity({ gameCount: 12, maxEntries: 25, baseFontPx: 28, isLargeScale: true, isPreview: true });
    expect(large.crowdMode).toBe(false);
    expect(large.fontScale).toBe(1.25);
    expect(large.playerFontPx).toBe(35);
    expect(large.rowHeight).toBe(68);

    const preview = resolveWaitlistCrowdDensity({ gameCount: 12, maxEntries: 25, baseFontPx: 28, isLargeScale: false, isPreview: true });
    expect(preview.crowdMode).toBe(false);
    expect(preview.fontScale).toBe(1);

    // Landscape TV still keeps 4 desktop columns under Crowd Mode
    expect(resolveWaitlistColumnCount({ clientWidth: 960, stageWidth: 1920, isPortrait: false, isPreview: false, isDesktopStage: true })).toBe(4);
  });
});

describe('4. Cross-Wall Seat Ready & Must-Move Interrupt Banners', () => {
  it('registers seat_call and must_move_call events and enforces First + Last Initial privacy masking', () => {
    expect(TV_REALTIME_EVENTS).toContain('seat_call');
    expect(TV_REALTIME_EVENTS).toContain('must_move_call');

    const seat = formatSeatCallBannerPayload('seat_call', {
      player_name: 'Jonathan Henderson',
      table_number: 7,
      game_label: 'NLH 2/5',
    });
    expect(seat).toMatchObject({
      kind: 'seat_call',
      badge: 'NOW CALLING',
      playerName: 'Jonathan H.',
      headline: 'Jonathan H. → TABLE 7 · NLH 2/5',
    });
    expect(seat.headline).not.toContain('Henderson');

    const mm = formatSeatCallBannerPayload('must_move_call', {
      from_table: 11,
      to_table: 4,
      player_name: 'Maria Gonzalez',
      game_label: 'PLO 1/2',
    });
    expect(mm).toMatchObject({
      kind: 'must_move_call',
      badge: 'MUST-MOVE',
      playerName: 'Maria G.',
      headline: 'TABLE 11 → TABLE 4 · Maria G. · PLO 1/2',
    });
    expect(mm.headline).not.toContain('Gonzalez');

    expect(buildTvCalloutText('seat_call', seat)).toContain('Now Calling Jonathan H. To Table 7');
    expect(buildTvCalloutText('must_move_call', mm)).toContain('Table 11 To Table 4');
  });

  it('wires masked broadcastTvSignal callers in desk.js and must-move.js and isTvQuiet protection', () => {
    const desk = read('pages/commander/waitlist/desk.js');
    expect(desk).toContain("broadcastTvSignal?.(vid, 'seat_call'");
    expect(desk).toContain('displayPlayerName');

    const mm = read('pages/commander/must-move.js');
    expect(mm).toContain("broadcastTvSignal?.(venueId, 'must_move_call'");
    expect(mm).toContain('displayPlayerName');

    const mockBusyDoc = {
      querySelector: (sel) => (sel.includes('[data-tv-seat-call-banner]') ? {} : null),
      getAnimations: () => [],
    };
    expect(isTvQuiet(mockBusyDoc)).toBe(false);
  });
});

describe('5. Context-Aware Smart QR Footer & Per-TV Scan Attribution', () => {
  it('keeps canonical URLs when unpaired and appends ?src=<deviceId> only when paired', () => {
    const unpairedWaitlist = resolveSmartTvQr({
      venueId: '42',
      publicMode: 'join',
      hasActiveWaitlist: true,
      deviceId: '',
      defaultKind: 'waitlist',
    });
    expect(unpairedWaitlist).toEqual({
      url: 'https://smarter.poker/hub/commander/waitlist/42',
      label: 'Scan To Join',
      kind: 'waitlist',
      attributed: false,
    });

    const pairedWaitlist = resolveSmartTvQr({
      venueId: '42',
      publicMode: 'join',
      hasActiveWaitlist: true,
      deviceId: 'tv-wall-01',
      defaultKind: 'waitlist',
    });
    expect(pairedWaitlist).toEqual({
      url: 'https://smarter.poker/hub/commander/waitlist/42?src=tv-wall-01',
      label: 'Scan To Join',
      kind: 'waitlist',
      attributed: true,
    });

    const tournamentFallback = resolveSmartTvQr({
      venueId: '42',
      publicMode: 'join',
      hasActiveWaitlist: false,
      hasActiveTournamentReg: true,
      deviceId: 'tv-lobby-2',
      defaultKind: 'waitlist',
    });
    expect(tournamentFallback).toEqual({
      url: 'https://smarter.poker/hub/commander/tournaments?venue_id=42&src=tv-lobby-2',
      label: 'Scan To Register',
      kind: 'tournament',
      attributed: true,
    });

    const promoUnpaired = resolveSmartTvQr({
      venueId: '42',
      publicMode: 'view',
      defaultKind: 'promotions',
    });
    expect(promoUnpaired.url).toBe('https://smarter.poker/hub/venues/42');
    expect(promoUnpaired.label).toBe('Scan For Promotions');
    expect(promoUnpaired.attributed).toBe(false);

    const promoPaired = resolveSmartTvQr({
      venueId: '42',
      publicMode: 'view',
      deviceId: 'tv-promo-3',
      defaultKind: 'promotions',
    });
    expect(promoPaired.url).toBe('https://smarter.poker/hub/venues/42?src=tv-promo-3');
    expect(promoPaired.attributed).toBe(true);

    const deskOnly = resolveSmartTvQr({ venueId: '42', publicMode: 'desk', deviceId: 'tv-1' });
    expect(deskOnly).toEqual({ url: '', label: 'Join At The Desk', kind: 'desk', attributed: false });
  });
});

describe('6. Day / Late-Night Ambient Luminance Curves', () => {
  it('resolves explicit day/night/off overrides and auto timezone-aware schedules', () => {
    expect(resolveTvAmbientMode({ mode: 'day' })).toBe('day');
    expect(resolveTvAmbientMode({ mode: 'night' })).toBe('night');
    expect(resolveTvAmbientMode({ mode: 'off' })).toBe('off');

    // 18:00 UTC == 12:00 CST (America/Chicago) -> day
    expect(resolveTvAmbientMode({
      mode: 'auto',
      now: new Date('2026-12-12T18:00:00Z'),
      timeZone: 'America/Chicago',
    })).toBe('day');

    // 04:00 UTC == 22:00 CST (America/Chicago) -> night
    expect(resolveTvAmbientMode({
      mode: 'auto',
      now: new Date('2026-12-12T04:00:00Z'),
      timeZone: 'America/Chicago',
    })).toBe('night');

    const css = read('styles/commander-smarterdesign.css');
    expect(css).toContain('[data-tv-ambient="day"]');
    expect(css).toContain('[data-tv-ambient="night"]');
  });
});

describe('7. Hardware & Wi-Fi Self-Diagnostics Telemetry', () => {
  it('classifies healthy vs degraded states across FPS, RAM, WS drops, and p95 latency', () => {
    expect(classifyTvHealth({ fps: 60, heapMb: 120, wsReconnects: 0, apiLatencyP95Ms: 180 })).toEqual({
      status: 'healthy',
      reason: null,
    });
    expect(classifyTvHealth({ fps: 14, heapMb: 120, wsReconnects: 0, apiLatencyP95Ms: 180 })).toEqual({
      status: 'degraded',
      reason: 'low_fps',
    });
    expect(classifyTvHealth({ fps: 58, heapMb: 512, wsReconnects: 0, apiLatencyP95Ms: 180 })).toEqual({
      status: 'degraded',
      reason: 'low_ram',
    });
    expect(classifyTvHealth({ fps: 58, heapMb: 140, wsReconnects: 6, apiLatencyP95Ms: 180 })).toEqual({
      status: 'degraded',
      reason: 'ws_drops',
    });
    expect(classifyTvHealth({ fps: 58, heapMb: 140, wsReconnects: 1, apiLatencyP95Ms: 3200 })).toEqual({
      status: 'degraded',
      reason: 'high_latency',
    });
    expect(computeLatencyPercentile([100, 200, 300, 400, 1200], 95)).toBe(1200);
    expect(computeLatencyPercentile([], 95)).toBeNull();
  });

  it('sanitizes Wave A diagnostics fields in displayPrefs.sanitizeTvTelemetry and skips webdriver runs in controller', () => {
    const clean = sanitizeTvTelemetry({
      fps: 59.43,
      heap_mb: 142.67,
      ws_reconnects: 2,
      api_p95_ms: 428.4,
      health_status: 'degraded',
      degraded_reason: 'high_latency',
    }, '2026-12-13T00:00:00.000Z');
    expect(clean).toEqual({
      fps: 59.4,
      heap_mb: 142.7,
      ws_reconnects: 2,
      api_p95_ms: 428,
      health_status: 'degraded',
      degraded_reason: 'high_latency',
      reported_at: '2026-12-13T00:00:00.000Z',
    });

    const invalid = sanitizeTvTelemetry({
      fps: 9999,
      heap_mb: -5,
      health_status: 'bogus',
      degraded_reason: 'hacked',
    });
    expect(invalid).toBeNull();

    const ctrl = read('src/components/commander/displays/TvViewportFitController.jsx');
    expect(ctrl).toContain('classifyTvHealth');
    expect(ctrl).toContain('navigator.webdriver === true');
    expect(ctrl).toContain('health_status');

    // Producer -> storage wiring: heartbeat API must forward Wave A diagnostics to sanitizeTvTelemetry
    const hbApi = read('pages/api/displays/heartbeat.js');
    expect(hbApi).toContain('fps: body.fps');
    expect(hbApi).toContain('heap_mb: body.heap_mb');
    expect(hbApi).toContain('ws_reconnects: body.ws_reconnects');
    expect(hbApi).toContain('api_p95_ms');
    expect(hbApi).toContain('health_status: body.health_status');
  });
});

describe('8. Client-Side Freeze / Blank-Screen Self-Recovery Watchdog', () => {
  it('detects main-thread freeze and >20s blank screen, suppresses preview/webdriver/hidden, and caps at 2 recoveries/hour', () => {
    const t0 = 1_700_000_000_000;

    // Preview & webdriver NEVER fire
    expect(evaluateWatchdogHealth({ nowMs: t0 + 40_000, lastHeartbeatMs: t0, isPreview: true }).shouldRecover).toBe(false);
    expect(evaluateWatchdogHealth({ nowMs: t0 + 40_000, lastHeartbeatMs: t0, isWebdriver: true }).shouldRecover).toBe(false);
    expect(evaluateWatchdogHealth({ nowMs: t0 + 40_000, lastHeartbeatMs: t0, isHidden: true }).shouldRecover).toBe(false);

    // Main-thread freeze >= 25s triggers recovery
    const frozen = evaluateWatchdogHealth({ nowMs: t0 + 26_000, lastHeartbeatMs: t0, hasVisibleContent: true });
    expect(frozen.shouldRecover).toBe(true);
    expect(frozen.reason).toBe('main_thread_freeze');

    // Blank screen tracks start timestamp and fires at >= 20s
    const blankStart = evaluateWatchdogHealth({ nowMs: t0, lastHeartbeatMs: t0 - 5000, blankSinceMs: null, hasVisibleContent: false });
    expect(blankStart.shouldRecover).toBe(false);
    expect(blankStart.nextBlankSinceMs).toBe(t0);

    const blankHalfway = evaluateWatchdogHealth({ nowMs: t0 + 15_000, lastHeartbeatMs: t0 + 10_000, blankSinceMs: t0, hasVisibleContent: false });
    expect(blankHalfway.shouldRecover).toBe(false);

    const blankExpired = evaluateWatchdogHealth({ nowMs: t0 + 21_000, lastHeartbeatMs: t0 + 16_000, blankSinceMs: t0, hasVisibleContent: false });
    expect(blankExpired.shouldRecover).toBe(true);
    expect(blankExpired.reason).toBe('blank_screen');

    // Silk / browser-fullscreen preservation: never discard document on a clock jump / timer gap while visibly healthy
    const silkJump = evaluateWatchdogHealth({
      nowMs: t0 + 5 * 60_000,
      lastHeartbeatMs: t0,
      hasVisibleContent: true,
      preserveDocument: true,
    });
    expect(silkJump.shouldRecover).toBe(false);
    expect(silkJump.healthy).toBe(true);
    expect(read('src/components/commander/displays/TvDisplayShell.jsx')).toContain('preserveDocument: shouldPreserveTvDocument(document, window)');

    // Capped at 2 recoveries per hour in sessionStorage; fails closed without storage
    expect(claimWatchdogRecovery(null, { nowMs: t0 }).allowed).toBe(false);
    const store = fakeStorage();
    expect(WATCHDOG_MAX_RECOVERIES_PER_HOUR).toBe(2);
    expect(claimWatchdogRecovery(store, { nowMs: t0 })).toEqual({ allowed: true, countInWindow: 1 });
    expect(claimWatchdogRecovery(store, { nowMs: t0 + 60_000 })).toEqual({ allowed: true, countInWindow: 2 });
    expect(claimWatchdogRecovery(store, { nowMs: t0 + 120_000 })).toEqual({ allowed: false, countInWindow: 2 });
    // After 1 hour elapses, slots recycle cleanly
    expect(claimWatchdogRecovery(store, { nowMs: t0 + 3_700_000 })).toEqual({ allowed: true, countInWindow: 1 });
  });
});

describe('9. Automatic Tournament-Moment Wall Takeovers', () => {
  it('supports all 5 tournament moment types and wires automatic triggers in clock-display & TD clock', () => {
    expect(TV_REALTIME_EVENTS).toContain('tournament_moment');
    for (const m of ['break', 'color_up', 'bubble', 'hand_for_hand', 'final_table_redraw']) {
      const formatted = formatTournamentMomentPayload({ moment: m, tournament_name: 'Main Event' });
      expect(formatted, m).toBeTruthy();
      expect(formatted.momentType).toBe(m);
      expect(formatted.tournamentName).toBe('Main Event');
    }
    expect(formatTournamentMomentPayload({ moment: 'unknown' })).toBeNull();

    const clockDisplay = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplay).toContain("broadcastTvSignal(emitMomentVenueId, 'tournament_moment'");
    expect(clockDisplay).toContain("'color_up'");
    expect(clockDisplay).toContain("'hand_for_hand'");
    expect(clockDisplay).toContain("'bubble'");
    expect(clockDisplay).toContain("'final_table_redraw'");

    const tdClock = read('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClock).toContain("broadcastTvSignal?.(vid, 'tournament_moment'");
  });
});

describe('10. Live High Hand Leader & Bad Beat Jackpot Celebration Flash', () => {
  it('registers celebration events, masks PII names, respects primary_audio mute, and disables motion under low-power mode', () => {
    expect(TV_REALTIME_EVENTS).toContain('high_hand_celebration');
    expect(TV_REALTIME_EVENTS).toContain('jackpot_hit');

    const hh = formatCelebrationPayload('high_hand_celebration', {
      id: 'hh-9',
      hand: 'Quad Aces',
      player_name: 'Catherine Brooks',
      table_number: 5,
      prize_amount: 500,
    });
    expect(hh).toMatchObject({
      kind: 'high_hand_celebration',
      badge: 'NEW HIGH HAND LEADER',
      headline: 'Quad Aces',
      prizeText: '$500',
      playerName: 'Catherine B.',
    });
    expect(hh.detail).not.toContain('Brooks');

    const bbj = formatCelebrationPayload('jackpot_hit', {
      id: 'bbj-1',
      name: 'Progressive Bad Beat Jackpot',
      amount: 82500,
      table_number: 2,
    });
    expect(bbj).toMatchObject({
      kind: 'jackpot_hit',
      badge: 'BAD BEAT JACKPOT HIT',
      prizeText: '$82,500',
      urgent: true,
    });

    // Secondary TV respects primary_audio_only mute
    expect(triggerTvAudioAlert('high_hand_celebration', hh, {
      config: { audio_chimes: true, voice_callouts: true, primary_audio_only: true, primary_audio: false },
    })).toEqual({ chimed: false, spoken: false });

    const css = read('styles/commander-smarterdesign.css');
    expect(css).toContain('html[data-tv-low-power="1"] .cmd-tv-celebration-card');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});

describe('11. Self-Hosted Tabular TV Fonts', () => {
  it('ships valid self-hosted WOFF2 font in public/fonts/ and binds tabular-nums with zero external Google Font URLs', () => {
    const fontPath = join(ROOT, 'public/fonts/commander-tv-tabular.woff2');
    expect(existsSync(fontPath)).toBe(true);
    expect(statSync(fontPath).size).toBeGreaterThan(10_000);
    const header = readFileSync(fontPath).subarray(0, 4).toString('ascii');
    expect(header).toBe('wOF2');

    const css = read('styles/commander-smarterdesign.css');
    expect(css).toContain("font-family: 'CommanderTvTabular'");
    expect(css).toContain("url('/fonts/commander-tv-tabular.woff2')");
    expect(css).toContain('--font-inter:');
    expect(css).toContain('font-display: swap');
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toContain('fonts.gstatic.com');

    // Never place CommanderTvTabular alongside an un-defaulted var(--font-inter)
    // which would invalidate the computed font-family declaration in browsers.
    for (const rel of [
      'styles/commander-smarterdesign.css',
      'styles/WaitlistDisplay.module.css',
      'pages/commander/tournaments/[id]/clock-display.js',
    ]) {
      expect(read(rel), `${rel} must not use bare var(--font-inter) next to CommanderTvTabular`).not.toMatch(/CommanderTvTabular[^;\n]*var\(--font-inter\)/);
    }

    // Scope CommanderTvTabular to Waitlist numeric selectors (.number, .status, etc.)
    // so .cardHeader h2 keeps #535 reference heading metrics and never touches the top silver bevel.
    const wlCss = read('styles/WaitlistDisplay.module.css');
    const boardBlock = wlCss.match(/\.board\s*\{[^}]*\}/)?.[0] || '';
    expect(boardBlock).not.toContain('CommanderTvTabular');
    expect(wlCss).toMatch(/\.number\s*\{[^}]*CommanderTvTabular/);
  });
});
