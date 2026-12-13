/**
 * Club Commander Room PA Voice Announcer
 *
 * Pre-recorded studio human announcer voices (Gideon, Helena, Fraser) for
 * standard tournament clock & room announcements, with Web Speech API
 * Text-to-Speech fallback for personalized seat calls and custom floor text.
 * Persists enable state in `localStorage` (`commander_pa_enabled`, default false)
 * and pairs with Web Audio chime pre-roll via `soundEngine.playSeatCall()`.
 */
import { playSeatCall } from './soundEngine.js';
import {
  DEFAULT_CHIME_PREROLL_MS,
  getSelectedAnnouncerVoice,
  matchAnnouncementClip,
  playAnnouncementClip,
  stopAnnouncementClip,
} from './announcementVoices.js';

const PA_ENABLED_KEY = 'commander_pa_enabled';

export function isPaEnabled() {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(PA_ENABLED_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function setPaEnabled(enabled) {
  if (typeof window === 'undefined') return false;
  const next = Boolean(enabled);
  try {
    window.localStorage.setItem(PA_ENABLED_KEY, next ? '1' : '0');
    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('commander-pa-enabled-change', { detail: { enabled: next } }));
    }
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function togglePaEnabled() {
  return setPaEnabled(!isPaEnabled());
}

function speakWithSynthesis(cleanText, options = {}) {
  const synth = window.speechSynthesis;
  const UtteranceCtor = window.SpeechSynthesisUtterance;
  if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') {
    return false;
  }

  try {
    if (typeof synth.cancel === 'function') {
      synth.cancel();
    }
    const utterance = new UtteranceCtor(cleanText);
    utterance.lang = options?.lang || 'en-US';
    utterance.rate = typeof options?.rate === 'number' ? options.rate : 0.96;
    utterance.pitch = typeof options?.pitch === 'number' ? options.pitch : 1.0;
    utterance.volume = typeof options?.volume === 'number' ? options.volume : 1.0;
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

function speakText(text, options = {}) {
  const cleanText = String(text || '').trim();
  const explicitClip = options?.clipKey ? matchAnnouncementClip(options.clipKey) : null;
  if (!cleanText && !explicitClip) return false;
  if (typeof window === 'undefined') return false;

  const force = Boolean(options?.force);
  if (!force && !isPaEnabled()) return false;

  const shouldChime = options?.playChime !== false;
  if (shouldChime) {
    try {
      playSeatCall({ force });
    } catch {
      // ignore audio errors
    }
  }

  const clipKey = explicitClip || (options?.preferClip !== false ? matchAnnouncementClip(cleanText) : null);
  if (clipKey && options?.disablePreRecorded !== true) {
    const synth = window.speechSynthesis;
    if (synth && typeof synth.cancel === 'function') {
      try { synth.cancel(); } catch { /* ignore */ }
    }
    const chimeDelayMs = shouldChime
      ? (typeof options?.chimeDelayMs === 'number' ? options.chimeDelayMs : DEFAULT_CHIME_PREROLL_MS)
      : 0;
    const played = playAnnouncementClip(clipKey, {
      voiceId: options?.voiceId || getSelectedAnnouncerVoice(),
      volume: typeof options?.volume === 'number' ? options.volume : 1.0,
      delayMs: chimeDelayMs,
      dedupeKey: options?.dedupeKey,
      dedupeMs: options?.dedupeMs,
      onError: cleanText ? () => speakWithSynthesis(cleanText, options) : undefined,
    });
    if (played) return true;
  } else {
    stopAnnouncementClip();
  }

  if (!cleanText) return false;
  return speakWithSynthesis(cleanText, options);
}

export function announceCustom(text, options = {}) {
  return speakText(text, options);
}

export function announceSeatReady(params = {}, options = {}) {
  const {
    playerName,
    tableNumber,
    gameLabel,
    stakes,
    force: paramForce,
  } = params || {};

  const force = Boolean(options?.force ?? paramForce);
  const name = String(playerName || 'Player').trim() || 'Player';
  const rawLabel = String(gameLabel || '').trim();
  const rawStakes = String(stakes || '').trim();

  let gameDisplay = rawLabel;
  if (rawStakes) {
    if (!gameDisplay) {
      gameDisplay = rawStakes;
    } else if (!gameDisplay.toLowerCase().includes(rawStakes.toLowerCase())) {
      gameDisplay = `${gameDisplay} ${rawStakes}`.trim();
    }
  }

  const hasTable = tableNumber !== undefined && tableNumber !== null && String(tableNumber).trim() !== '';
  let message = '';
  if (hasTable && gameDisplay) {
    message = `${name}, Your Seat Is Ready At Table ${tableNumber} For ${gameDisplay}.`;
  } else if (hasTable) {
    message = `${name}, Your Seat Is Ready At Table ${tableNumber}.`;
  } else if (gameDisplay) {
    message = `${name}, Your Seat Is Ready For ${gameDisplay}.`;
  } else {
    message = `${name}, Your Seat Is Ready. Please Report To The Brush Desk.`;
  }

  return speakText(message, {
    ...options,
    force,
  });
}

const paAnnouncer = {
  isPaEnabled,
  setPaEnabled,
  togglePaEnabled,
  announceSeatReady,
  announceCustom,
};

export default paAnnouncer;
