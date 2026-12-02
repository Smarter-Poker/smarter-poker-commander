/**
 * Club Commander Room PA Voice Announcer
 *
 * Web Speech API Text-to-Speech Room PA Pager with localStorage persistence
 * (`commander_pa_enabled`, default false), Web Audio chime pre-roll via
 * `soundEngine.playSeatCall()`, clean overlap cancellation, and safe SSR/no-TTS fallback.
 */
import { playSeatCall } from './soundEngine.js';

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

function speakText(text, options = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return false;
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
