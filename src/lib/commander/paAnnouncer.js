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
  isAnnouncementDuplicate,
  matchAnnouncementClip,
  playAnnouncementClipDetailed,
  stopAnnouncementClip,
} from './announcementVoices.js';

let pendingTtsTimer = null;
let ttsSeq = 0;

function cancelPendingTts() {
  ttsSeq += 1;
  if (pendingTtsTimer) {
    clearTimeout(pendingTtsTimer);
    pendingTtsTimer = null;
  }
}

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

  const runSpeak = () => {
    try {
      if (typeof synth.cancel === 'function') {
        synth.cancel();
      }
      const utterance = new UtteranceCtor(cleanText);
      utterance.lang = options?.lang || 'en-US';
      utterance.rate = Number.isFinite(Number(options?.rate)) ? Math.min(1.5, Math.max(0.5, Number(options.rate))) : 0.96;
      utterance.pitch = Number.isFinite(Number(options?.pitch)) ? Math.min(2, Math.max(0.5, Number(options.pitch))) : 1.0;
      const rawVol = typeof options?.volume === 'number' ? options.volume : 1.0;
      utterance.volume = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1.0;
      synth.speak(utterance);
      return true;
    } catch {
      return false;
    }
  };

  cancelPendingTts();
  const delayMs = Number.isFinite(Number(options?.delayMs)) && Number(options.delayMs) > 0
    ? Math.min(2000, Math.round(Number(options.delayMs)))
    : 0;
  if (delayMs > 0) {
    const seq = ttsSeq;
    pendingTtsTimer = setTimeout(() => {
      pendingTtsTimer = null;
      if (seq !== ttsSeq) return;
      runSpeak();
    }, delayMs);
    return true;
  }

  return runSpeak();
}

function speakText(text, options = {}) {
  const cleanText = String(text || '').trim();
  const explicitClip = options?.clipKey ? matchAnnouncementClip(options.clipKey) : null;
  if (!cleanText && !explicitClip) return false;
  if (typeof window === 'undefined') return false;

  const force = Boolean(options?.force);
  if (!force && !isPaEnabled()) return false;

  const rawVol = typeof options?.volume === 'number' ? options.volume : 1.0;
  const safeVolume = Number.isFinite(rawVol) ? Math.min(1, Math.max(0, rawVol)) : 1.0;
  if (safeVolume <= 0) return false;

  if (options?.dedupeKey && isAnnouncementDuplicate(options.dedupeKey, options?.dedupeMs)) {
    return false;
  }

  const shouldChime = options?.playChime !== false;
  if (shouldChime) {
    try {
      playSeatCall({ force });
    } catch {
      // ignore audio errors
    }
  }

  const effectiveDelayMs = Number.isFinite(Number(options?.delayMs)) && Number(options.delayMs) >= 0
    ? Math.round(Number(options.delayMs))
    : (shouldChime
      ? (typeof options?.chimeDelayMs === 'number' ? options.chimeDelayMs : DEFAULT_CHIME_PREROLL_MS)
      : 0);

  const clipKey = explicitClip || (options?.preferClip !== false ? matchAnnouncementClip(cleanText) : null);
  if (clipKey && options?.disablePreRecorded !== true) {
    cancelPendingTts();
    const synth = window.speechSynthesis;
    if (synth && typeof synth.cancel === 'function') {
      try { synth.cancel(); } catch { /* ignore */ }
    }
    const result = playAnnouncementClipDetailed(clipKey, {
      voiceId: options?.voiceId || getSelectedAnnouncerVoice(),
      volume: safeVolume,
      delayMs: effectiveDelayMs,
      dedupeKey: options?.dedupeKey,
      dedupeMs: options?.dedupeMs,
      onError: cleanText ? () => speakWithSynthesis(cleanText, { ...options, volume: safeVolume, delayMs: 0 }) : undefined,
    });
    if (result.suppressed) return false;
    if (result.played) return true;
  } else {
    stopAnnouncementClip();
  }

  if (!cleanText) return false;
  const ttsDelayMs = Number.isFinite(Number(options?.delayMs)) && Number(options.delayMs) > 0
    ? Math.round(Number(options.delayMs))
    : 0;
  return speakWithSynthesis(cleanText, { ...options, volume: safeVolume, delayMs: ttsDelayMs });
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
    preferClip: false,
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
