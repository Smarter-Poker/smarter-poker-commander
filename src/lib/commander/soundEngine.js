// The kiosk needs immediate tap feedback and the same mute state as other
// surfaces. Keep the full set of room sound packs out of its initial bundle.
import {
  isAudioMuted, setAudioMuted, toggleAudioMuted, playToneSequence,
  playClockWarning, playLevelEnd, playSuccess, closeAudioContext,
} from './soundEngineCore.js';

export {
  isAudioMuted, setAudioMuted, toggleAudioMuted, playToneSequence,
  playClockWarning, playLevelEnd, playSuccess, closeAudioContext,
};
export { getAudioContext } from './soundEngineCore.js';

/**
 * Play a single synthesized tone through the singleton AudioContext.
 */
export function playTone({
  freq = 880,
  duration = 0.2,
  delay = 0,
  type = 'sine',
  gain = 0.16,
  force = false,
} = {}) {
  return playToneSequence([{ freq, duration, delay, type, gain }], { force });
}

/**
 * Play a named tournament clock sound pack cue through the singleton AudioContext.
 * Supports: 'classic', 'modern', 'casino', 'chime', 'bell', 'horn', 'gong', 'arcade', 'voice', 'silent'.
 */
export function playSoundPack(pack = 'classic', event = 'level_end', options = {}) {
  const normalizedPack = String(pack || 'classic').toLowerCase();
  if (normalizedPack === 'silent') return true;

  const baseFreq =
    event === 'break'
      ? 660
      : event === 'final' || event === 'final_table'
        ? 880
        : event === 'warning'
          ? 783.99
          : 523.25;

  if (normalizedPack === 'chime' || normalizedPack === 'voice') {
    return playToneSequence([
      { freq: baseFreq, delay: 0, duration: 0.35, type: 'sine', gain: 0.22 },
      { freq: baseFreq * 1.25, delay: 0.15, duration: 0.38, type: 'sine', gain: 0.22 },
      { freq: baseFreq * 1.5, delay: 0.3, duration: 0.5, type: 'sine', gain: 0.24 },
    ], options);
  }

  if (normalizedPack === 'bell') {
    return playToneSequence([
      { freq: baseFreq * 1.5, delay: 0, duration: 0.9, type: 'triangle', gain: 0.24 },
      { freq: baseFreq * 3, delay: 0, duration: 0.65, type: 'sine', gain: 0.12 },
    ], options);
  }

  if (normalizedPack === 'arcade') {
    return playToneSequence([
      { freq: baseFreq * 0.85, delay: 0, duration: 0.12, type: 'square', gain: 0.15 },
      { freq: baseFreq * 1.2, delay: 0.11, duration: 0.12, type: 'square', gain: 0.15 },
      { freq: baseFreq * 1.5, delay: 0.22, duration: 0.12, type: 'square', gain: 0.16 },
      { freq: baseFreq * 2, delay: 0.33, duration: 0.22, type: 'square', gain: 0.17 },
    ], options);
  }

  if (normalizedPack === 'modern') {
    return playToneSequence([
      { freq: baseFreq * 1.12, delay: 0, duration: 0.18, type: 'triangle', gain: 0.18 },
      { freq: baseFreq * 1.68, delay: 0.15, duration: 0.3, type: 'sine', gain: 0.2 },
    ], options);
  }

  if (normalizedPack === 'casino') {
    return playToneSequence([
      { freq: baseFreq, delay: 0, duration: 0.14, type: 'triangle', gain: 0.18 },
      { freq: baseFreq * 1.25, delay: 0.11, duration: 0.14, type: 'triangle', gain: 0.18 },
      { freq: baseFreq * 1.5, delay: 0.22, duration: 0.14, type: 'triangle', gain: 0.18 },
      { freq: baseFreq * 2, delay: 0.33, duration: 0.36, type: 'sine', gain: 0.22 },
    ], options);
  }

  if (normalizedPack === 'horn') {
    return playToneSequence([
      { freq: baseFreq * 0.5, delay: 0, duration: 0.3, type: 'sawtooth', gain: 0.16 },
      { freq: baseFreq * 0.75, delay: 0.34, duration: 0.45, type: 'sawtooth', gain: 0.18 },
    ], options);
  }

  if (normalizedPack === 'gong') {
    return playToneSequence([
      { freq: baseFreq * 0.375, delay: 0, duration: 1.0, type: 'triangle', gain: 0.24 },
      { freq: baseFreq * 0.56, delay: 0.02, duration: 0.85, type: 'sine', gain: 0.14 },
    ], options);
  }

  // Default: 'classic'
  return playToneSequence([
    { freq: baseFreq, delay: 0, duration: 0.24, type: 'sine', gain: 0.2 },
    { freq: baseFreq * 1.25, delay: 0.22, duration: 0.42, type: 'sine', gain: 0.22 },
  ], options);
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

const soundEngine = {
  isAudioMuted,
  setAudioMuted,
  toggleAudioMuted,
  playTone,
  playToneSequence,
  playSoundPack,
  playSeatCall,
  playUrgentFloorCall,
  playClockWarning,
  playLevelEnd,
  playSuccess,
  closeAudioContext,
};

export default soundEngine;
