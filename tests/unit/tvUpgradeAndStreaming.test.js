/**
 * Lane 3 Comprehensive Unit & Handler Test Suite:
 * Wall TVs (Realtime Sync, Fleet Telemetry & Force-Reload, Sticky Emergency Override,
 * Portrait 9:16 Mode, Custom Ad/Flyer Slides, Opt-In Audio Chimes/TTS, Waitlist
 * #SmarterDesign Default, Public Embed Widget) & Streaming Upgrade.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { resetCmdg } from './helpers/cmdgHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/rateLimit', () => ({ checkMemoryRateLimit: () => ({ allowed: true }) }));
vi.mock('@supabase/auth-helpers-nextjs', () => ({
  createPagesServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));
vi.mock('../../src/lib/commander/dedicatedLedgerAdapter', () => ({
  readDedicatedRows: async () => ({ available: false, rows: [] }),
  insertDedicatedRow: vi.fn(async () => ({ available: false })),
  updateDedicatedRow: vi.fn(async () => ({ available: false })),
  toVenueIdInt: (v) => Number(v),
}));

import {
  TV_REALTIME_EVENTS,
  TV_REALTIME_DEBOUNCE_MS,
  tvVenueChannelName,
  createDebouncedTvTrigger,
} from '../../src/lib/commander/tvRealtime';
import {
  SMARTERDESIGN_WAITLIST_PALETTE,
  hasSavedWaitlistColors,
  resolveWaitlistThemeColors,
  normalizeTvOrientation,
  resolveTvOrientation,
  sanitizeTvTelemetry,
  tvVersionStatus,
  isTvVersionOutdated,
  claimTvForceReload,
  shouldTriggerForceReload,
  buildDisplayEmbedUrl,
  buildDisplayEmbedSnippet,
  buildPublicPromoUrl,
} from '../../src/lib/commander/displayPrefs';
import {
  MAX_SLIDE_DATA_URL_BYTES,
  estimateDataUrlBytes,
  validateSlideImageUrl,
  sanitizeDisplaySlides,
  filterActiveSlides,
} from '../../src/lib/commander/tvSlides';
import {
  getTvAudioPrefs,
  playTvChime,
  speakTvCallout,
  buildTvCalloutText,
  triggerTvAudioAlert,
} from '../../src/lib/commander/tvAudio';
import {
  TV_EMERGENCY_Z_INDEX,
  TV_TAKEOVER_Z_INDEX,
  TV_DIM_Z_INDEX,
  isEmergencyNoticeActive,
  resolveTvOverlayLayer,
} from '../../src/components/commander/displays/TvEmergencyOverlay';
import {
  validateObsWsUrl,
  mergeOverlayConfig,
  buildTournamentStreamOverlayPath,
} from '../../src/components/commander/streaming/streamOverlayUtils';
import { sanitizePublicEmbedPayload } from '../../pages/api/public/embed-feed';

const { default: takeoverHandler } = await import('../../pages/api/displays/takeover.js');
const { default: deviceConfigHandler } = await import('../../pages/api/displays/[deviceId]/config.js');
const { default: deviceHeartbeatHandler } = await import('../../pages/api/displays/[deviceId]/heartbeat.js');
const { default: slidesHandler } = await import('../../pages/api/displays/slides.js');

const ROOT = join(__dirname, '..', '..');
const OWNER = staffRow('owner-l3', 12, 'owner');
const FLOOR = staffRow('floor-l3', 12, 'floor');

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

describe('1. TV Realtime Debounce & Teardown', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('coalesces burst events into a single refresh after 500ms and cancels cleanly on unmount', () => {
    expect(TV_REALTIME_DEBOUNCE_MS).toBe(500);
    expect(tvVenueChannelName(42)).toBe('commander-tv-venue-42');
    expect(TV_REALTIME_EVENTS).toEqual(expect.arrayContaining([
      'takeover', 'emergency', 'config', 'high_hand', 'dealer_rotation', 'force_reload',
    ]));

    const onFire = vi.fn();
    const trigger = createDebouncedTvTrigger(onFire, 500);

    trigger.trigger('takeover', { id: 't1' });
    vi.advanceTimersByTime(200);
    trigger.trigger('config', { id: 't2' });
    vi.advanceTimersByTime(300);
    expect(onFire).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(onFire).toHaveBeenCalledWith({
      event: 'config',
      payload: { id: 't2' },
      events: ['takeover', 'config'],
    });

    // Schedule another burst then cancel (unmount) - must never fire
    trigger.trigger('high_hand', { id: 'hh1' });
    trigger.cancel();
    vi.advanceTimersByTime(1000);
    expect(onFire).toHaveBeenCalledTimes(1);
  });
});

describe('2. Fleet Telemetry & Single-Shot Force-Reload Guard', () => {
  it('sanitizes telemetry and computes Current vs Update Available badges', () => {
    const clean = sanitizeTvTelemetry({
      app_version: 'abc1234',
      viewport: '1920x1080',
      orientation: 'portrait',
    });
    expect(clean.app_version).toBe('abc1234');
    expect(clean.viewport).toBe('1920x1080');
    expect(clean.orientation).toBe('portrait');
    expect(clean.reported_at).toBeTruthy();

    expect(tvVersionStatus('abc1234', 'abc1234')).toBe('current');
    expect(tvVersionStatus('old9999', 'abc1234')).toBe('outdated');
    expect(tvVersionStatus('', 'abc1234')).toBe('unknown');
    expect(isTvVersionOutdated('old1', 'new2')).toBe(true);
    expect(isTvVersionOutdated('new2', 'new2')).toBe(false);
    expect(isTvVersionOutdated('local', 'new2')).toBe(false);
  });

  it('enforces single-shot force-reload per nonce via sessionStorage and never loops', () => {
    const storage = makeMemoryStorage();
    const now = 500_000;

    // Stale nonce older than page load -> recordOnly, no reload
    expect(shouldTriggerForceReload({ storage, deviceId: 'tv-1', nonce: now - 60_000, pageLoadedAtMs: now })).toEqual({
      reload: false,
      recordOnly: true,
    });

    // Fresh nonce -> triggers once, then claims and blocks repeats
    expect(shouldTriggerForceReload({ storage, deviceId: 'tv-1', nonce: now + 1000, pageLoadedAtMs: now })).toEqual({
      reload: true,
      recordOnly: false,
    });
    expect(claimTvForceReload(storage, 'tv-1', now + 1000)).toBe(true);
    expect(shouldTriggerForceReload({ storage, deviceId: 'tv-1', nonce: now + 1000, pageLoadedAtMs: now })).toEqual({
      reload: false,
      recordOnly: false,
    });
    expect(claimTvForceReload(storage, 'tv-1', now + 1000)).toBe(false);

    // Newer nonce -> triggers and claims once again
    expect(shouldTriggerForceReload({ storage, deviceId: 'tv-1', nonce: now + 2000, pageLoadedAtMs: now, lastSeenNonce: String(now + 1000) })).toEqual({
      reload: true,
      recordOnly: false,
    });
    expect(claimTvForceReload(storage, 'tv-1', now + 2000)).toBe(true);
    expect(claimTvForceReload(storage, 'tv-1', now + 2000)).toBe(false);

    // Fail-closed when storage throws so a broken browser never reload-loops
    const brokenStorage = {
      getItem: () => { throw new Error('QuotaExceeded'); },
      setItem: () => { throw new Error('QuotaExceeded'); },
    };
    expect(claimTvForceReload(brokenStorage, 'tv-1', now + 3000)).toBe(false);
  });

  it('heartbeat handler persists telemetry and config handler writes force_reload_nonce, orientation, audio prefs', async () => {
    resetCmdg({
      commander_staff: [OWNER],
      commander_table_displays: [{
        id: 'row-1',
        device_id: 'tv-rail',
        device_name: 'Rail TV',
        device_type: 'tv',
        venue_id: 12,
        display_mode: 'waitlist',
        rotation_screens: [],
        rotation_interval: 30,
        config: { custom_key: 'keep-me' },
      }],
    });

    const hb = await call(deviceHeartbeatHandler, {
      method: 'POST',
      query: { deviceId: 'tv-rail' },
      headers: await staffHeader(OWNER),
      body: {
        status: 'online',
        app_version: 'build-v9',
        viewport: '1080x1920',
        orientation: 'portrait',
      },
    });
    expect(hb.statusCode).toBe(200);
    const afterHb = harness.db.tables.commander_table_displays[0];
    expect(afterHb.config.custom_key).toBe('keep-me');
    expect(afterHb.config.telemetry.app_version).toBe('build-v9');
    expect(afterHb.config.telemetry.viewport).toBe('1080x1920');
    expect(afterHb.config.telemetry.orientation).toBe('portrait');

    const patch = await call(deviceConfigHandler, {
      method: 'PATCH',
      query: { deviceId: 'tv-rail' },
      headers: await staffHeader(OWNER),
      body: {
        force_reload: true,
        orientation: 'portrait',
        audio_chimes: true,
        voice_callouts: true,
      },
    });
    expect(patch.statusCode).toBe(200);
    const updated = patch.body.data.display;
    expect(updated.config.custom_key).toBe('keep-me');
    expect(updated.config.orientation).toBe('portrait');
    expect(updated.config.audio_chimes).toBe(true);
    expect(updated.config.voice_callouts).toBe(true);
    expect(typeof updated.config.force_reload_nonce).toBe('number');
    expect(updated.config.force_reload_nonce).toBeGreaterThan(0);
  });
});

describe('3. Sticky Emergency Room Notice Precedence & API Lifecycle', () => {
  it('places Emergency z-index strictly above Takeover and Dim overlays', () => {
    expect(TV_EMERGENCY_Z_INDEX).toBeGreaterThan(TV_TAKEOVER_Z_INDEX);
    expect(TV_TAKEOVER_Z_INDEX).toBeGreaterThan(TV_DIM_Z_INDEX);

    const activeEmergency = { id: 'em-1', headline: 'Severe Weather Alert', expires_at: new Date(Date.now() + 3600_000).toISOString() };
    const expiredEmergency = { id: 'em-old', headline: 'Old Alert', expires_at: new Date(Date.now() - 1000).toISOString() };
    expect(isEmergencyNoticeActive(activeEmergency)).toBe(true);
    expect(isEmergencyNoticeActive(expiredEmergency)).toBe(false);

    const activeTakeover = { id: 'tk-1', headline: 'Promo Alert', expires_at: new Date(Date.now() + 300_000).toISOString() };
    expect(resolveTvOverlayLayer({ emergency: activeEmergency, takeover: activeTakeover, dimmed: true }).layer).toBe('emergency');
    expect(resolveTvOverlayLayer({ emergency: null, takeover: activeTakeover, dimmed: true }).layer).toBe('takeover');
    expect(resolveTvOverlayLayer({ emergency: null, takeover: null, dimmed: true }).layer).toBe('dim');
    expect(resolveTvOverlayLayer({ emergency: null, takeover: null, dimmed: false }).layer).toBe('board');
  });

  it('POST priority=emergency persists 24h sticky notice, normal clear preserves it, DELETE ?emergency=1 clears it', async () => {
    resetCmdg({
      commander_staff: [OWNER, FLOOR],
      commander_venue_settings: [{ id: 'vs-1', venue_id: 12, desk_customization: {} }],
      commander_table_displays: [],
    });

    const postEmergency = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: 12,
        priority: 'emergency',
        headline: 'Tornado Warning - Move To Hallway',
        message: 'Pause All Tables And Follow Floor Staff.',
      },
    });
    expect(postEmergency.statusCode).toBe(200);
    expect(postEmergency.body.data.active_emergency.priority).toBe('emergency');
    expect(postEmergency.body.data.active_emergency.duration_seconds).toBe(86400);

    // Normal clear must NOT clear sticky emergency notice
    const clearNormal = await call(takeoverHandler, {
      method: 'POST',
      headers: await staffHeader(OWNER),
      body: { venue_id: 12, action: 'clear' },
    });
    expect(clearNormal.statusCode).toBe(200);

    const getStillActive = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(FLOOR),
    });
    expect(getStillActive.statusCode).toBe(200);
    expect(getStillActive.body.data.active_emergency?.headline).toBe('Tornado Warning - Move To Hallway');

    // Explicit DELETE ?emergency=1 clears it
    const delEmergency = await call(takeoverHandler, {
      method: 'DELETE',
      query: { venue_id: '12', emergency: '1' },
      headers: await staffHeader(OWNER),
    });
    expect(delEmergency.statusCode).toBe(200);
    expect(delEmergency.body.data.active_emergency).toBeNull();

    const getCleared = await call(takeoverHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(FLOOR),
    });
    expect(getCleared.body.data.active_emergency).toBeNull();
  });
});

describe('4. Portrait 9:16 Orientation Helper', () => {
  it('resolves query override over device config and defaults to landscape', () => {
    expect(normalizeTvOrientation('PORTRAIT')).toBe('portrait');
    expect(normalizeTvOrientation('bogus')).toBe('landscape');
    expect(resolveTvOrientation('portrait', { config: { orientation: 'landscape' } })).toBe('portrait');
    expect(resolveTvOrientation('', { config: { orientation: 'portrait' } })).toBe('portrait');
    expect(resolveTvOrientation('', { config: {} })).toBe('landscape');
  });
});

describe('5. Custom Venue Flyer & Sponsor Ad Slides', () => {
  it('validates image URLs and 300KB data URL limit, and filters active in-date slides', () => {
    expect(validateSlideImageUrl('https://cdn.example.com/flyer.png').ok).toBe(true);
    expect(validateSlideImageUrl('javascript:alert(1)').ok).toBe(false);
    expect(validateSlideImageUrl('data:image/svg+xml;base64,PHN2Zz4=').ok).toBe(false);

    const smallPng = `data:image/png;base64,${'A'.repeat(100)}`;
    expect(validateSlideImageUrl(smallPng).ok).toBe(true);
    expect(estimateDataUrlBytes(smallPng)).toBeLessThan(MAX_SLIDE_DATA_URL_BYTES);

    const hugePng = `data:image/png;base64,${'A'.repeat(450000)}`;
    expect(validateSlideImageUrl(hugePng).ok).toBe(false);

    const cleaned = sanitizeDisplaySlides([
      { id: 's1', title: 'Steak Night', subtitle: '$19 Prime Rib', category: 'food_drink', start_date: '2026-12-01', end_date: '2026-12-31', duration_seconds: 12, active: true },
      { id: 's2', title: 'Expired Event', start_date: '2026-11-01', end_date: '2026-11-30', active: true },
      { id: 's3', title: 'Paused Sponsor', start_date: '2026-12-01', end_date: '2026-12-31', active: false },
      { id: 's4', title: 'Future Series', start_date: '2027-01-01', end_date: '2027-01-15', active: true },
    ]);
    expect(cleaned.ok).toBe(true);
    const active = filterActiveSlides(cleaned.slides, new Date('2026-12-12T18:00:00Z'));
    expect(active.map((s) => s.id)).toEqual(['s1']);
  });

  it('retains approved video and transitions, refusing broken windows and ambiguous slide IDs', () => {
    const ad = { id: 'video-1', title: 'Club Tour', transition: 'fade', video_url: 'https://smarter.poker/media/club.mp4' };
    expect(sanitizeDisplaySlides([ad]).slides[0]).toMatchObject(ad);
    for (const change of [{ start_date: '2026-02-30' }, { id: 'constructor' }, { id: 'a'.repeat(65) }, { video_url: 'https://fake.smarter.poker/a.mp4' },
      { video_url: 'javascript:alert(1)' }, { transition: 'unknown' }, { schedule_mode: 'bad' }]) {
      expect(sanitizeDisplaySlides([{ ...ad, ...change }]).ok).toBe(false);
    }
    expect(sanitizeDisplaySlides([ad, ad]).ok).toBe(false);
  });

  it('preserves impression counters across edits and rejects stale slide replacements', async () => {
    resetCmdg({ commander_staff: [OWNER], commander_venue_settings: [{
      id: 'vs-1', venue_id: 12, updated_at: new Date().toISOString(),
      desk_customization: { display_slides: [{ id: 'a', title: 'First', impressions: 8 }] },
    }] });
    const headers = await staffHeader(OWNER);
    const get = await call(slidesHandler, { method: 'GET', query: { venue_id: '12' }, headers });
    const revision = get.body.data.revision;
    expect(revision).toMatch(/^[a-f0-9]{64}$/);
    const put = () => call(slidesHandler, { method: 'PUT', headers, body: {
      venue_id: 12, revision, slides: [{ id: 'a', title: 'Edited', impressions: 0 }],
    } });
    const saved = await put();
    expect(saved.statusCode).toBe(200);
    expect(saved.body.data.slides[0].impressions).toBe(8);
    expect((await put()).statusCode).toBe(409);
    const blind = await call(slidesHandler, { method: 'PUT', headers, body: { venue_id: 12, slides: [] } });
    expect(blind.statusCode).toBe(409);
  });

  it('round-trips a full-budget video through the venue library and TV takeover feed', async () => {
    resetCmdg({
      commander_staff: [OWNER],
      commander_venue_settings: [{ id: 'vs-1', venue_id: 12, desk_customization: {} }],
    });
    const headers = await staffHeader(OWNER);
    const bytes = Buffer.alloc(300 * 1024);
    bytes.write('ftypisom', 4);
    const clip = { id: 'clip', title: 'Club', video_url: 'data:video/mp4;base64,' + bytes.toString('base64'), transition: 'fade' };
    const put = await call(slidesHandler, { method: 'PUT', headers, body: { venue_id: 12, slides: [clip] } });
    expect(put.statusCode).toBe(200);
    const read = { method: 'GET', query: { venue_id: '12' }, headers };
    const library = await call(slidesHandler, read);
    expect(library.body.data.slides[0]).toMatchObject(clip);
    const feed = await call(takeoverHandler, read);
    expect(feed.body.data.display_slides[0]).toMatchObject(clip);
    const cleared = await call(slidesHandler, { method: 'PUT', headers, body: {
      venue_id: 12, revision: library.body.data.revision, slides: [],
    } });
    expect(cleared.statusCode).toBe(200);
    expect((await call(takeoverHandler, read)).body.data.display_slides).toEqual([]);
  });

  it('PUT and GET /api/displays/slides persists validated slides in venue desk settings', async () => {
    resetCmdg({
      commander_staff: [OWNER],
      commander_venue_settings: [{ id: 'vs-1', venue_id: 12, desk_customization: {} }],
    });

    const put = await call(slidesHandler, {
      method: 'PUT',
      headers: await staffHeader(OWNER),
      body: {
        venue_id: 12,
        slides: [{
          id: 'flyer-1',
          title: 'Sunday $10K Deepstack',
          subtitle: 'Cards Fly At 1 PM',
          category: 'flyer',
          duration_seconds: 14,
          active: true,
        }],
      },
    });
    expect(put.statusCode).toBe(200);
    expect(put.body.data.slides).toHaveLength(1);
    expect(put.body.data.slides[0].title).toBe('Sunday $10K Deepstack');

    const get = await call(slidesHandler, {
      method: 'GET',
      query: { venue_id: '12' },
      headers: await staffHeader(OWNER),
    });
    expect(get.statusCode).toBe(200);
    expect(get.body.data.slides).toHaveLength(1);
  });
});

describe('6. Opt-In Per-TV Audio Chimes & Voice Callouts', () => {
  it('defaults both flags off and degrades safely without throwing in non-browser runtimes', () => {
    expect(getTvAudioPrefs(null)).toEqual({ audioChimes: false, voiceCallouts: false });
    expect(getTvAudioPrefs({ config: { audio_chimes: true } })).toEqual({ audioChimes: true, voiceCallouts: false });
    expect(playTvChime('high_hand')).toBe(false);
    expect(speakTvCallout('New High Hand')).toBe(false);
    expect(buildTvCalloutText('high_hand', { hand: 'Quad Aces', tableNumber: 4 })).toContain('Quad Aces');
    expect(buildTvCalloutText('table_break', { tableNumber: 7 })).toContain('Table 7');
    expect(triggerTvAudioAlert('high_hand', {}, { config: { audio_chimes: false, voice_callouts: false } })).toEqual({
      chimed: false,
      spoken: false,
    });
  });
});

describe('7. Waitlist #SmarterDesign Default vs Saved Custom Theme', () => {
  it('defaults rooms with no saved colors to #SmarterDesign Standard while preserving explicit room colors', () => {
    expect(hasSavedWaitlistColors({})).toBe(false);
    const defaultResolved = resolveWaitlistThemeColors({});
    expect(defaultResolved.isDefault).toBe(true);
    expect(defaultResolved).toMatchObject(SMARTERDESIGN_WAITLIST_PALETTE);

    const customInput = { headerColor: '#0C55C0', accentColor: '#1054AE', bgColor: '#0A1829' };
    expect(hasSavedWaitlistColors(customInput)).toBe(true);
    const customResolved = resolveWaitlistThemeColors(customInput);
    expect(customResolved.isDefault).toBe(false);
    expect(customResolved.headerColor).toBe('#0C55C0');
    expect(customResolved.accentColor).toBe('#1054AE');
    expect(customResolved.bgColor).toBe('#0A1829');

    // Legacy baby blues normalize to Add Player royal blue (#1054AE)
    const legacyBabyBlue = resolveWaitlistThemeColors({ headerColor: '#3A8FC0', accentColor: '#22D3EE', bgColor: '#0A1829' });
    expect(legacyBabyBlue.headerColor).toBe('#1054AE');
    expect(legacyBabyBlue.accentColor).toBe('#1054AE');
  });
});

describe('8. Public Live Board Embed Widget & Zero-PII Feed', () => {
  it('generates embed URL, iframe snippet, public promo link, and zero-PII jackpot/high-hand payload', () => {
    const embedUrl = buildDisplayEmbedUrl('https://commander.smarter.poker', 12, { theme: 'dark' });
    expect(embedUrl).toBe('https://commander.smarter.poker/commander/displays/embed?venue=12&theme=dark');
    const snippet = buildDisplayEmbedSnippet('https://commander.smarter.poker', 12, { theme: 'dark' });
    expect(snippet).toContain('<iframe');
    expect(snippet).toContain('venue=12&theme=dark');
    expect(buildPublicPromoUrl('https://commander.smarter.poker', 12)).toBe(
      'https://commander.smarter.poker/commander/displays/embed?venue=12&theme=dark'
    );

    const payload = sanitizePublicEmbedPayload({
      venue: { id: 12, name: 'Riverside Card Room' },
      games: [{ id: 'g1', game_type: 'NLH', stakes: '1/2', current_players: 8, max_players: 9, status: 'running' }],
      waitlist: [{ game_type: 'NLH', stakes: '1/2' }],
      tournaments: [],
      jackpots: [{ id: 'j1', name: 'Bad Beat Jackpot', current_amount: 55000, status: 'active' }],
      highHands: [{
        id: 'hh1',
        hand_rank: 8,
        notes: 'Quad Kings',
        cards: ['Ks', 'Kh', 'Kd', 'Kc', 'As'],
        prize_amount: 500,
        table_number: 3,
        player_name: 'DO NOT LEAK',
        created_at: '2026-12-12T04:00:00Z',
      }],
      highHandIntervalMinutes: 60,
      updatedAt: '2026-12-12T04:15:00Z',
    });
    expect(payload.jackpots).toHaveLength(1);
    expect(payload.jackpots[0].current_amount).toBe(55000);
    expect(payload.high_hand.hand_label).toBe('Quad Kings');
    expect(payload.high_hand.next_reset_at).toBe('2026-12-12T05:00:00.000Z');
    expect(JSON.stringify(payload)).not.toContain('DO NOT LEAK');
  });
});

describe('9. Streaming Refactor & Honest OBS Bridge', () => {
  it('keeps pages/commander/streaming.js well under 700 lines and validates OBS bridge config', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/streaming.js'), 'utf8');
    const lineCount = src.split('\n').length;
    expect(lineCount).toBeLessThan(700);
    expect(src).toContain('ObsBridgePanel');

    const bridgeSrc = readFileSync(join(ROOT, 'src/components/commander/streaming/ObsBridgePanel.jsx'), 'utf8');
    expect(bridgeSrc).toContain('External Encoder (OBS / vMix)');
    expect(bridgeSrc).toContain('Push Feature Table Overlay To TV');
    expect(bridgeSrc).not.toMatch(/Total Viewers|viewer_count/i);

    expect(validateObsWsUrl('').ok).toBe(true);
    expect(validateObsWsUrl('ws://192.168.1.50:4455').ok).toBe(true);
    expect(validateObsWsUrl('wss://studio.club.local:4455').ok).toBe(true);
    expect(validateObsWsUrl('http://not-a-ws.local').ok).toBe(false);

    const merged = mergeOverlayConfig({ obs_ws_url: 'ws://10.0.0.5:4455', overlay_theme: 'high_contrast_tv' });
    expect(merged.obsWsUrl).toBe('ws://10.0.0.5:4455');
    expect(merged.overlayTheme).toBe('high_contrast_tv');
    expect(buildTournamentStreamOverlayPath({ tournamentId: 't-1', venueId: 12, bg: 'chroma', position: 'top' })).toBe(
      '/commander/displays/stream-overlay?tournamentId=t-1&venueId=12&bg=chroma&position=top'
    );
  });
});
