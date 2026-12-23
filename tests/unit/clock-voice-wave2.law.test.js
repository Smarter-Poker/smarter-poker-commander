import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

import {
  PA_EQ_PRESETS,
  PA_CHIME_PRESETS,
  normalizePaEqPreset,
  normalizePaChimePreset,
  normalizePaVolume,
  isAudioAutoplayBlocked,
  markAudioAutoplayBlocked,
  onAudioAutoplayBlockedChange,
} from '../../src/lib/commander/paAudioEnhancer.js';
import {
  PA_AUDIO_CACHE_NAME,
  precacheVoicePack,
  resolveCachedAudioUrl,
  getVoicePackCacheStatus,
} from '../../src/lib/commander/offlineAudioCache.js';
import {
  formatBlindAmountSpoken,
  buildBlindLevelSpeechPlan,
} from '../../src/lib/commander/blindSpeechStitcher.js';
import { buildStreamDeckProfile } from '../../src/lib/commander/streamDeckProfile.js';
import { evaluateRoomReadiness } from '../../src/lib/commander/roomReadinessCheck.js';
import {
  MAX_PA_SCHEDULE_ITEMS,
  sanitizePaSchedule,
  findDueScheduledAnnouncements,
} from '../../src/lib/commander/paScheduler.js';
import { CHIP_COLOR_MAP, describeNextColorUp } from '../../src/lib/commander/colorUpDisplay.js';

const ROOT = process.cwd();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

describe('Clock & Studio Voice Wave 2 Master Suite Laws', () => {
  it('validates room acoustics EQ, pre-announcement chime presets, volume clamping & autoplay state', () => {
    const eqIds = Array.isArray(PA_EQ_PRESETS) ? PA_EQ_PRESETS.map((p) => p.id) : Object.keys(PA_EQ_PRESETS);
    const chimeIds = Array.isArray(PA_CHIME_PRESETS) ? PA_CHIME_PRESETS.map((p) => p.id) : Object.keys(PA_CHIME_PRESETS);
    expect(eqIds).toEqual(expect.arrayContaining(['standard', 'crowded_room', 'large_hall']));
    expect(chimeIds).toEqual(expect.arrayContaining(['none', 'classic_chime', 'wsop_bell', 'soft_gong']));
    expect(normalizePaEqPreset('crowded_room')).toBe('crowded_room');
    expect(normalizePaEqPreset('bogus')).toBe('standard');
    expect(normalizePaChimePreset('wsop_bell')).toBe('wsop_bell');
    expect(normalizePaChimePreset('bogus')).toBe('none');
    expect(normalizePaVolume(150)).toBe(100);
    expect(normalizePaVolume(-10)).toBe(0);
    expect(normalizePaVolume(72)).toBe(72);

    const events = [];
    const unsub = onAudioAutoplayBlockedChange((v) => events.push(v));
    markAudioAutoplayBlocked(true);
    expect(isAudioAutoplayBlocked()).toBe(true);
    markAudioAutoplayBlocked(false);
    expect(isAudioAutoplayBlocked()).toBe(false);
    unsub();
    expect(events).toEqual([true, false]);
  });

  it('handles offline audio cache safely in SSR/Node without throwing', async () => {
    expect(PA_AUDIO_CACHE_NAME).toBe('commander-pa-audio-v2');
    const res = await precacheVoicePack('gideon', ['/audio/announcements/gideon/level_up.mp3?v=20261214v2']);
    expect(res.supported).toBe(false);
    const resolved = await resolveCachedAudioUrl('/audio/announcements/gideon/level_up.mp3');
    expect(resolved.url).toBe('/audio/announcements/gideon/level_up.mp3');
    expect(resolved.fromCache).toBe(false);
    const status = await getVoicePackCacheStatus('gideon', ['/a.mp3']);
    expect(status.totalCount).toBe(1);
  });

  it('builds bilingual studio + spoken dynamic blind level plans accurately', () => {
    expect(formatBlindAmountSpoken(25000)).toBe('25,000');
    const plan = buildBlindLevelSpeechPlan({
      level: 12,
      smallBlind: 1000,
      bigBlind: 2000,
      ante: 2000,
      isBigBlindAnte: true,
      voiceId: 'gideon',
      locale: 'en',
    });
    expect(plan.clipKey).toBe('level_up');
    expect(plan.spokenText).toContain('Level 12');
    expect(plan.spokenText).toContain('1,000');
    expect(plan.spokenText).toContain('2,000');
    expect(plan.spanishText).toContain('Nivel 12');
    expect(Array.isArray(plan.tokens)).toBe(true);
  });

  it('generates a complete 8-button Stream Deck / Companion profile with bearer token auth', () => {
    const profile = buildStreamDeckProfile({
      baseUrl: 'https://commander.smarter.poker',
      tournamentId: '80e53a2b-9e7e-48bc-a169-67dc73e5484a',
      tournamentName: '10PM Daily Deepstack',
      token: 'sd_test_token_123',
    });
    expect(profile.buttons.length).toBe(8);
    expect(profile.buttons.map((b) => b.label)).toEqual(
      expect.arrayContaining(['Pause Clock', 'Resume Clock', '+1 Minute', '-1 Minute', 'Next Level', 'Hand-For-Hand', 'Final Hands', 'Soundcheck'])
    );
    expect(profile.buttons[0].url).toBe('https://commander.smarter.poker/api/commander/tournaments/80e53a2b-9e7e-48bc-a169-67dc73e5484a/stream-deck');
    expect(profile.buttons[0].headers.Authorization).toBe('Bearer sd_test_token_123');
  });

  it('evaluates room readiness and flags audio-blocked primary PA TVs accurately', () => {
    const nowMs = Date.UTC(2026, 11, 15, 3, 0, 0);
    const freshHb = new Date(nowMs - 20_000).toISOString();
    const blocked = evaluateRoomReadiness({
      tournament: {
        id: 't1',
        blind_structure: [{ level: 1, duration: 20, small_blind: 100, big_blind: 200 }],
        payout_structure: [{ place: 1, percentage: 100 }],
      },
      displays: [
        { device_id: 'tv-1', device_name: 'Main Wall TV', is_online: true, last_heartbeat: freshHb, config: { primary_audio: true, audio_blocked: true, drift_ms: 42 } },
        { device_id: 'tv-2', device_name: 'Bar TV', is_online: true, last_heartbeat: freshHb, config: { primary_audio: false, drift_ms: 15 } },
      ],
      tablets: [],
      nowMs,
    });
    expect(blocked.ready).toBe(false);
    expect(blocked.paHealth.audioBlocked).toBe(true);
    expect(blocked.paHealth.maxDriftMs).toBe(42);
    expect(blocked.checks.find((c) => c.id === 'primary_pa_tv')?.status).not.toBe('pass');

    const healthy = evaluateRoomReadiness({
      tournament: {
        id: 't1',
        blind_structure: [{ level: 1, duration: 20, small_blind: 100, big_blind: 200 }],
        payout_structure: [{ place: 1, percentage: 100 }],
      },
      displays: [
        { device_id: 'tv-1', device_name: 'Main Wall TV', is_online: true, last_heartbeat: freshHb, config: { primary_audio: true, audio_blocked: false, drift_ms: 12 } },
        { device_id: 'tv-2', device_name: 'Bar TV', is_online: true, last_heartbeat: freshHb, config: { primary_audio: false, drift_ms: 8 } },
      ],
      tablets: [],
      nowMs,
    });
    expect(healthy.ready).toBe(true);
    expect(healthy.passCount).toBe(5);
  });

  it('sanitizes Room PA Scheduler entries and matches due local HH:MM once per day', () => {
    expect(MAX_PA_SCHEDULE_ITEMS).toBe(25);
    const cleaned = sanitizePaSchedule([
      { id: 'kitchen', label: 'Kitchen Last Call', time_hhmm: '21:30', message: 'Last call for kitchen orders', enabled: true },
      { id: 'bad', label: 'Invalid', time_hhmm: '99:99', message: 'Bad time', enabled: true },
      { id: 'disabled', label: 'Off', time_hhmm: '21:30', message: 'Disabled', enabled: false },
    ]);
    expect(cleaned.length).toBe(2);
    const fired = new Set();
    const nowDate = new Date(Date.UTC(2026, 11, 15, 21, 30, 0));
    const due1 = findDueScheduledAnnouncements(cleaned, nowDate, 'UTC', fired);
    expect(due1.length).toBe(1);
    expect(due1[0].id).toBe('kitchen');
    fired.add(due1[0].fireKey);
    const due2 = findDueScheduledAnnouncements(cleaned, nowDate, 'UTC', fired);
    expect(due2.length).toBe(0);
  });

  it('describes exact upcoming chip color-up denominations and hex colors', () => {
    expect(CHIP_COLOR_MAP[25].name).toBe('Green');
    const structure = [
      { level: 1, small_blind: 25, big_blind: 50, duration: 20 },
      { level: 2, small_blind: 50, big_blind: 100, duration: 20 },
      { is_break: true, duration: 10, label: 'Color Up 25 Chips' },
      { level: 3, small_blind: 100, big_blind: 200, duration: 20 },
    ];
    const info = describeNextColorUp(structure, 0);
    expect(info).not.toBeNull();
    expect(info.chipValue).toBe(25);
    expect(info.colorName).toBe('Green');
    expect(info.label).toContain('Green');
    expect(info.label).toContain('25');
  });

  it('pins all Wave 2 API and UI source wiring contracts', () => {
    const clockApi = read('pages/api/tournaments/[id]/clock.js');
    expect(clockApi).toContain('undo_last');
    expect(clockApi).toContain('last_clock_undo');
    expect(clockApi).toContain('clock_audit_log');
    expect(clockApi).toContain('describeNextColorUp');

    const pauseAllApi = read('pages/api/tournaments/pause-all.js');
    expect(pauseAllApi).toContain('pause_all');
    expect(pauseAllApi).toContain('resume_all');
    expect(pauseAllApi).toContain('sync_break');

    const readinessApi = read('pages/api/tournaments/[id]/readiness.js');
    expect(readinessApi).toContain('evaluateRoomReadiness');

    const breakAlertApi = read('pages/api/tournaments/[id]/break-alert.js');
    expect(breakAlertApi).toContain('commander_push_subscriptions');

    const tdClock = read('pages/commander/td/[tournamentId]/clock.js');
    expect(tdClock).toContain('TdWave2OperationsDrawer');
    expect(tdClock).toContain('td-undo-clock-btn');
    expect(tdClock).toContain('td-room-ops-btn');

    const clockDisplay = read('pages/commander/tournaments/[id]/clock-display.js');
    expect(clockDisplay).toContain('precacheVoicePack');
    expect(clockDisplay).toContain('TvAudioUnlockBanner');
    expect(clockDisplay).toContain('playDynamicBlindAnnouncement');
    expect(clockDisplay).toContain('findDueScheduledAnnouncements');

    const phone = read('pages/commander/tournaments/[id]/phone.js');
    expect(phone).toContain('phone-lang-toggle');
    expect(phone).toContain('registerBreakAlert');
    expect(read('src/lib/commander/breakAlertClient.js')).toContain('/break-alert');

    const streamOverlay = read('pages/commander/displays/stream-overlay.js');
    expect(streamOverlay).toContain('commander-obs-events');
    expect(streamOverlay).toContain('commander_obs_event');

    const tabletPanels = read('src/components/commander/tablets/TabletFleetPanels.jsx');
    expect(tabletPanels).toContain('shot-clock-tournament-paused-badge');
  });
});
