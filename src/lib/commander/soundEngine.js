/**
 * Club Commander Shared Web Audio Sound Engine
 *
 * Single reusable AudioContext (prevents hitting the browser 6-context cap),
 * automatic resume on user gesture, global mute persistence in localStorage,
 * and synthesized Table Captain poker-room cues with zero external MP3 assets.
 */

const MUTE_KEY = 'commander_audio_muted';

let sharedCtx = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new Ctor();
    }
    if (sharedCtx.state === 'suspended' && typeof sharedCtx.resume === 'function') {
      sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

export function isAudioMuted() {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAudioMuted(muted) {
  if (typeof window === 'undefined') return false;
  const next = Boolean(muted);
  try {
    window.localStorage.setItem(MUTE_KEY, next ? '1' : '0');
    window.dispatchEvent(new CustomEvent('commander-audio-mute-change', { detail: { muted: next } }));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

export function toggleAudioMuted() {
  return setAudioMuted(!isAudioMuted());
}

/**
 * Play a sequence of synthesized notes through the singleton AudioContext.
 * @param {Array<{ freq: number, delay: number, duration: number, type?: OscillatorType, gain?: number }>} notes
 * @param {{ force?: boolean }} [options]
 */
function playToneSequence(notes, options = {}) {
  if (!options.force && isAudioMuted()) return false;
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    const now = ctx.currentTime;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type || 'sine';
      osc.frequency.setValueAtTime(note.freq, now + (note.delay || 0));
      const peak = note.gain ?? 0.14;
      const startAt = now + (note.delay || 0);
      const endAt = startAt + Math.max(0.04, note.duration || 0.14);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(endAt + 0.01);
    }
    return true;
  } catch {
    return false;
  }
}

/** Pleasant two-tone chime when calling a player to a seat. */
export function playSeatCall(options) {
  return playToneSequence([
    { freq: 659.25, delay: 0, duration: 0.14, type: 'sine', gain: 0.14 },
    { freq: 880, delay: 0.12, duration: 0.22, type: 'sine', gain: 0.16 },
  ], options);
}

/** Crisp triple alert ping for Urgent / High Priority Floor Calls. */
export function playUrgentFloorCall(options) {
  return playToneSequence([
    { freq: 987.77, delay: 0, duration: 0.11, type: 'triangle', gain: 0.16 },
    { freq: 1174.66, delay: 0.13, duration: 0.11, type: 'triangle', gain: 0.16 },
    { freq: 1318.51, delay: 0.26, duration: 0.22, type: 'triangle', gain: 0.18 },
  ], options);
}

/** 60-second / low-time tournament clock warning chime. */
export function playClockWarning(options) {
  return playToneSequence([
    { freq: 880, delay: 0, duration: 0.16, type: 'sine', gain: 0.15 },
    { freq: 880, delay: 0.2, duration: 0.16, type: 'sine', gain: 0.15 },
  ], options);
}

/** Tournament blind level expiration two-tone horn. */
export function playLevelEnd(options) {
  return playToneSequence([
    { freq: 523.25, delay: 0, duration: 0.22, type: 'triangle', gain: 0.18 },
    { freq: 783.99, delay: 0.24, duration: 0.36, type: 'triangle', gain: 0.2 },
  ], options);
}

/** Subtle crisp confirmation ding for Cashier & Desk transactions. */
export function playSuccess(options) {
  return playToneSequence([
    { freq: 880, delay: 0, duration: 0.08, type: 'sine', gain: 0.12 },
    { freq: 1318.51, delay: 0.08, duration: 0.15, type: 'sine', gain: 0.12 },
  ], options);
}

/** Close shared context cleanly (for tests or explicit teardown). */
export function closeAudioContext() {
  if (sharedCtx && sharedCtx.state !== 'closed' && typeof sharedCtx.close === 'function') {
    sharedCtx.close().catch(() => {});
  }
  sharedCtx = null;
}

const soundEngine = {
  isAudioMuted,
  setAudioMuted,
  toggleAudioMuted,
  playSeatCall,
  playUrgentFloorCall,
  playClockWarning,
  playLevelEnd,
  playSuccess,
  closeAudioContext,
};

export default soundEngine;
