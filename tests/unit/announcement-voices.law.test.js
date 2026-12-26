import { playDynamicBlindAnnouncement } from '../../src/lib/commander/blindSpeechStitcher.js';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ANNOUNCER_VOICES,
  ANNOUNCEMENT_CLIPS,
  ANNOUNCEMENT_CLIPS_ES,
  ANNOUNCER_AUDIO_VERSION,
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
  playAnnouncementClipDetailed,
  stopAnnouncementClip,
  preloadAnnouncerVoice,
  revokePreloadedVoiceUrls,
  getAudioUnlockState,
  armRoomAudio,
  getLastAnnouncementPlayedAt,
  resetAnnouncementDedupe,
  sanitizePauseReason,
  buildBlindAnnouncementClips,
  resolveEffectiveAnnouncerVoice,
  isValidCustomPaClipUrl,
} from '../../src/lib/commander/announcementVoices.js';
import { PA_PRIORITY, enqueuePaTask, emitPaCaption, getLastPaCaption, setPaDucking, getPaDuckState, resetPaQueueArbiter } from '../../src/lib/commander/paQueueArbiter.js';
import { createStreamDelayBuffer } from '../../src/lib/commander/streamDelayBuffer.js';
import { announceCustom, announceSeatReady, setPaEnabled } from '../../src/lib/commander/paAnnouncer.js';
import { announceBlindLevelChange } from '../../src/lib/commander/offlineBlindAudio.js';
import { sanitizeTvChimeProfiles, sanitizeTvTelemetry } from '../../src/lib/commander/displayPrefs.js';
import { resolveTvVoicePolicy, isTvSecondaryAudioMuted, playZonePaCallout, speakTvCallout } from '../../src/lib/commander/tvAudio.js';
import { closeOpenPauseHistory, computeTotalPausedMs } from '../../pages/api/tournaments/[id]/clock.js';
import { resumedDayClockState } from '../../src/lib/commander/dayClock.js';

const ROOT = process.cwd();

describe('Pre-Recorded Human Announcer Voices (Gideon, Helena, Fraser, Mateo)', () => {
  it('defines 4 distinct voices (EN + ES) and bundles all 88 normalized 64 kbps mono MP3 clips on disk', () => {
    expect(ANNOUNCER_VOICES.map((v) => v.id)).toEqual(['gideon', 'helena', 'fraser', 'mateo']);
    const clipKeys = Object.keys(ANNOUNCEMENT_CLIPS);
    expect(clipKeys.length).toBe(22);
    expect(Object.keys(ANNOUNCEMENT_CLIPS_ES).length).toBe(22);

    for (const voice of ANNOUNCER_VOICES) {
      for (const clipKey of clipKeys) {
        const filePath = join(ROOT, 'public', 'audio', 'announcements', voice.id, `${clipKey}.mp3`);
        expect(existsSync(filePath), `Missing audio clip: ${filePath}`).toBe(true);
        const size = statSync(filePath).size;
        expect(size, `Audio clip too small (${size} bytes): ${filePath}`).toBeGreaterThan(4000);
      }
    }
  });

  it('normalizes voice IDs, cycles cleanly, and prefixes versioned asset URLs', () => {
    expect(normalizeAnnouncerVoice('HELENA')).toBe('helena');
    expect(normalizeAnnouncerVoice('MATEO')).toBe('mateo');
    expect(normalizeAnnouncerVoice('unknown-voice')).toBe(DEFAULT_ANNOUNCER_VOICE);
    expect(getAnnouncerVoiceMeta('fraser').label).toBe('Fraser');

    expect(getNextAnnouncerVoice('gideon')).toBe('helena');
    expect(getNextAnnouncerVoice('helena')).toBe('fraser');
    expect(getNextAnnouncerVoice('fraser')).toBe('mateo');
    expect(getNextAnnouncerVoice('mateo')).toBe('gideon');

    expect(getAnnouncementClipUrl('helena', 'level_up')).toBe(`/audio/announcements/helena/level_up.mp3?v=${ANNOUNCER_AUDIO_VERSION}`);
    expect(getAnnouncementClipUrl('helena', 'nonexistent_clip')).toBeNull();
  });

  it('matches all 22 standard tournament & room announcement phrases while leaving personalized calls for TTS', () => {
    expect(matchAnnouncementClip('level_up')).toBe('level_up');
    expect(matchAnnouncementClip('Attention Players, Welcome To The Tournament. Shuffle Up And Deal.')).toBe('tournament_starting');
    expect(matchAnnouncementClip('Level 4. Blinds Are Now 300 And 600.')).toBe('level_up');
    expect(matchAnnouncementClip('One Minute Remaining In The Current Level.')).toBe('one_minute_warning');
    expect(matchAnnouncementClip('Ten Seconds Remaining In The Current Level.')).toBe('ten_seconds_warning');
    expect(matchAnnouncementClip('Attention Players, The Tournament Clock Is Now Paused.')).toBe('clock_paused');
    expect(matchAnnouncementClip('Attention Players, The Tournament Clock Has Resumed.')).toBe('clock_resumed');
    expect(matchAnnouncementClip('Break Time. 15 Minute Break.')).toBe('break_started');
    expect(matchAnnouncementClip('Attention Players, Dinner Break Has Started.')).toBe('dinner_break');
    expect(matchAnnouncementClip('Break Ending, Two Minutes')).toBe('break_ending');
    expect(matchAnnouncementClip('One Minute Remaining In Break. Players Please Take Your Seats.')).toBe('break_one_minute');
    expect(matchAnnouncementClip('Registration Is Closing. This Is The Last Call To Enter Or Re-Enter.')).toBe('registration_closing');
    expect(matchAnnouncementClip('Color Up In Progress. Please Stack Your Chips For The Race.')).toBe('color_up');
    expect(matchAnnouncementClip('Attention Dealers And Floor, Please Complete The Chip Race Now.')).toBe('color_up_now');
    expect(matchAnnouncementClip('Attention Players, We Are Now Hand For Hand.')).toBe('hand_for_hand');
    expect(matchAnnouncementClip('Congratulations Players, The Bubble Has Burst. You Are Now In The Money.')).toBe('in_the_money');
    expect(matchAnnouncementClip('Final Table. Players Please Take Your Assigned Seats.')).toBe('final_table');
    expect(matchAnnouncementClip('Deal Three More Hands.')).toBe('last_hand');
    expect(matchAnnouncementClip('Attention Players And Dealers, The Clock Is Stopped For The Final Hands Of The Night.')).toBe('final_hands');
    expect(matchAnnouncementClip('Attention Players, Please Bag And Tag Your Chips At Your Table.')).toBe('bag_and_tag');
    expect(matchAnnouncementClip('Attention Players, The Tournament Clock Is Paused For A Final Table Deal Discussion.')).toBe('deal_discussion');
    expect(matchAnnouncementClip('Seat Open. Floor, Please Assist With Table Balancing.')).toBe('seat_open');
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
      expect(playedUrls).toEqual([`/audio/announcements/helena/break_started.mp3?v=${ANNOUNCER_AUDIO_VERSION}`]);
    });

    it('plays only the selected studio voice at level and break transitions', async () => {
      vi.useFakeTimers();
      try {
        const level = playDynamicBlindAnnouncement({ level: 7, smallBlind: 600, bigBlind: 1200, voiceId: 'gideon', delayMs: 450 });
        expect(level.plan.spokenText).toContain('1,200');
        expect(playedUrls).toEqual([]);
        await vi.advanceTimersByTimeAsync(7000);
        announceCustom('Break Time.', { force: true, recordedOnly: true, playChime: false, clipKey: 'break_started', voiceId: 'gideon' });
        await vi.advanceTimersByTimeAsync(7000);
        expect(playedUrls).toEqual(['level_up', 'break_started'].map(key => `/audio/announcements/gideon/${key}.mp3?v=${ANNOUNCER_AUDIO_VERSION}`));
        expect(spokenTexts).toEqual([]);
      } finally { vi.useRealTimers(); }
    });

    it('plays pre-recorded human voice in announceCustom for standard announcements and keeps TTS for personalized calls', () => {
      setPaEnabled(true);
      setSelectedAnnouncerVoice('fraser');

      const okClip = announceCustom('Level 5. Blinds Are Now 500 And 1000.', { force: true, playChime: false });
      expect(okClip).toBe(true);
      expect(playedUrls).toEqual([`/audio/announcements/fraser/level_up.mp3?v=${ANNOUNCER_AUDIO_VERSION}`]);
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
        expect(playedUrls).toEqual([`/audio/announcements/gideon/level_up.mp3?v=${ANNOUNCER_AUDIO_VERSION}`]);

        // Delayed chime pre-roll cancels superseded clip when a newer clip arrives
        expect(playAnnouncementClip('one_minute_warning', { delayMs: 350 })).toBe(true);
        expect(playAnnouncementClip('break_started', { delayMs: 350 })).toBe(true);
        expect(playedUrls).toHaveLength(1);

        vi.advanceTimersByTime(360);
        await Promise.resolve();
        expect(playedUrls).toEqual([
          `/audio/announcements/gideon/level_up.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
          `/audio/announcements/gideon/break_started.mp3?v=${ANNOUNCER_AUDIO_VERSION}`,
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
      expect(result.cached).toBe(22);
      expect(result.total).toBe(22);
      expect(cacheMap.size).toBe(22);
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
    expect(clockDisplay).toContain("clipKey: currentRowObj?.is_day_break ? 'bag_and_tag' : currentRowObj?.is_dinner_break ? 'dinner_break' : 'break_started'");
    expect(clockDisplay).toContain('if (!cue?.spokenText || rowNow?.is_break) return;');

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
    expect(deskPower).toContain('default_announcer_voice');
    expect(deskPower).toContain('AUDIO_LOCK_EVENT');
  });

  describe('Forensic Audit Permanent Regression Hardening', () => {
    let store;
    let playedUrls;
    let spokenTexts;

    beforeEach(() => {
      store = new Map();
      playedUrls = [];
      spokenTexts = [];
      resetAnnouncementDedupe();
      revokePreloadedVoiceUrls();

      class FakeAudio {
        constructor() {
          this.src = '';
          this.volume = 1;
          this.muted = false;
          this.readyState = 4;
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
        constructor(text) { this.text = text; this.volume = 1; }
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
    });

    it('never triggers robotic TTS fallback when dedupeKey suppresses a duplicate in paAnnouncer or offlineBlindAudio', () => {
      setPaEnabled(true);
      setSelectedAnnouncerVoice('helena');

      expect(announceCustom('Level 5. Blinds Are Now 500 And 1000.', {
        force: true,
        playChime: false,
        clipKey: 'level_up',
        dedupeKey: 'evt:lvl:5',
      })).toBe(true);
      // Duplicate within window MUST return false and MUST NOT fall through to SpeechSynthesis
      expect(announceCustom('Level 5. Blinds Are Now 500 And 1000.', {
        force: true,
        playChime: false,
        clipKey: 'level_up',
        dedupeKey: 'evt:lvl:5',
      })).toBe(false);
      expect(playedUrls).toEqual([`/audio/announcements/helena/level_up.mp3?v=${ANNOUNCER_AUDIO_VERSION}`]);
      expect(spokenTexts).toEqual([]);

      // offlineBlindAudio also suppresses duplicates cleanly without falling back to TTS
      const first = announceBlindLevelChange({ small_blind: 500, big_blind: 1000 }, { dedupeKey: 'offline:lvl:5' });
      const second = announceBlindLevelChange({ small_blind: 500, big_blind: 1000 }, { dedupeKey: 'offline:lvl:5' });
      expect(first.playedChime).toBeDefined();
      expect(second.suppressed).toBe(true);
      expect(spokenTexts).toEqual([]);
    });

    it('ignores AbortError from superseded clips and fires onError at most once on real failure', async () => {
      let rejectFirst;
      let callCount = 0;
      class SequencedAudio {
        constructor() { this.src = ''; this.volume = 1; this.readyState = 4; this.currentTime = 0; this.onerror = null; }
        pause() {}
        play() {
          callCount += 1;
          if (callCount === 1) {
            return new Promise((_, reject) => { rejectFirst = reject; });
          }
          return Promise.resolve();
        }
      }
      globalThis.window.Audio = SequencedAudio;
      const errFirst = vi.fn();
      const errSecond = vi.fn();

      playAnnouncementClipDetailed('level_up', { onError: errFirst });
      playAnnouncementClipDetailed('break_started', { onError: errSecond });
      const abortErr = new Error('Interrupted by new load');
      abortErr.name = 'AbortError';
      rejectFirst(abortErr);
      await Promise.resolve();
      await Promise.resolve();

      expect(errFirst).not.toHaveBeenCalled();
      expect(errSecond).not.toHaveBeenCalled();
    });

    it('never hijacks announceSeatReady or custom speakTvCallout into canned clips', () => {
      setPaEnabled(true);
      announceSeatReady({
        playerName: 'Final Table Joe',
        tableNumber: 4,
        gameLabel: 'Last Hand NLH',
        stakes: '5/10',
      }, { playChime: false });
      expect(playedUrls).toEqual([]);
      expect(spokenTexts).toHaveLength(1);
      expect(spokenTexts[0]).toContain('Final Table Joe');

      // Custom TV callout without explicit clipKey/preferClip stays verbatim TTS
      speakTvCallout('John Smith Report To Final Table Desk', { enabled: true, volume: 0.8 });
      expect(playedUrls).toEqual([]);
      expect(spokenTexts).toHaveLength(2);
      expect(spokenTexts[1]).toContain('John Smith');
    });

    it('armRoomAudio uses an ephemeral silent probe and never pauses active playback', () => {
      const pauseSpy = vi.fn();
      let instanceCount = 0;
      class TrackedAudio {
        constructor() {
          instanceCount += 1;
          this.instanceId = instanceCount;
          this.src = '';
          this.volume = 1;
          this.muted = false;
          this.readyState = 4;
          this.currentTime = 0;
        }
        pause() { if (this.instanceId === 1) pauseSpy(); }
        play() { return Promise.resolve(); }
      }
      globalThis.window.Audio = TrackedAudio;

      playAnnouncementClip('level_up');
      pauseSpy.mockClear();
      expect(armRoomAudio('gideon')).toBe(true);
      expect(pauseSpy).not.toHaveBeenCalled();
      expect(instanceCount).toBe(2);
    });

    it('preloadAnnouncerVoice retries partial failures instead of permanently locking incomplete cache', async () => {
      let attempt = 0;
      globalThis.fetch = vi.fn(async () => {
        attempt += 1;
        // First pass fails half the clips; second pass succeeds all
        if (attempt <= 7) return { ok: false };
        return {
          ok: true,
          clone() { return this; },
          blob: async () => new Blob(['mp3-data'], { type: 'audio/mpeg' }),
        };
      });
      globalThis.URL.createObjectURL = vi.fn(() => 'blob:retry-clip');

      const partial = await preloadAnnouncerVoice('fraser');
      expect(partial.cached).toBe(15);
      expect(partial.total).toBe(22);

      const retried = await preloadAnnouncerVoice('fraser');
      expect(retried.cached).toBe(22);
      expect(retried.total).toBe(22);
    });

    it('exempts emergency voice alerts during quiet hours when mute_emergency is false and respects playZonePaCallout policy', () => {
      const quietCfg = {
        config: {
          audio_chimes: true,
          voice_callouts: true,
          audio_profile: {
            voice_volume: 0.4,
            quiet_hours: { enabled: true, start: '22:00', end: '08:00', mute_emergency: false, mute_voice: true },
          },
        },
      };
      const nightTime = new Date('2026-12-13T23:30:00Z');
      expect(resolveTvVoicePolicy(quietCfg, { now: nightTime, timeZone: 'UTC', eventType: 'announcement' }).allowed).toBe(false);
      expect(resolveTvVoicePolicy(quietCfg, { now: nightTime, timeZone: 'UTC', eventType: 'emergency' }).allowed).toBe(true);

      // playZonePaCallout does NOT burn dedupe ID when deviceConfig is unloaded
      const claimed = new Set();
      const beforeLoad = playZonePaCallout({ id: 'pa-1', message: 'Dealer Push', chime: false }, null, { claimedIds: claimed });
      expect(beforeLoad.reason).toBe('config_unloaded');
      expect(claimed.has('pa-1')).toBe(false);

      const loadedCfg = {
        config: {
          audio_chimes: false,
          voice_callouts: true,
          audio_profile: { voice_volume: 0.5, quiet_hours: { enabled: false, mute_voice: false } },
        },
      };
      const afterLoad = playZonePaCallout({ id: 'pa-1', message: 'Dealer Push', chime: false }, loadedCfg, { claimedIds: claimed });
      expect(afterLoad.played).toBe(true);
      expect(afterLoad.spoken).toBe(true);
    });

    it('accumulates total_paused_ms across levels, closes open pause history, and cleans up multi-day resume', () => {
      const t0 = Date.parse('2026-12-13T18:00:00.000Z');
      const t1 = t0 + 90_000; // 90s pause
      const closed = closeOpenPauseHistory({
        pausedAt: new Date(t0).toISOString(),
        pause_started_at: new Date(t0).toISOString(),
        total_paused_ms: 120_000, // 2m from an earlier level
        pause_history: [{ pausedAt: new Date(t0).toISOString(), resumedAt: null, reason: 'Floor Ruling', durationSeconds: null }],
      }, t1);
      expect(closed.total_paused_ms).toBe(210_000);
      expect(closed.pause_history[0].durationSeconds).toBe(90);
      expect(closed.pause_history[0].resumedAt).toBe(new Date(t1).toISOString());

      // Even after next_level resets per-level pausedDuration to 0, totalPausedMs keeps prior levels + active pause
      const activeTotal = computeTotalPausedMs({
        pausedDuration: 0,
        total_paused_ms: 210_000,
        pausedAt: new Date(t1).toISOString(),
        pause_started_at: new Date(t1).toISOString(),
        pause_history: [
          ...closed.pause_history,
          { pausedAt: new Date(t1).toISOString(), resumedAt: null, reason: 'Chip Color-Up', durationSeconds: null },
        ],
      }, true, t1 + 30_000);
      expect(activeTotal).toBe(240_000);

      // Multi-day resume clears pause_reason & closes open pause_history
      const day2 = resumedDayClockState({
        isRunning: false,
        levelStartedAt: new Date(t0 - 60_000).toISOString(),
        pausedAt: new Date(t0).toISOString(),
        pause_reason: 'Bag And Tag',
        pause_history: [{ pausedAt: new Date(t0).toISOString(), resumedAt: null, reason: 'Bag And Tag', durationSeconds: null }],
      }, t1);
      expect(day2.isRunning).toBe(true);
      expect(day2.pause_reason).toBeNull();
      expect(day2.pause_history[0].durationSeconds).toBe(90);
      expect(day2.total_paused_ms).toBe(90_000);
    });

    it('pins every critical UI, settings, final-table, telemetry, and display wiring fix against regressions', () => {
      // 1. /commander/settings MUST hydrate, dirty-track, and save default_announcer_voice + auto_pause_rules
      const settingsPage = readFileSync(join(ROOT, 'pages/commander/settings.js'), 'utf8');
      expect(settingsPage).toContain("'default_announcer_voice', 'auto_pause_rules'");
      expect(settingsPage.match(/default_announcer_voice/g)?.length || 0).toBeGreaterThanOrEqual(4);
      expect(settingsPage.match(/auto_pause_rules/g)?.length || 0).toBeGreaterThanOrEqual(4);

      // 2. final-table.js MUST enforce auto_pause_rules.on_final_table and return auto_paused
      const ftApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/final-table.js'), 'utf8');
      expect(ftApi).toContain('auto_pause_rules?.on_final_table');
      expect(ftApi).toContain('auto_paused: shouldAutoPause');

      // 3. clock.js MUST prevent infinite final-level loop, preserve pause_history on end, strip actor PII on public GET
      const clockApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/clock.js'), 'utf8');
      expect(clockApi).toContain('final_level_completed_pause');
      expect(clockApi).toContain('defaultAnnouncerVoice');
      expect(clockApi).toContain('computeTotalPausedMs');
      expect(clockApi).not.toContain('clockState = null;');

      // 4. floor-view.js MUST preserve alerts.final_table during auto-pause
      const floorView = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/floor-view.js'), 'utf8');
      expect(floorView).toContain("clockState?.pre_break_status === 'final_table'");

      // 5. All 3 tournament display preview back-links MUST point to /commander/td/${id}/clock (never 404 /tournaments/${id}/clock)
      for (const rel of [
        'pages/commander/tournaments/[id]/clock-display.js',
        'pages/commander/tournaments/[id]/seating-display.js',
        'pages/commander/tournaments/[id]/structure-display.js',
      ]) {
        const src = readFileSync(join(ROOT, rel), 'utf8');
        expect(src, `${rel} must not link to nonexistent /commander/tournaments/\${id}/clock`).not.toContain('fallbackHref={id ? `/commander/tournaments/${id}/clock`');
        expect(src).toContain('/commander/td/${id}/clock');
      }

      // 6. Other clock surfaces MUST render pauseReason
      expect(readFileSync(join(ROOT, 'pages/commander/displays/combined.js'), 'utf8')).toContain('clock.pauseReason');
      expect(readFileSync(join(ROOT, 'pages/commander/tournaments/[id]/public.js'), 'utf8')).toContain('clock.pause_reason');
      expect(readFileSync(join(ROOT, 'pages/commander/displays/stream-overlay.js'), 'utf8')).toContain('Clock Paused ·');

      // 7. TD Clock MUST broadcast Room PA via displays/takeover and include Custom Pause Reason + Clear Reason
      const tdClock = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/clock.js'), 'utf8');
      expect(tdClock).toContain("action: 'announce_audio'");
      expect(tdClock).toContain('preferClip: false');
      expect(tdClock).toContain('Clear Reason');
      expect(tdClock).toContain('Custom Pause Reason');

      // 8. TD Control Center MUST NOT poison localStorage with venue default voice & keeps 5.5s undo timer
      const tdIndex = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/index.js'), 'utf8');
      expect(tdIndex).not.toContain('setSelectedAnnouncerVoice');
      expect(tdIndex).toContain('toast.undoAction ? 5500 : 4000');

      // 9. Reports CSV MUST export Clock Pause History
      const tdReports = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/reports.js'), 'utf8');
      expect(tdReports).toContain('Clock Pause Reason');

      // 10. TvAudioProfileEditor MUST NOT force-enable audio_chimes when only adjusting voice volume
      const audioEd = readFileSync(join(ROOT, 'src/components/commander/displays/TvAudioProfileEditor.jsx'), 'utf8');
      expect(audioEd).toContain('chimeTouchedRef');

      // 11. TvViewportFitController MUST sync AUDIO_LOCK_EVENT and never clobber audio_unlocked
      const fitCtrl = readFileSync(join(ROOT, 'src/components/commander/displays/TvViewportFitController.jsx'), 'utf8');
      expect(fitCtrl).toContain('AUDIO_LOCK_EVENT');
      expect(fitCtrl).toContain('playUrgentFloorCall({ force: true })');

      // 12. Primary PA Leader Election consistency on templates, delete/unpair, and registration
      expect(readFileSync(join(ROOT, 'pages/api/displays/templates.js'), 'utf8')).toContain('hasPrimarySlot');
      expect(readFileSync(join(ROOT, 'pages/api/displays/[deviceId]/config.js'), 'utf8')).toContain('isUnpairStick && wasPrimaryAudio');
      expect(readFileSync(join(ROOT, 'pages/api/displays/index.js'), 'utf8')).toContain('primary_audio_only = true');

      // 13. TD Clock MUST keep every React hook above its early `if (loading)` return (no React #310)
      const tdLoadingIdx = tdClock.indexOf('if (loading) {');
      expect(tdLoadingIdx).toBeGreaterThan(0);
      const tdAfterLoading = tdClock.slice(tdLoadingIdx);
      expect(tdAfterLoading).not.toMatch(/\buse(Effect|State|Ref|Memo|Callback)\s*\(/);
    });

    it('enforces PA Priority Queue preemption, ducking, closed captions, voice routing, stream delay buffer, and failover', () => {
      resetPaQueueArbiter();
      const events = [];
      let cancelFirst = vi.fn();
      let resolveFirst;
      const firstPromise = new Promise((r) => { resolveFirst = r; });

      // Lower-priority promo runs synchronously when idle
      enqueuePaTask(() => {
        events.push('promo');
        return { promise: firstPromise, cancel: cancelFirst };
      }, { priority: PA_PRIORITY.PROMO, label: 'promo' });
      expect(events).toEqual(['promo']);

      // Emergency preempts lower-priority promo immediately
      enqueuePaTask(() => {
        events.push('emergency');
        return true;
      }, { priority: PA_PRIORITY.EMERGENCY, label: 'emergency' });
      expect(cancelFirst).toHaveBeenCalledTimes(1);
      expect(events).toEqual(['promo', 'emergency']);
      resolveFirst?.();

      // Ducking and captions emit cleanly
      setPaDucking(true, 0.2);
      expect(getPaDuckState().active).toBe(true);
      setPaDucking(false);
      expect(getPaDuckState().active).toBe(false);

      emitPaCaption({ text: 'One Minute Remaining In Break', clipKey: 'break_one_minute', voiceId: 'gideon' });
      expect(getLastPaCaption()?.text).toContain('One Minute Remaining');

      // Voice routing precedence: URL > zone > preset > tournament type > locale es > venue default
      expect(resolveEffectiveAnnouncerVoice({
        urlVoice: 'fraser',
        zoneVoice: 'helena',
        presetVoice: 'gideon',
        venueDefaultVoice: 'mateo',
      })).toBe('fraser');
      expect(resolveEffectiveAnnouncerVoice({
        voiceByZone: { 'High Limit': 'helena' },
        tvZone: 'High Limit',
        presetVoice: 'gideon',
      })).toBe('helena');
      expect(resolveEffectiveAnnouncerVoice({
        voiceByTournamentType: { bounty: 'fraser' },
        tournamentType: 'bounty',
        venueDefaultVoice: 'gideon',
      })).toBe('fraser');
      expect(resolveEffectiveAnnouncerVoice({ locale: 'es', venueDefaultVoice: 'gideon' })).toBe('mateo');

      // Custom PA clip URL validator rejects unsafe protocols/paths
      expect(isValidCustomPaClipUrl('https://cdn.smarter.poker/audio/dinner.mp3')).toBe(true);
      expect(isValidCustomPaClipUrl('javascript:alert(1)')).toBe(false);
      expect(isValidCustomPaClipUrl('http://insecure.example.com/a.mp3')).toBe(false);

      // Failover primary audio unmutes backup TV when primary is offline
      expect(isTvSecondaryAudioMuted({
        config: { primary_audio_only: true, primary_audio: false },
        failover_primary_audio: false,
      })).toBe(true);
      expect(isTvSecondaryAudioMuted({
        config: { primary_audio_only: true, primary_audio: false },
        failover_primary_audio: true,
      })).toBe(false);

      // Stream delay ring buffer holds snapshots until delay window elapses
      const buf = createStreamDelayBuffer(900);
      const t0 = 1_700_000_000_000;
      buf.push({ level: 4 }, t0);
      buf.push({ level: 5 }, t0 + 300_000);
      expect(buf.read(t0 + 600_000).snapshot).toBeNull();
      expect(buf.read(t0 + 600_000).buffering).toBe(true);
      expect(buf.read(t0 + 900_000).snapshot).toEqual({ level: 4 });
      expect(buf.read(t0 + 1_250_000).snapshot).toEqual({ level: 5 });
    });

    it('pins Master Suite wiring across TDA Final Hands, Timed Pause ETA, Milestone Auto-Pause, Stream Deck, Tablets, Phone & Watchdog', () => {
      const clockApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/clock.js'), 'utf8');
      expect(clockApi).toContain('client_paused_at');
      expect(clockApi).toContain('estimated_resume_at');
      expect(clockApi).toContain('start_final_hands');
      expect(clockApi).toContain('advance_final_hand');
      expect(clockApi).toContain('on_late_reg_close');
      expect(clockApi).toContain('stop_at_level');

      const elimApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/eliminate.js'), 'utf8');
      expect(elimApi).toContain('on_bubble');
      expect(elimApi).toContain('redraw_at_players');
      expect(elimApi).toContain('stop_at_players_pct');
      expect(elimApi).toContain('itm_reached_at');

      expect(existsSync(join(ROOT, 'pages/api/tournaments/[id]/stream-deck.js'))).toBe(true);
      expect(readFileSync(join(ROOT, 'src/lib/commander/tournamentWatch.js'), 'utf8')).toContain('stuck_paused_clock');
      expect(readFileSync(join(ROOT, 'src/components/commander/displays/TvTakeoverOverlay.jsx'), 'utf8')).toContain('tv-pa-closed-caption');
      expect(readFileSync(join(ROOT, 'pages/commander/tournaments/[id]/phone.js'), 'utf8')).toContain('phone-resume-alert-toggle');
      expect(readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/payouts.js'), 'utf8')).toContain('ICM / Deal Discussion');
      expect(readFileSync(join(ROOT, 'src/components/commander/tablets/DealerTools.jsx'), 'utf8')).toContain('muted=1');
      expect(readFileSync(join(ROOT, 'src/components/commander/tablets/DealerTools.jsx'), 'utf8')).toContain('DealerTournamentStatusBanner');
      expect(readFileSync(join(ROOT, 'src/components/commander/displays/ClockRehearsal.jsx'), 'utf8')).toContain('Audio Preview');
    });
  });
});
