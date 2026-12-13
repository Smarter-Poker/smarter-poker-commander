/**
 * Pre-Recorded Human Announcer Voices for Tournament Clocks & Room PA
 *
 * Provides 3 distinct studio-recorded human voices (Gideon, Helena, Fraser)
 * served as static normalized MP3 clips under `/audio/announcements/<voice>/<clip>.mp3`.
 *
 * Persistence:
 *   - Selected voice ID stored in `localStorage` under `commander_announcer_voice`.
 *   - Tournament clock presets may also specify `display_options.announcer_voice`
 *     which overrides the local default on paired TV displays unless overridden on-screen.
 */

export const ANNOUNCER_VOICE_STORAGE_KEY = 'commander_announcer_voice';
export const ANNOUNCER_VOICE_EVENT = 'commander-announcer-voice-change';
export const DEFAULT_ANNOUNCER_VOICE = 'gideon';

export const ANNOUNCER_VOICES = Object.freeze([
  Object.freeze({
    id: 'gideon',
    label: 'Gideon',
    tagline: 'Commanding Broadcast Voice',
    description: 'Deep, Authoritative Casino Tournament Announcer.',
  }),
  Object.freeze({
    id: 'helena',
    label: 'Helena',
    tagline: 'Polished Casino Announcer',
    description: 'Crisp, Poised Poker Room Floor Announcer.',
  }),
  Object.freeze({
    id: 'fraser',
    label: 'Fraser',
    tagline: 'Energetic Floor Host',
    description: 'Warm, High-Energy Tournament Host Voice.',
  }),
]);

export const ANNOUNCEMENT_CLIPS = Object.freeze({
  tournament_starting: 'Attention Players, Welcome To The Tournament. Shuffle Up And Deal.',
  level_up: 'Attention Players, Blinds Are Now Up. New Blind Level Is Underway.',
  one_minute_warning: 'One Minute Remaining In The Current Level.',
  clock_paused: 'Attention Players, The Tournament Clock Is Now Paused.',
  clock_resumed: 'Attention Players, The Tournament Clock Has Resumed. Shuffle Up And Deal.',
  break_started: 'Attention Players, Tournament Break Has Started. Please Leave Your Chips Visible On The Table.',
  break_ending: 'Attention Players, Two Minutes Remaining In The Break. Please Return To Your Seats.',
  break_one_minute: 'One Minute Remaining In The Break. Players, Please Take Your Seats.',
  registration_closing: 'Attention Players, Late Registration Is Closing Soon. This Is Your Last Call To Enter Or Re-Enter.',
  color_up: 'Attention Players, Chip Color Up Is In Progress. Please Stack Your Chips For The Race.',
  hand_for_hand: 'Attention Players, We Are Now Hand For Hand. Dealers, Please Hold After The Current Hand.',
  final_table: 'Congratulations Players, We Have Reached The Final Table. Please Take Your Assigned Seats.',
  last_hand: 'Attention Dealers, Please Finish The Current Hand And Deal Three More Hands.',
  seats_open: 'Attention Poker Players, Seats Are Now Open. Please Check In With The Brush Desk.',
});

const VOICE_IDS = new Set(ANNOUNCER_VOICES.map((v) => v.id));

let activeAudio = null;

export function normalizeAnnouncerVoice(voiceId) {
  const clean = String(voiceId || '').trim().toLowerCase();
  return VOICE_IDS.has(clean) ? clean : DEFAULT_ANNOUNCER_VOICE;
}

export function getAnnouncerVoiceMeta(voiceId) {
  const id = normalizeAnnouncerVoice(voiceId);
  return ANNOUNCER_VOICES.find((v) => v.id === id) || ANNOUNCER_VOICES[0];
}

export function getNextAnnouncerVoice(voiceId) {
  const current = normalizeAnnouncerVoice(voiceId);
  const idx = ANNOUNCER_VOICES.findIndex((v) => v.id === current);
  const next = ANNOUNCER_VOICES[(idx + 1) % ANNOUNCER_VOICES.length];
  return next ? next.id : DEFAULT_ANNOUNCER_VOICE;
}

export function getSelectedAnnouncerVoice() {
  if (typeof window === 'undefined') return DEFAULT_ANNOUNCER_VOICE;
  try {
    const saved = window.localStorage?.getItem(ANNOUNCER_VOICE_STORAGE_KEY);
    return normalizeAnnouncerVoice(saved);
  } catch {
    return DEFAULT_ANNOUNCER_VOICE;
  }
}

export function setSelectedAnnouncerVoice(voiceId) {
  const next = normalizeAnnouncerVoice(voiceId);
  if (typeof window === 'undefined') return next;
  try {
    window.localStorage?.setItem(ANNOUNCER_VOICE_STORAGE_KEY, next);
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(ANNOUNCER_VOICE_EVENT, { detail: { voiceId: next } }));
    }
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function getAnnouncementClipUrl(voiceId, clipKey) {
  const safeVoice = normalizeAnnouncerVoice(voiceId);
  const safeClip = Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, clipKey) ? clipKey : null;
  if (!safeClip) return null;
  const prefix = (typeof process !== 'undefined' && process.env && process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX) || '';
  return `${prefix}/audio/announcements/${safeVoice}/${safeClip}.mp3`;
}

/**
 * Resolve either an explicit clip key or a standard pre-recorded tournament /
 * room announcement phrase to one of the 14 recorded clips. Returns `null`
 * for arbitrary custom free-text or personalized player-name seat calls so
 * callers can fall back to live SpeechSynthesis when needed.
 */
export function matchAnnouncementClip(textOrKey) {
  const raw = String(textOrKey || '').trim();
  if (!raw) return null;
  if (Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, raw)) {
    return raw;
  }

  if (/\bone\s+minute\b.*\bbreak\b|\b1\s+min(?:ute)?\b.*\bbreak\b/i.test(raw)) {
    return 'break_one_minute';
  }
  if (/\bone\s+minute\s+(?:remaining|left)\b|\b1\s+minute\s+(?:remaining|left)\b/i.test(raw)) {
    return 'one_minute_warning';
  }
  if (/\bbreak\s+ending\b|\btwo\s+minutes\b.*\bbreak\b|\b2\s+minutes\b.*\bbreak\b|\breturn\s+to\s+your\s+seats\b/i.test(raw)) {
    return 'break_ending';
  }
  if (/\bbreak\s+has\s+started\b|\bbreak\s+time\b|\bscheduled\s+break\b|\bminute\s+break\b|\bon\s+break\b/i.test(raw)) {
    return 'break_started';
  }
  if (/\bregistration\s+(?:is\s+)?closing\b|\blast\s+call\s+to\s+enter\b|\blate\s+reg(?:istration)?\b.*\bclosing\b/i.test(raw)) {
    return 'registration_closing';
  }
  if (/\bcolor[\s-]*up\b/i.test(raw)) {
    return 'color_up';
  }
  if (/\bhand[\s-]*for[\s-]*hand\b/i.test(raw)) {
    return 'hand_for_hand';
  }
  if (/\bfinal\s+table\b/i.test(raw)) {
    return 'final_table';
  }
  if (/\bclock\s+(?:is\s+)?(?:now\s+)?paused\b|\btournament\s+paused\b/i.test(raw)) {
    return 'clock_paused';
  }
  if (/\bclock\s+(?:has\s+|is\s+)?resumed\b|\bplay\s+has\s+resumed\b/i.test(raw)) {
    return 'clock_resumed';
  }
  if (/\btournament\s+(?:is\s+)?starting\b|\bwelcome\s+to\s+the\s+tournament\b|\bshuffle\s+up\s+and\s+deal\b/i.test(raw)) {
    return 'tournament_starting';
  }
  if (/\blast\s+hand\b|\bthree\s+more\s+hands\b|\bfinal\s+hands?\b/i.test(raw)) {
    return 'last_hand';
  }
  if (/\bseats?\s+(?:are\s+)?(?:now\s+)?open\b|\broom\s+paging\s+is\s+online\b|\bcheck\s+in\s+with\s+the\s+brush\b/i.test(raw)) {
    return 'seats_open';
  }
  if (/\bnew\s+blind\s+level\b|\bblinds\s+are\s+(?:now|up)\b|^level\s+\d+\b/i.test(raw)) {
    return 'level_up';
  }

  return null;
}

export function stopAnnouncementClip() {
  if (!activeAudio) return;
  try {
    activeAudio.pause();
    activeAudio.currentTime = 0;
  } catch {
    // ignore media reset errors
  }
}

export function playAnnouncementClip(clipKey, options = {}) {
  if (typeof window === 'undefined') return false;
  const AudioCtor = window.Audio;
  if (typeof AudioCtor !== 'function') return false;

  const resolvedClip = matchAnnouncementClip(clipKey);
  if (!resolvedClip) return false;

  const voiceId = normalizeAnnouncerVoice(options?.voiceId || getSelectedAnnouncerVoice());
  const url = getAnnouncementClipUrl(voiceId, resolvedClip);
  if (!url) return false;

  try {
    stopAnnouncementClip();
    if (!activeAudio) {
      activeAudio = new AudioCtor();
    }
    const audio = activeAudio;
    const rawVol = typeof options?.volume === 'number' ? options.volume : 1.0;
    audio.volume = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1.0;
    audio.src = url;
    audio.currentTime = 0;

    if (typeof options?.onError === 'function') {
      audio.onerror = () => {
        try { options.onError(); } catch { /* ignore */ }
      };
    } else {
      audio.onerror = null;
    }

    const playResult = audio.play();
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch(() => {
        if (typeof options?.onError === 'function') {
          try { options.onError(); } catch { /* ignore */ }
        }
      });
    }
    return true;
  } catch {
    if (typeof options?.onError === 'function') {
      try { options.onError(); } catch { /* ignore */ }
    }
    return false;
  }
}

export function previewAnnouncerVoice(voiceId, clipKey = 'tournament_starting') {
  const safeVoice = normalizeAnnouncerVoice(voiceId);
  return playAnnouncementClip(clipKey, { voiceId: safeVoice, volume: 1.0 });
}

const announcementVoices = {
  ANNOUNCER_VOICE_STORAGE_KEY,
  ANNOUNCER_VOICE_EVENT,
  DEFAULT_ANNOUNCER_VOICE,
  ANNOUNCER_VOICES,
  ANNOUNCEMENT_CLIPS,
  normalizeAnnouncerVoice,
  getAnnouncerVoiceMeta,
  getNextAnnouncerVoice,
  getSelectedAnnouncerVoice,
  setSelectedAnnouncerVoice,
  getAnnouncementClipUrl,
  matchAnnouncementClip,
  playAnnouncementClip,
  stopAnnouncementClip,
  previewAnnouncerVoice,
};

export default announcementVoices;
