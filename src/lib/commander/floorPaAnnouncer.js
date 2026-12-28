/**
 * Floor PA / Text-to-Speech Announcer (Phase 5 - P5-18)
 *
 * Builds clean English (EN) and Spanish (ES) announcements for waitlist seat
 * calls and tournament blind level-ups/breaks, enforces venue quiet-hours
 * windows (default 23:00-09:00 venue local time) and opt-in mute state, and
 * safely invokes `window.speechSynthesis` only when available.
 */

export const SUPPORTED_PA_LANGUAGES = Object.freeze(['en', 'es']);
export const DEFAULT_QUIET_HOURS = Object.freeze({
  start: '23:00',
  end: '09:00',
});

function parseClockMinutes(hhmm, fallbackMinutes) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}

function getMinutesOfDay(now, timeZone) {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return 12 * 60;
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(date);
      const hourPart = Number(parts.find((p) => p.type === 'hour')?.value);
      const minPart = Number(parts.find((p) => p.type === 'minute')?.value);
      if (Number.isFinite(hourPart) && Number.isFinite(minPart)) {
        return (hourPart % 24) * 60 + minPart;
      }
    } catch {
      // Fall back to local time if timeZone string is unsupported
    }
  }
  return date.getHours() * 60 + date.getMinutes();
}

/**
 * Returns true when `now` falls inside the configured quiet-hours window.
 * Supports overnight wrap-around windows such as `23:00` to `09:00`.
 */
export function isWithinQuietHours(
  now = new Date(),
  { start = DEFAULT_QUIET_HOURS.start, end = DEFAULT_QUIET_HOURS.end, timeZone = null } = {},
) {
  const startMin = parseClockMinutes(start, 23 * 60);
  const endMin = parseClockMinutes(end, 9 * 60);
  if (startMin === endMin) return false;
  const currentMin = getMinutesOfDay(now, timeZone);
  if (startMin > endMin) {
    // Overnight window (e.g., 23:00 -> 09:00)
    return currentMin >= startMin || currentMin < endMin;
  }
  // Same-day window (e.g., 01:00 -> 06:00)
  return currentMin >= startMin && currentMin < endMin;
}

export function normalizePaLanguage(lang) {
  const raw = String(lang || 'en').trim().toLowerCase();
  if (raw.startsWith('es')) return 'es';
  return 'en';
}

/**
 * Builds an EN or ES waitlist seat-call announcement script.
 */
export function buildWaitlistSeatAnnouncement({
  playerName = 'Player',
  tableNumber = '',
  gameLabel = '',
  lang = 'en',
} = {}) {
  const safeLang = normalizePaLanguage(lang);
  const name = String(playerName || 'Player').trim().slice(0, 80) || 'Player';
  const table = String(tableNumber ?? '').trim();
  const game = String(gameLabel || '').trim().slice(0, 60);

  if (safeLang === 'es') {
    const gameClause = game ? ` de ${game}` : '';
    const tableClause = table ? ` en la Mesa ${table}` : '';
    return `Atencion sala de poker. ${name}, su asiento${gameClause} esta listo${tableClause}. Por favor pase al escritorio.`;
  }

  const gameClause = game ? ` for ${game}` : '';
  const tableClause = table ? ` at Table ${table}` : '';
  return `Attention poker room. ${name}, your seat${gameClause} is ready${tableClause}. Please check in at the brush desk.`;
}

/**
 * Builds an EN or ES tournament blind level-up or break announcement script.
 */
export function buildTournamentClockAnnouncement({
  eventType = 'level_up',
  tournamentName = '',
  level = null,
  smallBlind = null,
  bigBlind = null,
  ante = null,
  breakMinutes = null,
  lang = 'en',
} = {}) {
  const safeLang = normalizePaLanguage(lang);
  const namePrefix = tournamentName ? `${String(tournamentName).trim().slice(0, 80)}. ` : '';

  if (eventType === 'break_start') {
    const mins = Math.max(1, Math.round(Number(breakMinutes) || 10));
    if (safeLang === 'es') {
      return `${namePrefix}Jugadores, comienza un descanso de ${mins} minutos. Por favor regresen a sus asientos a tiempo.`;
    }
    return `${namePrefix}Players, we are now on a ${mins} minute break. Please return to your seats promptly.`;
  }

  if (eventType === 'break_end') {
    if (safeLang === 'es') {
      return `${namePrefix}El descanso ha terminado. Por favor tomen sus asientos. Repartidores, pueden continuar.`;
    }
    return `${namePrefix}Break is over. Players please take your seats. Dealers, you may pitch the cards.`;
  }

  const lvl = Number.isFinite(Number(level)) ? Number(level) : 1;
  const sb = Number.isFinite(Number(smallBlind)) ? Number(smallBlind) : null;
  const bb = Number.isFinite(Number(bigBlind)) ? Number(bigBlind) : null;
  const an = Number.isFinite(Number(ante)) && Number(ante) > 0 ? Number(ante) : null;

  if (safeLang === 'es') {
    const blindsPart = sb != null && bb != null
      ? ` Las ciegas ahora son ${sb} y ${bb}${an ? ` con ante de ${an}` : ''}.`
      : '';
    return `${namePrefix}Nivel ${lvl} ha comenzado.${blindsPart}`;
  }

  const blindsPart = sb != null && bb != null
    ? ` Blinds are now ${sb} and ${bb}${an ? ` with a ${an} ante` : ''}.`
    : '';
  return `${namePrefix}Level ${lvl} has begun.${blindsPart}`;
}

/**
 * Safely invokes `window.speechSynthesis` respecting opt-in mute and quiet hours.
 */
export function announceFloorPa({
  text,
  lang = 'en',
  muted = false,
  quietHours = DEFAULT_QUIET_HOURS,
  now = new Date(),
  timeZone = null,
  forceOverrideQuietHours = false,
  rate = 0.95,
  pitch = 1.0,
  volume = 1.0,
  speechSynthesisRef = undefined,
} = {}) {
  const safeLang = normalizePaLanguage(lang);
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    return { spoken: false, reason: 'empty_text', text: '', lang: safeLang };
  }
  if (muted === true) {
    return { spoken: false, reason: 'muted', text: cleanText, lang: safeLang };
  }
  if (
    !forceOverrideQuietHours
    && quietHours
    && isWithinQuietHours(now, { ...quietHours, timeZone })
  ) {
    return { spoken: false, reason: 'quiet_hours', text: cleanText, lang: safeLang };
  }

  const synth = speechSynthesisRef !== undefined
    ? speechSynthesisRef
    : (typeof window !== 'undefined' && window?.speechSynthesis ? window.speechSynthesis : null);

  if (!synth || typeof synth.speak !== 'function') {
    return { spoken: false, reason: 'speech_unavailable', text: cleanText, lang: safeLang };
  }

  const bcp47 = safeLang === 'es' ? 'es-ES' : 'en-US';
  const UtteranceCtor = typeof window !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function'
    ? window.SpeechSynthesisUtterance
    : null;

  const utterance = UtteranceCtor
    ? new UtteranceCtor(cleanText)
    : { text: cleanText };
  utterance.lang = bcp47;
  utterance.rate = Math.max(0.5, Math.min(2.0, Number(rate) || 0.95));
  utterance.pitch = Math.max(0.5, Math.min(2.0, Number(pitch) || 1.0));
  utterance.volume = Math.max(0, Math.min(1, Number(volume) || 1.0));

  try {
    synth.speak(utterance);
    return { spoken: true, reason: 'spoken', text: cleanText, lang: safeLang, locale: bcp47 };
  } catch {
    return { spoken: false, reason: 'speech_error', text: cleanText, lang: safeLang };
  }
}
