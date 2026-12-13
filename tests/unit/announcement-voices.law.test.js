import { describe, it, expect, beforeEach, vi } from 'vitest';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ANNOUNCER_VOICES,
  ANNOUNCEMENT_CLIPS,
  DEFAULT_ANNOUNCER_VOICE,
  ANNOUNCER_VOICE_STORAGE_KEY,
  normalizeAnnouncerVoice,
  getAnnouncerVoiceMeta,
  getNextAnnouncerVoice,
  getSelectedAnnouncerVoice,
  setSelectedAnnouncerVoice,
  getAnnouncementClipUrl,
  matchAnnouncementClip,
  playAnnouncementClip,
  stopAnnouncementClip,
} from '../../src/lib/commander/announcementVoices.js';
import { announceCustom, announceSeatReady, setPaEnabled } from '../../src/lib/commander/paAnnouncer.js';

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
  });

  it('wires announcer_voice across clock API, clock-setup, TD clock, clock-display, and DeskPowerPanel', () => {
    const clockApi = readFileSync(join(ROOT, 'pages/api/tournaments/[id]/clock.js'), 'utf8');
    expect(clockApi).toContain("'announcer_voice'");

    const clockSetup = readFileSync(join(ROOT, 'pages/commander/clock-setup.js'), 'utf8');
    expect(clockSetup).toContain('clock-setup-announcer-voice');
    expect(clockSetup).toContain('previewAnnouncerVoice');
    expect(clockSetup).toContain('announcer_voice');

    const tdClock = readFileSync(join(ROOT, 'pages/commander/td/[tournamentId]/clock.js'), 'utf8');
    expect(tdClock).toContain('ANNOUNCER_VOICES');
    expect(tdClock).toContain('previewAnnouncerVoice');
    expect(tdClock).toContain("clipKey: 'clock_paused'");
    expect(tdClock).toContain("clipKey: 'clock_resumed'");

    const clockDisplay = readFileSync(join(ROOT, 'pages/commander/tournaments/[id]/clock-display.js'), 'utf8');
    expect(clockDisplay).toContain('getNextAnnouncerVoice');
    expect(clockDisplay).toContain('previewAnnouncerVoice');
    expect(clockDisplay).toContain("clipKey: 'level_up'");
    expect(clockDisplay).toContain("clipKey: 'break_started'");

    const deskPower = readFileSync(join(ROOT, 'src/components/commander/waitlist/DeskPowerPanel.jsx'), 'utf8');
    expect(deskPower).toContain('ANNOUNCER_VOICES');
    expect(deskPower).toContain("clipKey: 'seats_open'");
  });
});
