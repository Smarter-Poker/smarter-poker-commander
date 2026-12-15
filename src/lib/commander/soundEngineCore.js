/**
 * Club Commander Shared Web Audio Sound Engine
 *
 * Single reusable AudioContext (prevents hitting the browser 6-context cap),
 * automatic resume on user gesture, global mute persistence in localStorage,
 * and synthesized Table Captain poker-room cues with zero external MP3 assets.
 */

const MUTE_KEY = 'commander_audio_muted';

let sharedCtx = null;
let lastKnownMuted = false;
let unsavedMuted = null;

export function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new Ctor();
    }
    if ((sharedCtx.state === 'suspended' || sharedCtx.state === 'interrupted') && typeof sharedCtx.resume === 'function') {
      sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

export function isAudioMuted() {
  if (typeof window === 'undefined') return false;
  // A rejected write must not let an older stored value undo this page's choice.
  if (unsavedMuted !== null) return unsavedMuted;
  try {
    lastKnownMuted = window.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    // Keep the last readable or explicitly chosen value while storage is blocked.
  }
  return lastKnownMuted;
}

export function setAudioMuted(muted) {
  if (typeof window === 'undefined') return false;
  const next = Boolean(muted);
  lastKnownMuted = next;
  try {
    window.localStorage.setItem(MUTE_KEY, next ? '1' : '0');
    unsavedMuted = null;
  } catch {
    unsavedMuted = next;
  }
  window.dispatchEvent(new CustomEvent('commander-audio-mute-change', { detail: { muted: next } }));
  return next;
}

export function toggleAudioMuted() {
  return setAudioMuted(!isAudioMuted());
}

/**
 * Play a sequence of synthesized notes through the singleton AudioContext.
 * @param {Array<{ freq: number, delay?: number, duration?: number, type?: OscillatorType, gain?: number, endFreq?: number }>} notes
 * @param {{ force?: boolean }} [options]
 */
export function playToneSequence(notes, options = {}) {
  if (!options.force && isAudioMuted()) return false;
  if (!Array.isArray(notes) || notes.length === 0) return false;
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    const now = ctx.currentTime;
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type || 'sine';
      const startAt = now + (note.delay || 0);
      const dur = Math.max(0.04, note.duration || 0.14);
      const endAt = startAt + dur;
      osc.frequency.setValueAtTime(note.freq, startAt);
      if (note.endFreq && typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
        osc.frequency.exponentialRampToValueAtTime(note.endFreq, endAt);
      }
      const peak = note.gain ?? 0.14;
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(peak, startAt + Math.min(0.015, dur / 2));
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
