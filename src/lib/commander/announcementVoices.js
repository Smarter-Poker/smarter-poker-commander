/**
 * Pre-Recorded Human Announcer Voices for Tournament Clocks & Room PA
 *
 * Provides 4 distinct studio-recorded human voices (Gideon, Helena, Fraser, Mateo)
 * served as static normalized MP3 clips under `/audio/announcements/<voice>/<clip>.mp3`.
 *
 * Features:
 *   - 22 standard tournament & room announcement clips per voice (88 MP3s, EN + ES)
 *   - Bilingual English-to-Spanish (`mateo`) clip chaining (`bilingualEs: true`)
 *   - Offline Cache Storage + in-memory Blob URL preloading (`preloadAnnouncerVoice`)
 *   - Browser autoplay lock detection & one-tap arming (`getAudioUnlockState`, `armRoomAudio`)
 *   - Chime-to-voice pre-roll sequencing (`delayMs`) with overlap cancellation
 *   - PA closed-caption bus emission & ambient audio ducking (`paQueueArbiter`)
 *   - Validated custom venue audio clip playback (`isValidCustomPaClipUrl`, `playCustomVenueAudioUrl`)
 *   - Event deduplication (`dedupeKey`) to prevent Realtime + poll double-fire
 *   - Shared `localStorage` persistence (`commander_announcer_voice`) & cross-tab sync
 */
import { PA_PRIORITY, emitPaCaption, setPaDucking } from './paQueueArbiter.js';
import {
  PA_CHIME_PRESETS,
  PA_EQ_PRESETS,
  applyRoomEqPreset,
  markAudioAutoplayBlocked,
  playPreAnnouncementChime,
} from './paAudioEnhancer.js';
import { resolveCachedAudioUrl } from './offlineAudioCache.js';

export { PA_CHIME_PRESETS, PA_EQ_PRESETS };

export const ANNOUNCER_VOICE_STORAGE_KEY = 'commander_announcer_voice';
export const ANNOUNCER_VOICE_EVENT = 'commander-announcer-voice-change';
export const AUDIO_LOCK_EVENT = 'commander-audio-lock-change';
export const ANNOUNCER_AUDIO_VERSION = '20261214v2';
export const VOICE_CACHE_NAME = 'commander-announcer-voices-v2';
export const DEFAULT_ANNOUNCER_VOICE = 'gideon';
export const DEFAULT_CHIME_PREROLL_MS = 350;
export const DEFAULT_DEDUPE_MS = 6000;
export const BILINGUAL_CHAIN_GAP_MS = 320;

export const ANNOUNCER_VOICES = Object.freeze([
  Object.freeze({
    id: 'gideon',
    label: 'Gideon',
    tagline: 'Commanding Broadcast Voice',
    lang: 'en',
    description: 'Deep, Authoritative Casino Tournament Announcer.',
  }),
  Object.freeze({
    id: 'helena',
    label: 'Helena',
    tagline: 'Polished Casino Announcer',
    lang: 'en',
    description: 'Crisp, Poised Poker Room Floor Announcer.',
  }),
  Object.freeze({
    id: 'fraser',
    label: 'Fraser',
    tagline: 'Energetic Floor Host',
    lang: 'en',
    description: 'Warm, High-Energy Tournament Host Voice.',
  }),
  Object.freeze({
    id: 'mateo',
    label: 'Mateo',
    tagline: 'Spanish Tournament Voice',
    lang: 'es',
    description: 'Authoritative Spanish Casino Tournament Announcer.',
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
  in_the_money: 'Congratulations Players, The Bubble Has Burst. You Are Now In The Money.',
  dinner_break: 'Attention Players, Dinner Break Has Started. Please Leave Your Chips Visible On The Table.',
  bag_and_tag: 'Attention Players, Play Has Concluded For Tonight. Please Bag And Tag Your Chips At Your Table.',
  color_up_now: 'Attention Dealers And Floor, Please Complete The Chip Race Now Before Play Resumes.',
  final_hands: 'Attention Players And Dealers, The Clock Is Stopped For The Final Hands Of The Night.',
  ten_seconds_warning: 'Ten Seconds Remaining In The Current Level.',
  seat_open: 'Seat Open. Floor, Please Assist With Table Balancing.',
  deal_discussion: 'Attention Players, The Tournament Clock Is Paused For A Final Table Deal Discussion.',
});

export const ANNOUNCEMENT_CLIPS_ES = Object.freeze({
  tournament_starting: 'Atención Jugadores, Bienvenidos Al Torneo. Barajen Y Repartan.',
  level_up: 'Atención Jugadores, Las Ciegas Han Subido. Nuevo Nivel En Curso.',
  one_minute_warning: 'Queda Un Minuto En El Nivel Actual.',
  clock_paused: 'Atención Jugadores, El Reloj Del Torneo Está En Pausa.',
  clock_resumed: 'Atención Jugadores, El Reloj Del Torneo Se Ha Reanudado. Barajen Y Repartan.',
  break_started: 'Atención Jugadores, Comienza El Descanso Del Torneo. Dejen Sus Fichas Visibles En La Mesa.',
  break_ending: 'Atención Jugadores, Quedan Dos Minutos De Descanso. Por Favor Regresen A Sus Asientos.',
  break_one_minute: 'Queda Un Minuto De Descanso. Jugadores, Por Favor Tomen Sus Asientos.',
  registration_closing: 'Atención Jugadores, El Registro Tardío Cierra Pronto. Última Llamada Para Entrar O Reingresar.',
  color_up: 'Atención Jugadores, Cambio De Denominación En Progreso. Apilen Sus Fichas Para El Cambio.',
  hand_for_hand: 'Atención Jugadores, Estamos Mano Por Mano. Dealers, Esperen Al Terminar La Mano Actual.',
  final_table: 'Felicidades Jugadores, Hemos Llegado A La Mesa Final. Por Favor Tomen Sus Asientos Asignados.',
  last_hand: 'Atención Dealers, Terminen La Mano Actual Y Repartan Tres Manos Más.',
  seats_open: 'Atención Jugadores De Póker, Hay Asientos Disponibles. Regístrense En El Mostrador Principal.',
  in_the_money: 'Felicidades Jugadores, La Burbuja Ha Estallado. Ya Están En Premios.',
  dinner_break: 'Atención Jugadores, Comienza El Descanso Para La Cena. Dejen Sus Fichas Visibles En La Mesa.',
  bag_and_tag: 'Atención Jugadores, El Juego Ha Concluido Por Esta Noche. Embolsen Y Etiqueten Sus Fichas En Su Mesa.',
  color_up_now: 'Atención Dealers Y Piso, Completen Ahora La Carrera De Fichas Antes De Reanudar El Juego.',
  final_hands: 'Atención Jugadores Y Dealers, El Reloj Se Ha Detenido Para Las Últimas Manos De La Noche.',
  ten_seconds_warning: 'Quedan Diez Segundos En El Nivel Actual.',
  seat_open: 'Asiento Libre. Personal De Piso, Por Favor Asistan Con El Balanceo De Mesas.',
  deal_discussion: 'Atención Jugadores, El Reloj Del Torneo Está En Pausa Para Discusión De Acuerdo En Mesa Final.',
});

export const PAUSE_REASON_PRESETS = Object.freeze([
  'Floor Ruling',
  'Chip Color-Up',
  'Table Redraw',
  'Dealer Change',
]);

const VOICE_IDS = new Set(ANNOUNCER_VOICES.map((v) => v.id));

let activeAudio = null;
let activeEndedListener = null;
let activeObjectUrlRevoke = null;
let pendingTimer = null;
let playSeq = 0;
let audioLockState = 'unknown'; // 'unknown' | 'armed' | 'locked'
let lastAnnouncementPlayedAt = null;
let duckingOwned = false;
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

export function resolveEffectiveAnnouncerVoice({
  urlVoice,
  zoneVoice,
  presetVoice,
  tournamentType,
  voiceByTournamentType,
  voiceByZone,
  tvZone,
  venueDefaultVoice,
  locale,
} = {}) {
  const pickValid = (v) => {
    const clean = String(v || '').trim().toLowerCase();
    return VOICE_IDS.has(clean) ? clean : null;
  };
  const lookupMap = (mapObj, key) => {
    if (!mapObj || typeof mapObj !== 'object' || key === undefined || key === null) return null;
    const rawKey = String(key).trim();
    if (!rawKey) return null;
    return pickValid(mapObj[rawKey] ?? mapObj[rawKey.toLowerCase()]);
  };

  const cleanLocale = String(locale || '').trim().toLowerCase();
  const localeVoice = (cleanLocale === 'es' || cleanLocale.startsWith('es-')) ? 'mateo' : null;

  return (
    pickValid(urlVoice)
    || pickValid(zoneVoice)
    || lookupMap(voiceByZone, tvZone)
    || pickValid(presetVoice)
    || lookupMap(voiceByTournamentType, tournamentType)
    || localeVoice
    || pickValid(venueDefaultVoice)
    || getSelectedAnnouncerVoice()
  );
}

export function getAnnouncementCaptionText(clipKey, voiceId) {
  const resolved = Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, clipKey)
    ? clipKey
    : matchAnnouncementClip(clipKey);
  if (!resolved) return '';
  const cleanVoice = String(voiceId || '').trim().toLowerCase();
  if (cleanVoice === 'mateo') {
    return ANNOUNCEMENT_CLIPS_ES[resolved] || ANNOUNCEMENT_CLIPS[resolved] || '';
  }
  return ANNOUNCEMENT_CLIPS[resolved] || '';
}

export function getAnnouncementClipUrl(voiceId, clipKey) {
  const safeVoice = normalizeAnnouncerVoice(voiceId);
  const safeClip = Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, clipKey) ? clipKey : null;
  if (!safeClip) return null;
  const prefix = (typeof process !== 'undefined' && process.env && process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX) || '';
  return `${prefix}/audio/announcements/${safeVoice}/${safeClip}.mp3?v=${ANNOUNCER_AUDIO_VERSION}`;
}

export function isValidCustomPaClipUrl(url) {
  if (typeof url !== 'string') return false;
  const clean = url.trim();
  if (!clean || clean.length > 512) return false;
  if (/[\u0000-\u001F\u007F\\]/.test(clean) || clean.includes('..')) return false;

  if (clean.startsWith('/audio/') && !clean.startsWith('//')) {
    try {
      const parsed = new URL(clean, 'https://commander.smarter.poker');
      if (parsed.origin !== 'https://commander.smarter.poker') return false;
      if (!parsed.pathname.startsWith('/audio/') || parsed.pathname.includes('..')) return false;
      return /\.(mp3|wav|ogg|m4a)$/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  if (/^https:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      if (parsed.protocol !== 'https:') return false;
      if (parsed.username || parsed.password) return false;
      if (!parsed.hostname || !parsed.hostname.includes('.')) return false;
      if (parsed.pathname.includes('..')) return false;
      return /\.(mp3|wav|ogg|m4a)$/i.test(parsed.pathname);
    } catch {
      return false;
    }
  }

  return false;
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

function attachAudioEndedHandler(audio, fn) {
  if (!audio) return;
  if (activeEndedListener && typeof audio.removeEventListener === 'function') {
    try { audio.removeEventListener('ended', activeEndedListener); } catch { /* ignore */ }
  }
  activeEndedListener = fn;
  audio.onended = fn;
  if (typeof audio.addEventListener === 'function' && fn) {
    try { audio.addEventListener('ended', fn, { once: true }); } catch { /* ignore */ }
  }
}

function engageDucking() {
  duckingOwned = true;
  setPaDucking(true);
}

function releaseDucking() {
  if (!duckingOwned) return;
  duckingOwned = false;
  setPaDucking(false);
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
          markAudioAutoplayBlocked(false);
        }).catch((err) => {
          if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
            setAudioLockState('locked');
            markAudioAutoplayBlocked(true);
          }
        });
      } else {
        setAudioLockState('armed');
        markAudioAutoplayBlocked(false);
      }
      unlocked = true;
    }
  } catch {
    // ignore HTMLAudio unlock failure
  }
  if (unlocked) {
    setAudioLockState('armed');
    markAudioAutoplayBlocked(false);
    preloadAnnouncerVoice(voiceId || getSelectedAnnouncerVoice()).catch(() => {});
  }
  return unlocked;
}

/**
 * Preload all 22 MP3 clips for the selected voice into Cache Storage (and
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
 * room announcement phrase to one of the 22 recorded clips. Returns `null`
 * for arbitrary custom free-text or personalized player-name seat calls so
 * callers can fall back to live SpeechSynthesis when needed.
 */
export function matchAnnouncementClip(textOrKey) {
  const raw = String(textOrKey || '').trim();
  if (!raw) return null;
  if (Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, raw)) {
    return raw;
  }
  const lowerRaw = raw.toLowerCase();
  for (const [key, esText] of Object.entries(ANNOUNCEMENT_CLIPS_ES)) {
    if (esText.toLowerCase() === lowerRaw) return key;
  }

  if (/\bdeal\s+discussion\b|\bicm\s+discussion\b|\bchop\s+discussion\b/i.test(raw)) {
    return 'deal_discussion';
  }
  if (/\b(?:ten|10)\s+seconds\s+(?:remaining|left)\b/i.test(raw)) {
    return 'ten_seconds_warning';
  }
  if (/\bone\s+minute\b.*\bbreak\b|\b1\s+min(?:ute)?\b.*\bbreak\b/i.test(raw)) {
    return 'break_one_minute';
  }
  if (/\bone\s+minute\s+(?:remaining|left)\b|\b1\s+minute\s+(?:remaining|left)\b/i.test(raw)) {
    return 'one_minute_warning';
  }
  if (/\bdinner\s+break\b/i.test(raw)) {
    return 'dinner_break';
  }
  if (/\bbreak\s+ending\b|\btwo\s+minutes\b.*\bbreak\b|\b2\s+minutes\b.*\bbreak\b|\breturn\s+to\s+your\s+seats\b/i.test(raw)) {
    return 'break_ending';
  }
  if (/\bbreak\s+has\s+started\b|\bbreak\s+time\b|\bscheduled\s+break\b|\bminute\s+break\b|\bon\s+break\b/i.test(raw)) {
    return 'break_started';
  }
  if (/\bin\s+the\s+money\b|\bbubble\s+has\s+burst\b/i.test(raw)) {
    return 'in_the_money';
  }
  if (/\bbag\s+and\s+tag\b|\bplay\s+has\s+concluded\s+for\s+tonight\b/i.test(raw)) {
    return 'bag_and_tag';
  }
  if (/\bchip\s+race\s+now\b|\bcomplete\s+the\s+chip\s+race\b/i.test(raw)) {
    return 'color_up_now';
  }
  if (/\bcolor[\s-]*up\b/i.test(raw)) {
    return 'color_up';
  }
  if (/\bregistration\s+(?:is\s+)?(?:closing|closed)\b|\blast\s+call\s+to\s+enter\b|\blate\s+reg(?:istration)?\b.*\b(?:closing|closed)\b/i.test(raw)) {
    return 'registration_closing';
  }
  if (/\bhand[\s-]*for[\s-]*hand\b/i.test(raw)) {
    return 'hand_for_hand';
  }
  if (/\bfinal\s+hands\s+of\s+the\s+night\b|\bclock\s+is\s+stopped\s+for\s+the\s+final\s+hands\b/i.test(raw)) {
    return 'final_hands';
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
  if (/^seat\s+open\b.*\btable\s+balancing\b/i.test(raw)) {
    return 'seat_open';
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

function revokeActiveObjectUrl() {
  if (typeof activeObjectUrlRevoke === 'function') {
    const fn = activeObjectUrlRevoke;
    activeObjectUrlRevoke = null;
    try { fn(); } catch { /* ignore */ }
  }
}

export function stopAnnouncementClip() {
  playSeq += 1;
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  revokeActiveObjectUrl();
  releaseDucking();
  if (!activeAudio) return;
  try {
    attachAudioEndedHandler(activeAudio, null);
    activeAudio.onerror = null;
    activeAudio.pause();
    activeAudio.currentTime = 0;
  } catch {
    // ignore media reset errors
  }
}

export const stopAnnouncementPlayback = stopAnnouncementClip;

export function resetAnnouncementDedupe() {
  stopAnnouncementClip();
  recentDedupeMap.clear();
  audioLockState = 'unknown';
  markAudioAutoplayBlocked(false);
  lastAnnouncementPlayedAt = null;
  activeAudio = null;
  activeEndedListener = null;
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
  if (options?.muted === true) return { played: false, suppressed: false, reason: 'muted' };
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

  const rawVol = typeof options?.volume === 'number' ? options.volume : 1.0;
  const safeVol = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1.0;
  const eqPreset = options?.eqPreset || 'standard';
  const chimePreset = options?.chimePreset || 'none';

  const delayMs = Number.isFinite(Number(options?.delayMs)) && Number(options.delayMs) > 0
    ? Math.min(2000, Math.round(Number(options.delayMs)))
    : 0;
  const priority = Number.isFinite(Number(options?.priority))
    ? Number(options.priority)
    : PA_PRIORITY.CLOCK_LEVEL;
  const shouldChainSpanish = options?.bilingualEs === true && voiceId !== 'mateo';

  stopAnnouncementClip();
  const seq = playSeq;

  if (chimePreset && chimePreset !== 'none') {
    playPreAnnouncementChime(chimePreset, { volume: safeVol });
  }

  const startSpanishChainedPlayback = (vol) => {
    if (seq !== playSeq) return;
    const esUrl = getAnnouncementClipUrl('mateo', resolvedClip);
    if (!esUrl || !activeAudio) {
      releaseDucking();
      return;
    }
    const audio = activeAudio;
    let esEnded = false;
    const onEsEnded = () => {
      if (esEnded || seq !== playSeq) return;
      esEnded = true;
      revokeActiveObjectUrl();
      releaseDucking();
    };
    const launchEs = (resolvedSrc, revokeFn) => {
      if (seq !== playSeq) {
        if (typeof revokeFn === 'function') revokeFn();
        return;
      }
      try {
        revokeActiveObjectUrl();
        activeObjectUrlRevoke = typeof revokeFn === 'function' ? revokeFn : null;
        audio.muted = false;
        applyRoomEqPreset(audio, eqPreset, { volume: vol });
        audio.src = resolvedSrc;
        if (!audio.readyState || audio.readyState > 0) {
          try { audio.currentTime = 0; } catch { /* Safari InvalidStateError */ }
        }
        attachAudioEndedHandler(audio, onEsEnded);
        audio.onerror = () => {
          if (seq !== playSeq) return;
          revokeActiveObjectUrl();
          releaseDucking();
        };
        const onEsStarted = () => {
          if (seq !== playSeq) return;
          recordAnnouncementPlayed('mateo', resolvedClip);
          markAudioAutoplayBlocked(false);
          engageDucking();
          emitPaCaption({
            text: getAnnouncementCaptionText(resolvedClip, 'mateo'),
            clipKey: resolvedClip,
            voiceId: 'mateo',
            priority,
          });
        };
        const esPlay = audio.play();
        if (esPlay && typeof esPlay.then === 'function') {
          esPlay.then(onEsStarted).catch((err) => {
            if (seq !== playSeq) return;
            if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
              setAudioLockState('locked');
              markAudioAutoplayBlocked(true);
            }
            revokeActiveObjectUrl();
            releaseDucking();
          });
        } else {
          onEsStarted();
        }
      } catch {
        revokeActiveObjectUrl();
        releaseDucking();
      }
    };

    if (preloadedBlobUrls.has(esUrl)) {
      launchEs(preloadedBlobUrls.get(esUrl), null);
    } else if (typeof window.caches !== 'undefined' && typeof window.caches.open === 'function') {
      resolveCachedAudioUrl(esUrl)
        .then((resolved) => launchEs(resolved.url || esUrl, resolved.fromCache ? resolved.revoke : null))
        .catch(() => launchEs(esUrl, null));
    } else {
      launchEs(esUrl, null);
    }
  };

  const startPlayback = () => {
    if (seq !== playSeq) return { played: false, suppressed: false, reason: 'superseded' };
    let errored = false;
    const fireErrorOnce = () => {
      if (errored || seq !== playSeq) return;
      errored = true;
      revokeActiveObjectUrl();
      releaseDucking();
      if (typeof options?.onError === 'function') {
        try { options.onError(); } catch { /* ignore */ }
      }
    };

    const launchPrimary = (resolvedSrc, revokeFn) => {
      if (seq !== playSeq) {
        if (typeof revokeFn === 'function') revokeFn();
        return { played: false, suppressed: false, reason: 'superseded' };
      }
      try {
        if (!activeAudio) {
          activeAudio = new AudioCtor();
        }
        const audio = activeAudio;
        revokeActiveObjectUrl();
        activeObjectUrlRevoke = typeof revokeFn === 'function' ? revokeFn : null;
        audio.muted = false;
        applyRoomEqPreset(audio, eqPreset, { volume: safeVol });
        audio.src = resolvedSrc;
        if (!audio.readyState || audio.readyState > 0) {
          try { audio.currentTime = 0; } catch { /* Safari InvalidStateError when readyState === 0 */ }
        }

        let primaryEnded = false;
        const onPrimaryEnded = () => {
          if (primaryEnded || seq !== playSeq) return;
          primaryEnded = true;
          revokeActiveObjectUrl();
          if (shouldChainSpanish) {
            pendingTimer = setTimeout(() => {
              pendingTimer = null;
              startSpanishChainedPlayback(safeVol);
            }, BILINGUAL_CHAIN_GAP_MS);
          } else {
            releaseDucking();
          }
        };

        attachAudioEndedHandler(audio, onPrimaryEnded);
        audio.onerror = () => fireErrorOnce();

        const onPrimaryStarted = () => {
          if (seq !== playSeq) return;
          recordAnnouncementPlayed(voiceId, resolvedClip);
          setAudioLockState('armed');
          markAudioAutoplayBlocked(false);
          engageDucking();
          emitPaCaption({
            text: options?.captionText || getAnnouncementCaptionText(resolvedClip, voiceId),
            clipKey: resolvedClip,
            voiceId,
            priority,
          });
        };

        const playResult = audio.play();
        if (playResult && typeof playResult.then === 'function') {
          playResult
            .then(onPrimaryStarted)
            .catch((err) => {
              if (seq !== playSeq) return;
              if (err && err.name === 'AbortError') return;
              if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
                setAudioLockState('locked');
                markAudioAutoplayBlocked(true);
              }
              fireErrorOnce();
            });
        } else {
          onPrimaryStarted();
        }
        return { played: true, suppressed: false, reason: 'ok' };
      } catch {
        fireErrorOnce();
        return { played: false, suppressed: false, reason: 'exception' };
      }
    };

    if (preloadedBlobUrls.has(url)) {
      return launchPrimary(preloadedBlobUrls.get(url), null);
    }
    if (typeof window.caches !== 'undefined' && typeof window.caches.open === 'function') {
      resolveCachedAudioUrl(url)
        .then((resolved) => launchPrimary(resolved.url || url, resolved.fromCache ? resolved.revoke : null))
        .catch(() => launchPrimary(url, null));
      return { played: true, suppressed: false, reason: 'ok' };
    }
    return launchPrimary(url, null);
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

export function playCustomVenueAudioUrl(
  url,
  {
    volume = 1,
    title = 'Floor Announcement',
    delayMs = 0,
    priority = PA_PRIORITY.CLOCK_LEVEL,
    eqPreset = 'standard',
    chimePreset = 'none',
    muted = false,
    onError,
  } = {}
) {
  if (muted === true) return { played: false, reason: 'muted' };
  if (!isValidCustomPaClipUrl(url)) return false;
  if (typeof window === 'undefined') return false;
  const AudioCtor = window.Audio;
  if (typeof AudioCtor !== 'function') return false;

  const cleanUrl = String(url).trim();
  const rawVol = Number(volume);
  const safeVol = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1.0;
  if (safeVol <= 0) return false;

  const safeDelay = Number.isFinite(Number(delayMs)) && Number(delayMs) > 0
    ? Math.min(2000, Math.round(Number(delayMs)))
    : 0;
  const captionTitle = String(title || 'Floor Announcement').replace(/\s+/g, ' ').trim() || 'Floor Announcement';

  stopAnnouncementClip();
  const seq = playSeq;

  if (chimePreset && chimePreset !== 'none') {
    playPreAnnouncementChime(chimePreset, { volume: safeVol });
  }

  const startCustom = () => {
    if (seq !== playSeq) return false;
    let errored = false;
    const handleErr = () => {
      if (errored || seq !== playSeq) return;
      errored = true;
      revokeActiveObjectUrl();
      releaseDucking();
      if (typeof onError === 'function') {
        try { onError(); } catch { /* ignore */ }
      }
    };

    const launchCustom = (resolvedSrc, revokeFn) => {
      if (seq !== playSeq) {
        if (typeof revokeFn === 'function') revokeFn();
        return false;
      }
      try {
        if (!activeAudio) {
          activeAudio = new AudioCtor();
        }
        const audio = activeAudio;
        revokeActiveObjectUrl();
        activeObjectUrlRevoke = typeof revokeFn === 'function' ? revokeFn : null;
        audio.muted = false;
        applyRoomEqPreset(audio, eqPreset, { volume: safeVol });
        audio.src = resolvedSrc;
        if (!audio.readyState || audio.readyState > 0) {
          try { audio.currentTime = 0; } catch { /* Safari InvalidStateError */ }
        }
        let ended = false;
        attachAudioEndedHandler(audio, () => {
          if (ended || seq !== playSeq) return;
          ended = true;
          revokeActiveObjectUrl();
          releaseDucking();
        });
        audio.onerror = handleErr;

        const onStarted = () => {
          if (seq !== playSeq) return;
          recordAnnouncementPlayed('custom', 'custom_clip');
          setAudioLockState('armed');
          markAudioAutoplayBlocked(false);
          engageDucking();
          emitPaCaption({
            text: captionTitle,
            clipKey: 'custom_clip',
            voiceId: null,
            priority,
          });
        };

        const res = audio.play();
        if (res && typeof res.then === 'function') {
          res.then(onStarted).catch((err) => {
            if (seq !== playSeq) return;
            if (err && err.name === 'AbortError') return;
            if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
              setAudioLockState('locked');
              markAudioAutoplayBlocked(true);
            }
            handleErr();
          });
        } else {
          onStarted();
        }
        return true;
      } catch {
        handleErr();
        return false;
      }
    };

    if (typeof window.caches !== 'undefined' && typeof window.caches.open === 'function') {
      resolveCachedAudioUrl(cleanUrl)
        .then((resolved) => launchCustom(resolved.url || cleanUrl, resolved.fromCache ? resolved.revoke : null))
        .catch(() => launchCustom(cleanUrl, null));
      return true;
    }
    return launchCustom(cleanUrl, null);
  };

  if (safeDelay > 0) {
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      startCustom();
    }, safeDelay);
    return true;
  }

  return startCustom();
}

export function previewAnnouncerVoice(voiceId, clipKey = 'tournament_starting') {
  const safeVoice = normalizeAnnouncerVoice(voiceId);
  setAudioLockState('armed');
  preloadAnnouncerVoice(safeVoice).catch(() => {});
  return playAnnouncementClip(clipKey, { voiceId: safeVoice, volume: 1.0 });
}

const announcementVoices = {
  PA_CHIME_PRESETS,
  PA_EQ_PRESETS,
  ANNOUNCER_VOICE_STORAGE_KEY,
  ANNOUNCER_VOICE_EVENT,
  AUDIO_LOCK_EVENT,
  ANNOUNCEMENT_PLAYED_EVENT,
  ANNOUNCER_AUDIO_VERSION,
  VOICE_CACHE_NAME,
  DEFAULT_ANNOUNCER_VOICE,
  DEFAULT_CHIME_PREROLL_MS,
  DEFAULT_DEDUPE_MS,
  BILINGUAL_CHAIN_GAP_MS,
  ANNOUNCER_VOICES,
  ANNOUNCEMENT_CLIPS,
  ANNOUNCEMENT_CLIPS_ES,
  PAUSE_REASON_PRESETS,
  sanitizePauseReason,
  normalizeAnnouncerVoice,
  getAnnouncerVoiceMeta,
  getNextAnnouncerVoice,
  getSelectedAnnouncerVoice,
  hasSavedLocalAnnouncerVoice,
  setSelectedAnnouncerVoice,
  resolveEffectiveAnnouncerVoice,
  getAnnouncementCaptionText,
  getAnnouncementClipUrl,
  isValidCustomPaClipUrl,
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
  playCustomVenueAudioUrl,
  stopAnnouncementClip,
  stopAnnouncementPlayback,
  resetAnnouncementDedupe,
  previewAnnouncerVoice,
};

export default announcementVoices;
