/**
 * Pre-Recorded Human Announcer Voices for Tournament Clocks & Room PA
 *
 * Provides 3 distinct studio-recorded human voices (Gideon, Helena, Fraser)
 * served as static normalized MP3 clips under `/audio/announcements/<voice>/<clip>.mp3`.
 *
 * Features:
 *   - 14 standard tournament & room announcement clips per voice (42 MP3s)
 *   - Offline Cache Storage + in-memory Blob URL preloading (`preloadAnnouncerVoice`)
 *   - Browser autoplay lock detection & one-tap arming (`getAudioUnlockState`, `armRoomAudio`)
 *   - Chime-to-voice pre-roll sequencing (`delayMs`) with overlap cancellation
 *   - Event deduplication (`dedupeKey`) to prevent Realtime + poll double-fire
 *   - Shared `localStorage` persistence (`commander_announcer_voice`) & cross-tab sync
 */

export const ANNOUNCER_VOICE_STORAGE_KEY = 'commander_announcer_voice';
export const ANNOUNCER_VOICE_EVENT = 'commander-announcer-voice-change';
export const AUDIO_LOCK_EVENT = 'commander-audio-lock-change';
export const VOICE_CACHE_NAME = 'commander-announcer-voices-v1';
export const DEFAULT_ANNOUNCER_VOICE = 'gideon';
export const DEFAULT_CHIME_PREROLL_MS = 350;
export const DEFAULT_DEDUPE_MS = 6000;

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

export const PAUSE_REASON_PRESETS = Object.freeze([
  'Floor Ruling',
  'Chip Color-Up',
  'Table Redraw',
  'Dealer Change',
]);

const VOICE_IDS = new Set(ANNOUNCER_VOICES.map((v) => v.id));

let activeAudio = null;
let pendingTimer = null;
let playSeq = 0;
let audioLockState = 'unknown'; // 'unknown' | 'armed' | 'locked'
let lastAnnouncementPlayedAt = null;
const recentDedupeMap = new Map();
const preloadedBlobUrls = new Map();
const preloadedVoices = new Set();

export function sanitizePauseReason(raw) {
  if (raw === null || raw === undefined) return null;
  const clean = String(raw).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean || null;
}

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

export function getSelectedAnnouncerVoice(fallbackVoice = DEFAULT_ANNOUNCER_VOICE) {
  if (typeof window === 'undefined') return normalizeAnnouncerVoice(fallbackVoice);
  try {
    const saved = window.localStorage?.getItem(ANNOUNCER_VOICE_STORAGE_KEY);
    if (saved && VOICE_IDS.has(String(saved).trim().toLowerCase())) {
      return normalizeAnnouncerVoice(saved);
    }
    return normalizeAnnouncerVoice(fallbackVoice);
  } catch {
    return normalizeAnnouncerVoice(fallbackVoice);
  }
}

export function hasSavedLocalAnnouncerVoice() {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage?.getItem(ANNOUNCER_VOICE_STORAGE_KEY);
    return Boolean(saved && VOICE_IDS.has(String(saved).trim().toLowerCase()));
  } catch {
    return false;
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

export function getAudioUnlockState() {
  if (typeof window !== 'undefined' && window.__COMMANDER_NATIVE_TV_KIOSK__ === true) {
    return 'armed';
  }
  return audioLockState;
}

export function getLastAnnouncementPlayedAt() {
  return lastAnnouncementPlayedAt;
}

function setAudioLockState(nextState) {
  if (audioLockState === nextState) return;
  audioLockState = nextState;
  if (typeof window !== 'undefined') {
    if (window.__commanderTvTelemetry && typeof window.__commanderTvTelemetry === 'object') {
      window.__commanderTvTelemetry.audio_unlocked = nextState === 'armed';
    }
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent(AUDIO_LOCK_EVENT, { detail: { state: nextState } }));
      } catch {
        // ignore event errors
      }
    }
  }
}

const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
export const ANNOUNCEMENT_PLAYED_EVENT = 'commander-announcement-played';

function recordAnnouncementPlayed(voiceId, clipKey) {
  const ts = new Date().toISOString();
  lastAnnouncementPlayedAt = ts;
  if (typeof window !== 'undefined') {
    if (window.__commanderTvTelemetry && typeof window.__commanderTvTelemetry === 'object') {
      window.__commanderTvTelemetry.last_announcement_at = ts;
      if (voiceId) window.__commanderTvTelemetry.announcer_voice = voiceId;
    }
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent(ANNOUNCEMENT_PLAYED_EVENT, {
          detail: { at: ts, voiceId, clipKey },
        }));
      } catch {
        // ignore event errors
      }
    }
  }
  return ts;
}

/**
 * Unlock browser audio autoplay inside a user gesture (click/tap) and warm the
 * active announcer voice pack into offline Cache Storage.
 * Uses an ephemeral Audio element with a silent WAV URI so it never races with
 * or interrupts live `activeAudio` playback.
 */
export function armRoomAudio(voiceId) {
  if (typeof window === 'undefined') return false;
  let unlocked = false;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtx === 'function') {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      setTimeout(() => {
        try {
          const closing = ctx.close?.();
          if (closing && typeof closing.catch === 'function') closing.catch(() => {});
        } catch { /* ignore */ }
      }, 250);
      unlocked = true;
    }
  } catch {
    // ignore Web Audio unlock failure
  }
  try {
    const AudioCtor = window.Audio;
    if (typeof AudioCtor === 'function') {
      const probe = new AudioCtor();
      probe.muted = true;
      probe.volume = 0;
      probe.src = SILENT_WAV_DATA_URI;
      const p = probe.play?.();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          try {
            probe.pause();
          } catch { /* ignore */ }
          setAudioLockState('armed');
        }).catch((err) => {
          if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
            setAudioLockState('locked');
          }
        });
      } else {
        setAudioLockState('armed');
      }
      unlocked = true;
    }
  } catch {
    // ignore HTMLAudio unlock failure
  }
  if (unlocked) {
    setAudioLockState('armed');
    preloadAnnouncerVoice(voiceId || getSelectedAnnouncerVoice()).catch(() => {});
  }
  return unlocked;
}

/**
 * Preload all 14 MP3 clips for the selected voice into Cache Storage (and
 * in-memory Blob URLs) so playback starts with 0 ms network latency and
 * continues working even if room Wi-Fi drops mid-tournament.
 */
export async function preloadAnnouncerVoice(voiceId) {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return { cached: 0, total: 0 };
  const safeVoice = normalizeAnnouncerVoice(voiceId);
  const clipKeys = Object.keys(ANNOUNCEMENT_CLIPS);
  if (preloadedVoices.has(safeVoice)) {
    return { cached: clipKeys.length, total: clipKeys.length };
  }

  let cache = null;
  try {
    if (typeof window.caches !== 'undefined' && typeof window.caches.open === 'function') {
      cache = await window.caches.open(VOICE_CACHE_NAME);
    }
  } catch {
    cache = null;
  }

  let cached = 0;
  await Promise.allSettled(
    clipKeys.map(async (clipKey) => {
      const url = getAnnouncementClipUrl(safeVoice, clipKey);
      if (!url) return;
      try {
        let response = cache ? await cache.match(url) : null;
        if (response && response.ok === false) {
          response = null;
        }
        if (!response) {
          response = await fetch(url, { cache: 'force-cache' });
          if (!response || !response.ok) return;
          if (cache) {
            try { await cache.put(url, response.clone()); } catch { /* ignore quota */ }
          }
        }
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && !preloadedBlobUrls.has(url)) {
          const blob = await response.blob();
          if (!blob || blob.size === 0) return;
          if (!preloadedBlobUrls.has(url)) {
            preloadedBlobUrls.set(url, URL.createObjectURL(blob));
          }
        }
        cached += 1;
      } catch {
        // non-fatal offline prefetch error
      }
    })
  );

  if (cached >= clipKeys.length) {
    preloadedVoices.add(safeVoice);
  } else {
    preloadedVoices.delete(safeVoice);
  }
  return { cached, total: clipKeys.length };
}

export function revokePreloadedVoiceUrls() {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    for (const blobUrl of preloadedBlobUrls.values()) {
      try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
    }
  }
  preloadedBlobUrls.clear();
  preloadedVoices.clear();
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
  if (/\bregistration\s+(?:is\s+)?(?:closing|closed)\b|\blast\s+call\s+to\s+enter\b|\blate\s+reg(?:istration)?\b.*\b(?:closing|closed)\b/i.test(raw)) {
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

/**
 * Pure clip sequence planner for blind level changes (extensible for future
 * spoken number fragments when additional audio clips are added).
 */
export function buildBlindAnnouncementClips(level = {}) {
  if (level?.is_break) return ['break_started'];
  return ['level_up'];
}

export function stopAnnouncementClip() {
  playSeq += 1;
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  if (!activeAudio) return;
  try {
    activeAudio.pause();
    activeAudio.currentTime = 0;
  } catch {
    // ignore media reset errors
  }
}

export function resetAnnouncementDedupe() {
  stopAnnouncementClip();
  recentDedupeMap.clear();
  audioLockState = 'unknown';
  lastAnnouncementPlayedAt = null;
  activeAudio = null;
  preloadedVoices.clear();
}

export function isAnnouncementDuplicate(dedupeKey, dedupeMs = DEFAULT_DEDUPE_MS) {
  if (!dedupeKey) return false;
  const prev = recentDedupeMap.get(dedupeKey);
  return Boolean(prev && Date.now() - prev < dedupeMs);
}

function claimDedupeKey(dedupeKey, dedupeMs = DEFAULT_DEDUPE_MS) {
  if (!dedupeKey) return true;
  const now = Date.now();
  const prev = recentDedupeMap.get(dedupeKey);
  if (prev && now - prev < dedupeMs) {
    return false;
  }
  recentDedupeMap.set(dedupeKey, now);
  if (recentDedupeMap.size > 50) {
    for (const [k, ts] of recentDedupeMap.entries()) {
      if (now - ts > Math.max(dedupeMs, 30000)) {
        recentDedupeMap.delete(k);
      }
    }
  }
  return true;
}

export function playAnnouncementClipDetailed(clipKey, options = {}) {
  if (typeof window === 'undefined') return { played: false, suppressed: false, reason: 'ssr' };
  const AudioCtor = window.Audio;
  if (typeof AudioCtor !== 'function') return { played: false, suppressed: false, reason: 'no_audio' };

  const resolvedClip = matchAnnouncementClip(clipKey);
  if (!resolvedClip) return { played: false, suppressed: false, reason: 'no_clip' };

  if (options?.dedupeKey && !claimDedupeKey(options.dedupeKey, options?.dedupeMs ?? DEFAULT_DEDUPE_MS)) {
    return { played: false, suppressed: true, reason: 'duplicate' };
  }

  const voiceId = normalizeAnnouncerVoice(options?.voiceId || getSelectedAnnouncerVoice());
  const url = getAnnouncementClipUrl(voiceId, resolvedClip);
  if (!url) return { played: false, suppressed: false, reason: 'no_url' };

  const delayMs = Number.isFinite(Number(options?.delayMs)) && Number(options.delayMs) > 0
    ? Math.min(2000, Math.round(Number(options.delayMs)))
    : 0;

  stopAnnouncementClip();
  const seq = playSeq;

  const startPlayback = () => {
    if (seq !== playSeq) return { played: false, suppressed: false, reason: 'superseded' };
    let errored = false;
    const fireErrorOnce = () => {
      if (errored || seq !== playSeq) return;
      errored = true;
      if (typeof options?.onError === 'function') {
        try { options.onError(); } catch { /* ignore */ }
      }
    };
    try {
      if (!activeAudio) {
        activeAudio = new AudioCtor();
      }
      const audio = activeAudio;
      const rawVol = typeof options?.volume === 'number' ? options.volume : 1.0;
      audio.muted = false;
      audio.volume = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1.0;
      audio.src = preloadedBlobUrls.get(url) || url;
      if (!audio.readyState || audio.readyState > 0) {
        try { audio.currentTime = 0; } catch { /* Safari InvalidStateError when readyState === 0 */ }
      }

      audio.onerror = typeof options?.onError === 'function' ? () => fireErrorOnce() : null;

      const playResult = audio.play();
      if (playResult && typeof playResult.then === 'function') {
        playResult
          .then(() => {
            if (seq !== playSeq) return;
            recordAnnouncementPlayed(voiceId, resolvedClip);
            setAudioLockState('armed');
          })
          .catch((err) => {
            if (seq !== playSeq) return;
            if (err && err.name === 'AbortError') return;
            if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
              setAudioLockState('locked');
            }
            fireErrorOnce();
          });
      } else {
        recordAnnouncementPlayed(voiceId, resolvedClip);
        setAudioLockState('armed');
      }
      return { played: true, suppressed: false, reason: 'ok' };
    } catch {
      fireErrorOnce();
      return { played: false, suppressed: false, reason: 'exception' };
    }
  };

  if (delayMs > 0) {
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      startPlayback();
    }, delayMs);
    return { played: true, suppressed: false, reason: 'scheduled' };
  }

  return startPlayback();
}

export function playAnnouncementClip(clipKey, options = {}) {
  return playAnnouncementClipDetailed(clipKey, options).played;
}

export function previewAnnouncerVoice(voiceId, clipKey = 'tournament_starting') {
  const safeVoice = normalizeAnnouncerVoice(voiceId);
  setAudioLockState('armed');
  preloadAnnouncerVoice(safeVoice).catch(() => {});
  return playAnnouncementClip(clipKey, { voiceId: safeVoice, volume: 1.0 });
}

const announcementVoices = {
  ANNOUNCER_VOICE_STORAGE_KEY,
  ANNOUNCER_VOICE_EVENT,
  AUDIO_LOCK_EVENT,
  ANNOUNCEMENT_PLAYED_EVENT,
  VOICE_CACHE_NAME,
  DEFAULT_ANNOUNCER_VOICE,
  DEFAULT_CHIME_PREROLL_MS,
  DEFAULT_DEDUPE_MS,
  ANNOUNCER_VOICES,
  ANNOUNCEMENT_CLIPS,
  PAUSE_REASON_PRESETS,
  sanitizePauseReason,
  normalizeAnnouncerVoice,
  getAnnouncerVoiceMeta,
  getNextAnnouncerVoice,
  getSelectedAnnouncerVoice,
  hasSavedLocalAnnouncerVoice,
  setSelectedAnnouncerVoice,
  getAnnouncementClipUrl,
  getAudioUnlockState,
  getLastAnnouncementPlayedAt,
  armRoomAudio,
  preloadAnnouncerVoice,
  revokePreloadedVoiceUrls,
  isAnnouncementDuplicate,
  matchAnnouncementClip,
  buildBlindAnnouncementClips,
  playAnnouncementClipDetailed,
  playAnnouncementClip,
  stopAnnouncementClip,
  resetAnnouncementDedupe,
  previewAnnouncerVoice,
};

export default announcementVoices;
