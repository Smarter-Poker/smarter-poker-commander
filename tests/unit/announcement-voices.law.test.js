import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ANNOUNCER_VOICES,
  ANNOUNCEMENT_CLIPS,
  DEFAULT_ANNOUNCER_VOICE,
  ANNOUNCER_VOICE_STORAGE_KEY,
  PAUSE_REASON_PRESETS,
  normalizeAnnouncerVoice,
  getAnnouncerVoiceMeta,
  getNextAnnouncerVoice,
  getSelectedAnnouncerVoice,
  hasSavedLocalAnnouncerVoice,
  setSelectedAnnouncerVoice,
  getAnnouncementClipUrl,
  matchAnnouncementClip,
  playAnnouncementClip,
  stopAnnouncementClip,
  preloadAnnouncerVoice,
  getAudioUnlockState,
  armRoomAudio,
  getLastAnnouncementPlayedAt,
  resetAnnouncementDedupe,
  sanitizePauseReason,
  buildBlindAnnouncementClips,
} from '../../src/lib/commander/announcementVoices.js';
import { announceCustom, announceSeatReady, setPaEnabled } from '../../src/lib/commander/paAnnouncer.js';
import { sanitizeTvChimeProfiles, sanitizeTvTelemetry } from '../../src/lib/commander/displayPrefs.js';
import { resolveTvVoicePolicy, isTvSecondaryAudioMuted } from '../../src/lib/commander/tvAudio.js';

const ROOT = process.cwd();

describe('Pre-Recorded Human Announcer Voices (Gideon, Helena, Fraser)', () => {
  it('defines 3 distinct voices and bundles all 42 normalized MP3 clips on disk', () => {
    expect(ANNOUNCER_VOICES.map((v) => v.id)).toEqual(['gideon', 'helena', 'fraser']);
    const clipKeys = Object.keys(ANNOUNCEMENT_CLIPS);
    expect(clipKeys.length).toBe(14);

    for (const voice of ANNOUNCER_VOICES) {
      for (const clipKey of clipKeys) {
        const filePath = join(ROOT, 'public', 'audio', 'announcements', voice.id, `${clipKey}.mp3`);
        expect(existsSync(filePath), `Missing audio clip: ${filePath}`).toBe(true);
        const size = statSync(filePath).size;
        expect(size, `Audio clip too small (${size} bytes): ${filePath}`).toBeGreaterThan(4000);
      }
    }
  });

  it('normalizes voice IDs, cycles cleanly, and prefixes asset URLs', () => {
    expect(normalizeAnnouncerVoice('HELENA')).toBe('helena');
    expect(normalizeAnnouncerVoice('unknown-voice')).toBe(DEFAULT_ANNOUNCER_VOICE);
    expect(getAnnouncerVoiceMeta('fraser').label).toBe('Fraser');

    expect(getNextAnnouncerVoice('gideon')).toBe('helena');
    expect(getNextAnnouncerVoice('helena')).toBe('fraser');
    expect(getNextAnnouncerVoice('fraser')).toBe('gideon');

    expect(getAnnouncementClipUrl('helena', 'level_up')).toBe('/audio/announcements/helena/level_up.mp3');
    expect(getAnnouncementClipUrl('helena', 'nonexistent_clip')).toBeNull();
  });

  it('matches all 14 standard tournament & room announcement phrases while leaving personalized calls for TTS', () => {
    expect(matchAnnouncementClip('level_up')).toBe('level_up');
    expect(matchAnnouncementClip('Attention Players, Welcome To The Tournament. Shuffle Up And Deal.')).toBe('tournament_starting');
    expect(matchAnnouncementClip('Level 4. Blinds Are Now 300 And 600.')).toBe('level_up');
    expect(matchAnnouncementClip('One Minute Remaining In The Current Level.')).toBe('one_minute_warning');
    expect(matchAnnouncementClip('Attention Players, The Tournament Clock Is Now Paused.')).toBe('clock_paused');
    expect(matchAnnouncementClip('Attention Players, The Tournament Clock Has Resumed.')).toBe('clock_resumed');
    expect(matchAnnouncementClip('Break Time. 15 Minute Break.')).toBe('break_started');
    expect(matchAnnouncementClip('Break Ending, Two Minutes')).toBe('break_ending');
    expect(matchAnnouncementClip('One Minute Remaining In Break. Players Please Take Your Seats.')).toBe('break_one_minute');
    expect(matchAnnouncementClip('Registration Is Closing. This Is The Last Call To Enter Or Re-Enter.')).toBe('registration_closing');
    expect(matchAnnouncementClip('Color Up In Progress. Please Stack Your Chips For The Race.')).toBe('color_up');
    expect(matchAnnouncementClip('Attention Players, We Are Now Hand For Hand.')).toBe('hand_for_hand');
    expect(matchAnnouncementClip('Final Table. Players Please Take Your Assigned Seats.')).toBe('final_table');
    expect(matchAnnouncementClip('Deal Three More Hands.')).toBe('last_hand');
    expect(matchAnnouncementClip('Attention Poker Players. Club Commander Room Paging Is Online.')).toBe('seats_open');

    // Personalized player seat calls and arbitrary custom text stay on SpeechSynthesis
    expect(matchAnnouncementClip('Daniel Negreanu, Your Seat Is Ready At Table 7 For NLH 5/10.')).toBeNull();
    expect(matchAnnouncementClip('Floor To Table 3')).toBeNull();
  });

  describe('Browser playback & paAnnouncer integration', () => {
    let store;
    let playedUrls;
    let spokenTexts;

    beforeEach(() => {
      store = new Map();
      playedUrls = [];
      spokenTexts = [];

      class FakeAudio {
        constructor() {
          this.src = '';
          this.volume = 1;
          this.currentTime = 0;
          this.onerror = null;
        }
        pause() {}
        play() {
          playedUrls.push(this.src);
          return Promise.resolve();
        }
      }

      class FakeUtterance {
        constructor(text) { this.text = text; }
      }

      globalThis.window = {
        Audio: FakeAudio,
        SpeechSynthesisUtterance: FakeUtterance,
        speechSynthesis: {
          cancel: vi.fn(),
          speak: (u) => { spokenTexts.push(u.text); },
        },
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => { store.set(k, String(v)); },
        },
        dispatchEvent: vi.fn(),
      };
      globalThis.CustomEvent = class CustomEvent {
        constructor(type, init) { this.type = type; this.detail = init?.detail; }
      };
      stopAnnouncementClip();
    });

    it('persists selected announcer voice in localStorage and plays pre-recorded MP3 clips', () => {
      expect(getSelectedAnnouncerVoice()).toBe('gideon');
      expect(setSelectedAnnouncerVoice('helena')).toBe('helena');
      expect(store.get(ANNOUNCER_VOICE_STORAGE_KEY)).toBe('helena');
      expect(getSelectedAnnouncerVoice()).toBe('helena');

      const played = playAnnouncementClip('break_started');
      expect(played).toBe(true);
      expect(playedUrls).toEqual(['/audio/announcements/helena/break_started.mp3']);
    });

    it('plays pre-recorded human voice in announceCustom for standard announcements and keeps TTS for personalized calls', () => {
      setPaEnabled(true);
      setSelectedAnnouncerVoice('fraser');

      const okClip = announceCustom('Level 5. Blinds Are Now 500 And 1000.', { force: true, playChime: false });
      expect(okClip).toBe(true);
      expect(playedUrls).toEqual(['/audio/announcements/fraser/level_up.mp3']);
      expect(spokenTexts).toHaveLength(0);

      const okSeat = announceSeatReady({ playerName: 'Phil Ivey', tableNumber: 2, gameLabel: 'NLH', stakes: '2/5' }, { playChime: false });
      expect(okSeat).toBe(true);
      expect(spokenTexts).toHaveLength(1);
      expect(spokenTexts[0]).toContain('Phil Ivey');
    });

    it('deduplicates rapid repeated announcements via dedupeKey and sequences delayed chime pre-roll', async () => {
      vi.useFakeTimers();
      try {
        resetAnnouncementDedupe();
        setSelectedAnnouncerVoice('gideon');

        // First call with dedupeKey plays; duplicate inside dedupeMs window is suppressed
        expect(playAnnouncementClip('level_up', { dedupeKey: 'lvl-5', dedupeMs: 4000 })).toBe(true);
        expect(playAnnouncementClip('level_up', { dedupeKey: 'lvl-5', dedupeMs: 4000 })).toBe(false);
        expect(playedUrls).toEqual(['/audio/announcements/gideon/level_up.mp3']);

        // Delayed chime pre-roll cancels superseded clip when a newer clip arrives
        expect(playAnnouncementClip('one_minute_warning', { delayMs: 350 })).toBe(true);
        expect(playAnnouncementClip('break_started', { delayMs: 350 })).toBe(true);
        expect(playedUrls).toHaveLength(1);

        vi.advanceTimersByTime(360);
        expect(playedUrls).toEqual([
          '/audio/announcements/gideon/level_up.mp3',
          '/audio/announcements/gideon/break_started.mp3',
        ]);
        expect(getLastAnnouncementPlayedAt()).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('detects autoplay lock on NotAllowedError and unlocks on armRoomAudio or Fire TV kiosk', async () => {
      resetAnnouncementDedupe();
      class LockedAudio {
        constructor() { this.src = ''; this.volume = 1; this.currentTime = 0; }
        pause() {}
        play() {
          const err = new Error('Playback blocked by autoplay policy');
          err.name = 'NotAllowedError';
          return Promise.reject(err);
        }
      }
      globalThis.window.Audio = LockedAudio;

      playAnnouncementClip('clock_paused');
      await Promise.resolve();
      await Promise.resolve();
      expect(getAudioUnlockState()).toBe('locked');

      // Fire TV native kiosk reports armed immediately
      globalThis.window.__COMMANDER_NATIVE_TV_KIOSK__ = true;
      expect(getAudioUnlockState()).toBe('armed');
      delete globalThis.window.__COMMANDER_NATIVE_TV_KIOSK__;

      // Arming audio with a playable Audio implementation unlocks speakers
      resetAnnouncementDedupe();
      class PlayableAudio {
        constructor() { this.src = ''; this.volume = 1; this.muted = false; this.currentTime = 0; }
        pause() {}
        play() { return Promise.resolve(); }
      }
      globalThis.window.Audio = PlayableAudio;
      const armed = armRoomAudio('gideon');
      expect(armed).toBe(true);
      expect(getAudioUnlockState()).toBe('armed');
    });

    it('preloads voice pack clips via Cache Storage and Blob URLs when available', async () => {
      const cacheMap = new Map();
      globalThis.window.caches = {
        open: async () => ({
          match: async (url) => cacheMap.get(url) || null,
          put: async (url, resp) => { cacheMap.set(url, resp); },
        }),
      };
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        clone() { return this; },
        blob: async () => new Blob(['fake-mp3'], { type: 'audio/mpeg' }),
      }));
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake-voice-clip');
      globalThis.URL.revokeObjectURL = vi.fn();

      const result = await preloadAnnouncerVoice('helena');
      expect(result.cached).toBe(14);
      expect(result.total).toBe(14);
      expect(cacheMap.size).toBe(14);
    });
  });

  it('sanitizes pause reasons, exposes presets, voice policy, primary PA mute, and live audio telemetry', () => {
    expect(PAUSE_REASON_PRESETS).toEqual(['Floor Ruling', 'Chip Color-Up', 'Table Redraw', 'Dealer Change']);
    expect(sanitizePauseReason('   Floor   Ruling   ')).toBe('Floor Ruling');
    expect(sanitizePauseReason('')).toBeNull();
    expect(buildBlindAnnouncementClips({ is_break: false })).toEqual(['level_up']);
    expect(buildBlindAnnouncementClips({ is_break: true })).toEqual(['break_started']);

    const profiles = sanitizeTvChimeProfiles({
      voice_volume: 0.65,
      quiet_hours: { enabled: true, start: '00:00', end: '23:59', mute_voice: true },
    });
    expect(profiles.voice_volume).toBe(0.65);
    expect(profiles.quiet_hours.mute_voice).toBe(true);

    // Primary PA leader election mutes secondary TVs
    expect(isTvSecondaryAudioMuted({ primary_audio_only: true, primary_audio: false })).toBe(true);
    expect(isTvSecondaryAudioMuted({ primary_audio_only: true, primary_audio: true })).toBe(false);

    const secondaryPolicy = resolveTvVoicePolicy({ primary_audio_only: true, primary_audio: false });
    expect(secondaryPolicy.allowed).toBe(false);
    expect(secondaryPolicy.secondaryMuted).toBe(true);

    const primaryPolicy = resolveTvVoicePolicy({
      primary_audio_only: true,
      primary_audio: true,
      audio_profile: { voice_volume: 0.72, quiet_hours: { enabled: false, mute_voice: false } },
    });
    expect(primaryPolicy.allowed).toBe(true);
    expect(primaryPolicy.volume).toBe(0.72);
    expect(primaryPolicy.secondaryMuted).toBe(false);

    const telemetry = sanitizeTvTelemetry({
      audio_unlocked: true,
      voice_pa_enabled: true,
      announcer_voice: 'helena',
      last_announcement_at: '2026-12-13T16:30:00.000Z',
    });
    expect(telemetry.audio_unlocked).toBe(true);
    expect(telemetry.voice_pa_enabled).toBe(true);
    expect(telemetry.announcer_voice).toBe('helena');
    expect(telemetry.last_announcement_at).toBe('2026-12-13T16:30:00.000Z');
  });

  it('wires announcer_voice, pause reasons, auto-pause guardrails, audio policy, and telemetry across Commander', () => {
    const clockApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/clock.js'), 'utf8');
    expect(clockApi).toContain("'announcer_voice'");
    expect(clockApi).toContain("'pause_reason'");
    expect(clockApi).toContain("'pause_history'");
    expect(clockApi).toContain("case 'set_pause_reason':");
    expect(clockApi).toContain('auto_pause_rules');

    const settingsApi = readFileSync(join(ROOT, 'pages/api/settings.js'), 'utf8');
    expect(settingsApi).toContain('default_announcer_voice');
    expect(settingsApi).toContain('auto_pause_rules');

    const settingsPage = readFileSync(join(ROOT, 'pages/commander/settings.js'), 'utf8');
    expect(settingsPage).toContain('AnnouncerClockSettingsPanel');

    const settingsPanel = readFileSync(join(ROOT, 'src/components/commander/settings/AnnouncerClockSettingsPanel.jsx'), 'utf8');
    expect(settingsPanel).toContain('default_announcer_voice');
    expect(settingsPanel).toContain('on_final_table');
    expect(settingsPanel).toContain('on_final_level_end');
    expect(settingsPanel).toContain('on_emergency');

    const takeoverApi = readFileSync(join(ROOT, 'pages/api/displays/takeover.js'), 'utf8');
    expect(takeoverApi).toContain('auto_pause_rules?.on_emergency');
    expect(takeoverApi).toContain('auto_paused_tournaments');

    const clockBoard = readFileSync(join(ROOT, 'src/components/commander/displays/TournamentClockBoard.jsx'), 'utf8');
    expect(clockBoard).toContain('statusDetail');
    expect(clockBoard).toContain('data-clock-pause-reason');

    const clockSetup = readFileSync(join(ROOT, 'pages/commander/clock-setup.js'), 'utf8');
    expect(clockSetup).toContain('clock-setup-announcer-voice');
    expect(clockSetup).toContain('previewAnnouncerVoice');
    expect(clockSetup).toContain('announcer_voice');

    const tdClock = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/clock.js'), 'utf8');
    expect(tdClock).toContain('ANNOUNCER_VOICES');
    expect(tdClock).toContain('previewAnnouncerVoice');
    expect(tdClock).toContain("clipKey: 'clock_paused'");
    expect(tdClock).toContain("clipKey: 'clock_resumed'");
    expect(tdClock).toContain('PAUSE_REASON_PRESETS');
    expect(tdClock).toContain('set_pause_reason');
    expect(tdClock).toContain('preloadAnnouncerVoice');
    expect(tdClock).toContain('armRoomAudio');
    expect(tdClock).toContain('Also Announce Over Room PA');

    const tdIndex = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/index.js'), 'utf8');
    expect(tdIndex).toContain('pausedElapsedSeconds');
    expect(tdIndex).toContain('Undo Pause');
    expect(tdIndex).toContain('default_announcer_voice');

    const reportsApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/reports.js'), 'utf8');
    expect(reportsApi).toContain('pause_history');
    expect(reportsApi).toContain('total_paused_ms');

    const tdReports = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/reports.js'), 'utf8');
    expect(tdReports).toContain('Clock Pause History');
    expect(tdReports).toContain('pause_history');

    const clockDisplay = readFileSync(join(ROOT, 'pages/commander/tournaments/[id]/clock-display.js'), 'utf8');
    expect(clockDisplay).toContain('getNextAnnouncerVoice');
    expect(clockDisplay).toContain('previewAnnouncerVoice');
    expect(clockDisplay).toContain('resolveTvVoicePolicy');
    expect(clockDisplay).toContain('preloadAnnouncerVoice');
    expect(clockDisplay).toContain('AUDIO_LOCK_EVENT');
    expect(clockDisplay).toContain('Tap To Arm Speakers');
    expect(clockDisplay).toContain("clipKey: 'level_up'");
    expect(clockDisplay).toContain("clipKey: 'break_started'");

    const audioEditor = readFileSync(join(ROOT, 'src/components/commander/displays/TvAudioProfileEditor.jsx'), 'utf8');
    expect(audioEditor).toContain('Voice PA Volume');
    expect(audioEditor).toContain('mute_voice');

    const tvWall = readFileSync(join(ROOT, 'src/components/commander/displays/TvWallGridOverview.jsx'), 'utf8');
    expect(tvWall).toContain('Primary PA');
    expect(tvWall).toContain('Secondary Muted');
    expect(tvWall).toContain('Audio Locked');

    const deskPower = readFileSync(join(ROOT, 'src/components/commander/waitlist/DeskPowerPanel.jsx'), 'utf8');
    expect(deskPower).toContain('ANNOUNCER_VOICES');
    expect(deskPower).toContain("clipKey: 'seats_open'");
  });
});
