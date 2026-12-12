/**
 * Opt-In Per-TV Audio Chimes & Voice Callouts
 *
 * Uses Commander's singleton Web Audio synthesizer (zero external MP3 files,
 * handles browser autoplay restrictions gracefully without throwing) and
 * optional window.speechSynthesis callouts when explicitly enabled in
 * commander_table_displays.config (`audio_chimes` / `voice_callouts`,
 * both defaulting to false).
 */
import { playToneSequence } from './soundEngine';

const TV_CHIME_NOTES = Object.freeze({
  high_hand: [
    { freq: 587.33, delay: 0, duration: 0.14, type: 'sine', gain: 0.14 },
    { freq: 880, delay: 0.12, duration: 0.22, type: 'sine', gain: 0.16 },
    { freq: 1174.66, delay: 0.26, duration: 0.3, type: 'sine', gain: 0.16 },
  ],
  bbj: [
    { freq: 987.77, delay: 0, duration: 0.14, type: 'triangle', gain: 0.16 },
    { freq: 1318.51, delay: 0.14, duration: 0.14, type: 'triangle', gain: 0.16 },
    { freq: 1567.98, delay: 0.28, duration: 0.32, type: 'triangle', gain: 0.18 },
  ],
  table_break: [
    { freq: 659.25, delay: 0, duration: 0.15, type: 'sine', gain: 0.14 },
    { freq: 523.25, delay: 0.16, duration: 0.22, type: 'sine', gain: 0.14 },
  ],
  dealer_push: [
    { freq: 783.99, delay: 0, duration: 0.12, type: 'sine', gain: 0.13 },
    { freq: 1046.5, delay: 0.14, duration: 0.18, type: 'sine', gain: 0.14 },
  ],
  announcement: [
    { freq: 659.25, delay: 0, duration: 0.14, type: 'sine', gain: 0.14 },
    { freq: 880, delay: 0.14, duration: 0.2, type: 'sine', gain: 0.15 },
  ],
});

/** Extracts per-TV opt-in audio flags; both default to false. */
export function getTvAudioPrefs(deviceConfig) {
  const cfg = deviceConfig?.config && typeof deviceConfig.config === 'object'
    ? deviceConfig.config
    : (deviceConfig && typeof deviceConfig === 'object' ? deviceConfig : {});
  return {
    audioChimes: cfg.audio_chimes === true,
    voiceCallouts: cfg.voice_callouts === true,
  };
}

/** True when a room designated a Primary Audio TV and this TV is a secondary screen. */
export function isTvSecondaryAudioMuted(deviceConfig) {
  const cfg = deviceConfig?.config && typeof deviceConfig.config === 'object'
    ? deviceConfig.config
    : (deviceConfig && typeof deviceConfig === 'object' ? deviceConfig : {});
  return cfg.primary_audio_only === true && cfg.primary_audio !== true;
}

function isUrlMuted() {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search || '');
    const m = params.get('muted');
    return m === '1' || m === 'true';
  } catch {
    return false;
  }
}

/**
 * Play a synthesized Web Audio chime when enabled.
 * Safe under SSR, missing Web Audio API, or suspended autoplay policies.
 */
export function playTvChime(eventType = 'announcement', { enabled = false } = {}) {
  if (!enabled) return false;
  if (typeof window === 'undefined') return false;
  const notes = TV_CHIME_NOTES[String(eventType || 'announcement').toLowerCase()] || TV_CHIME_NOTES.announcement;
  try {
    return Boolean(playToneSequence(notes, { force: true }));
  } catch {
    return false;
  }
}

/**
 * Speak a short room callout via window.speechSynthesis when enabled.
 * Never throws when speechSynthesis is unavailable or blocked.
 */
export function speakTvCallout(text, { enabled = false, rate = 0.98, pitch = 1.0 } = {}) {
  if (!enabled) return false;
  const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
  if (!clean) return false;
  if (typeof window === 'undefined') return false;
  const synth = window.speechSynthesis;
  const UtteranceCtor = window.SpeechSynthesisUtterance;
  if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') {
    return false;
  }
  try {
    if (typeof synth.cancel === 'function') synth.cancel();
    const utterance = new UtteranceCtor(clean);
    utterance.rate = Number.isFinite(Number(rate)) ? Math.min(1.4, Math.max(0.7, Number(rate))) : 0.98;
    utterance.pitch = Number.isFinite(Number(pitch)) ? Math.min(1.4, Math.max(0.7, Number(pitch))) : 1.0;
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/** Pure formatter for room TV voice callouts. */
export function buildTvCalloutText(eventType, details = {}) {
  const kind = String(eventType || '').toLowerCase();
  const d = details && typeof details === 'object' ? details : {};
  if (kind === 'high_hand') {
    const hand = String(d.hand || d.headline || 'New High Hand').trim();
    const tablePart = d.tableNumber ? ` at Table ${d.tableNumber}` : '';
    const rawPrize = d.prizeAmount !== undefined && d.prizeAmount !== null && d.prizeAmount !== ''
      ? d.prizeAmount
      : d.amount;
    const prizeText = rawPrize !== undefined && rawPrize !== null ? String(rawPrize).trim() : '';
    const prizeNum = Number(prizeText.replace(/[$,\s]/g, ''));
    const prizePart = Number.isFinite(prizeNum) && prizeNum > 0
      ? ` for $${prizeNum.toLocaleString('en-US')}`
      : (prizeText ? ` for ${prizeText}` : '');
    return `New High Hand Leader: ${hand}${tablePart}${prizePart}.`;
  }
  if (kind === 'bbj') {
    const rawAmt = d.amount !== undefined && d.amount !== null && d.amount !== ''
      ? d.amount
      : d.prizeAmount;
    const amountPart = rawAmt ? ` ${String(rawAmt).trim()}.` : '';
    return `Bad Beat Jackpot Alert.${amountPart} All Qualifying Tables Hold Action For Floor Verification.`;
  }
  if (kind === 'table_break') {
    const tbl = d.tableNumber ? `Table ${d.tableNumber}` : 'A Table';
    return `${tbl} Is Breaking Now. Please Follow Floor Seating Instructions.`;
  }
  if (kind === 'dealer_push') {
    const tablePart = d.tableNumber ? ` At Table ${d.tableNumber}` : '';
    return `Dealer Rotation Push Is Due${tablePart}.`;
  }
  return String(d.headline || d.message || '').trim();
}

/**
 * Trigger opt-in TV chime and/or voice callout according to paired TV config.
 */
export function triggerTvAudioAlert(eventType, details, deviceConfig) {
  if (isUrlMuted()) return { chimed: false, spoken: false };
  if (isTvSecondaryAudioMuted(deviceConfig)) return { chimed: false, spoken: false };
  const { audioChimes, voiceCallouts } = getTvAudioPrefs(deviceConfig);
  const chimed = audioChimes ? playTvChime(eventType, { enabled: true }) : false;
  const spoken = voiceCallouts
    ? speakTvCallout(buildTvCalloutText(eventType, details), { enabled: true })
    : false;
  return { chimed, spoken };
}

export default {
  getTvAudioPrefs,
  isTvSecondaryAudioMuted,
  playTvChime,
  speakTvCallout,
  buildTvCalloutText,
  triggerTvAudioAlert,
};
