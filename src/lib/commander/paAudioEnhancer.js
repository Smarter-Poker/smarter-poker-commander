/**
 * Club Commander PA Audio Enhancer
 *
 * Provides room-acoustic EQ presets, pre-announcement chime synthesis via the
 * shared soundEngine AudioContext (zero duplicate context leaks), volume
 * normalization, and browser autoplay-block state tracking + gesture unlock.
 */
import { playToneSequence } from './soundEngine.js';

export const PA_EQ_PRESETS = Object.freeze([
  Object.freeze({
    id: 'standard',
    label: 'Standard',
    description: 'Flat Studio Response For Quiet Rooms.',
  }),
  Object.freeze({
    id: 'crowded_room',
    label: 'Crowded Room',
    description: 'High-Pass Filter And 2.8 kHz Vocal Presence Boost.',
  }),
  Object.freeze({
    id: 'large_hall',
    label: 'Large Hall',
    description: '2.2 kHz Clarity Boost With Gentle Dynamics Compression.',
  }),
]);

export const PA_CHIME_PRESETS = Object.freeze([
  Object.freeze({
    id: 'none',
    label: 'None',
    description: 'Voice Only With No Pre-Announcement Chime.',
  }),
  Object.freeze({
    id: 'classic_chime',
    label: 'Classic Chime',
    description: 'Warm Ascending Three-Tone Poker Room Chime.',
  }),
  Object.freeze({
    id: 'wsop_bell',
    label: 'WSOP Bell',
    description: 'Crisp Metallic Tournament Bell Strike.',
  }),
  Object.freeze({
    id: 'soft_gong',
    label: 'Soft Gong',
    description: 'Deep Resonant Tournament Gong.',
  }),
]);

const EQ_PRESET_IDS = new Set(PA_EQ_PRESETS.map((p) => p.id));
const CHIME_PRESET_IDS = new Set(PA_CHIME_PRESETS.map((p) => p.id));

const CHIME_SEQUENCES = Object.freeze({
  classic_chime: [
    { freq: 523.25, delay: 0, duration: 0.24, type: 'sine', gain: 0.18 },
    { freq: 659.25, delay: 0.13, duration: 0.26, type: 'sine', gain: 0.19 },
    { freq: 783.99, delay: 0.26, duration: 0.36, type: 'sine', gain: 0.21 },
  ],
  wsop_bell: [
    { freq: 1046.5, delay: 0, duration: 0.55, type: 'triangle', gain: 0.22 },
    { freq: 2093.0, delay: 0, duration: 0.4, type: 'sine', gain: 0.11 },
    { freq: 1567.98, delay: 0.04, duration: 0.45, type: 'sine', gain: 0.09 },
  ],
  soft_gong: [
    { freq: 220.0, delay: 0, duration: 0.85, type: 'triangle', gain: 0.22 },
    { freq: 329.63, delay: 0.02, duration: 0.7, type: 'sine', gain: 0.13 },
    { freq: 440.0, delay: 0.04, duration: 0.5, type: 'sine', gain: 0.08 },
  ],
});

const SILENT_WAV_DATA_URI = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
export const AUDIO_AUTOPLAY_BLOCKED_EVENT = 'commander-audio-autoplay-blocked';

const mediaEqChains = new WeakMap();
let sharedEqCtx = null;
let autoplayBlocked = false;
const blockedListeners = new Set();

function clampUnitVolume(volume) {
  const num = Number(volume);
  if (!Number.isFinite(num)) return 1;
  return Math.min(1, Math.max(0, num));
}

export function normalizePaEqPreset(value) {
  const clean = String(value || '').trim().toLowerCase();
  return EQ_PRESET_IDS.has(clean) ? clean : 'standard';
}

export function normalizePaChimePreset(value) {
  const clean = String(value || '').trim().toLowerCase();
  return CHIME_PRESET_IDS.has(clean) ? clean : 'none';
}

export function normalizePaVolume(value) {
  if (value === null || value === undefined || value === '') return 100;
  const num = Number(value);
  if (!Number.isFinite(num)) return 100;
  return Math.round(Math.min(100, Math.max(0, num)));
}

/**
 * Play a synthesized pre-announcement chime using the shared soundEngine
 * AudioContext. Safe no-op in SSR / Node environments.
 */
export function playPreAnnouncementChime(preset, { volume = 1 } = {}) {
  if (typeof window === 'undefined') return false;
  const safePreset = normalizePaChimePreset(preset);
  if (safePreset === 'none') return false;
  const safeVol = clampUnitVolume(volume);
  if (safeVol <= 0) return false;
  const baseNotes = CHIME_SEQUENCES[safePreset];
  if (!baseNotes) return false;

  const scaledNotes = safeVol === 1
    ? baseNotes
    : baseNotes.map((note) => ({
        ...note,
        gain: Math.max(0.005, Math.round((Number(note.gain ?? 0.16) * safeVol) * 1000) / 1000),
      }));

  try {
    return Boolean(playToneSequence(scaledNotes, { force: true }));
  } catch {
    return false;
  }
}

function getSharedEqContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  try {
    if (!sharedEqCtx || sharedEqCtx.state === 'closed') {
      sharedEqCtx = new Ctor();
    }
    if (sharedEqCtx.state === 'suspended' && typeof sharedEqCtx.resume === 'function') {
      sharedEqCtx.resume().catch(() => {});
    }
    return sharedEqCtx;
  } catch {
    return null;
  }
}

/**
 * Apply room-acoustic EQ to an HTMLAudioElement using a cached
 * MediaElementAudioSourceNode graph. Falls back cleanly to plain volume
 * control if Web Audio or CORS throws.
 */
export function applyRoomEqPreset(audioEl, preset, { volume = 1 } = {}) {
  const safePreset = normalizePaEqPreset(preset);
  const safeVol = clampUnitVolume(volume);
  if (!audioEl || typeof audioEl !== 'object') {
    return { applied: false, preset: safePreset, fallback: true };
  }

  const existingChain = mediaEqChains.get(audioEl);

  if (safePreset === 'standard') {
    if (existingChain) {
      try {
        existingChain.highPass.frequency.value = 20;
        existingChain.peaking.gain.value = 0;
        if (existingChain.compressor) {
          existingChain.compressor.threshold.value = 0;
          existingChain.compressor.ratio.value = 1;
        }
        existingChain.gain.gain.value = safeVol;
        audioEl.volume = 1;
        return { applied: false, preset: 'standard', fallback: false };
      } catch {
        // fall through to direct volume
      }
    }
    try { audioEl.volume = safeVol; } catch { /* ignore */ }
    return { applied: false, preset: 'standard', fallback: false };
  }

  if (typeof window === 'undefined') {
    try { audioEl.volume = safeVol; } catch { /* ignore */ }
    return { applied: false, preset: safePreset, fallback: true };
  }

  const ctx = existingChain?.ctx || getSharedEqContext();
  if (!ctx || typeof ctx.createMediaElementSource !== 'function' || typeof ctx.createBiquadFilter !== 'function') {
    try { audioEl.volume = safeVol; } catch { /* ignore */ }
    return { applied: false, preset: safePreset, fallback: true };
  }

  try {
    let chain = existingChain;
    if (!chain) {
      const source = ctx.createMediaElementSource(audioEl);
      const highPass = ctx.createBiquadFilter();
      highPass.type = 'highpass';

      const peaking = ctx.createBiquadFilter();
      peaking.type = 'peaking';

      const compressor = typeof ctx.createDynamicsCompressor === 'function'
        ? ctx.createDynamicsCompressor()
        : null;

      const gain = ctx.createGain();

      source.connect(highPass);
      highPass.connect(peaking);
      if (compressor) {
        peaking.connect(compressor);
        compressor.connect(gain);
      } else {
        peaking.connect(gain);
      }
      gain.connect(ctx.destination);

      chain = { ctx, source, highPass, peaking, compressor, gain };
      mediaEqChains.set(audioEl, chain);
    }

    if (chain.ctx.state === 'suspended' && typeof chain.ctx.resume === 'function') {
      chain.ctx.resume().catch(() => {});
    }

    if (safePreset === 'crowded_room') {
      chain.highPass.frequency.value = 180;
      chain.highPass.Q.value = 0.7;
      chain.peaking.frequency.value = 2800;
      chain.peaking.Q.value = 1.2;
      chain.peaking.gain.value = 4.5;
      if (chain.compressor) {
        chain.compressor.threshold.value = -6;
        chain.compressor.knee.value = 20;
        chain.compressor.ratio.value = 1.5;
      }
    } else if (safePreset === 'large_hall') {
      chain.highPass.frequency.value = 150;
      chain.highPass.Q.value = 0.7;
      chain.peaking.frequency.value = 2200;
      chain.peaking.Q.value = 1.0;
      chain.peaking.gain.value = 3.0;
      if (chain.compressor) {
        chain.compressor.threshold.value = -18;
        chain.compressor.knee.value = 18;
        chain.compressor.ratio.value = 3.0;
        if (chain.compressor.attack) chain.compressor.attack.value = 0.01;
        if (chain.compressor.release) chain.compressor.release.value = 0.2;
      }
    }

    chain.gain.gain.value = safeVol;
    audioEl.volume = 1;
    return { applied: true, preset: safePreset, fallback: false };
  } catch {
    try { audioEl.volume = safeVol; } catch { /* ignore */ }
    return { applied: false, preset: safePreset, fallback: true };
  }
}

export function isAudioAutoplayBlocked() {
  if (typeof window !== 'undefined' && window.__COMMANDER_NATIVE_TV_KIOSK__ === true) {
    return false;
  }
  return autoplayBlocked;
}

export function markAudioAutoplayBlocked(flag) {
  const next = Boolean(flag);
  if (autoplayBlocked === next) return autoplayBlocked;
  autoplayBlocked = next;
  for (const listener of blockedListeners) {
    try {
      listener(next);
    } catch {
      // ignore subscriber errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(AUDIO_AUTOPLAY_BLOCKED_EVENT, { detail: { blocked: next } }));
    } catch {
      // ignore event dispatch errors
    }
  }
  return autoplayBlocked;
}

export function onAudioAutoplayBlockedChange(callback) {
  if (typeof callback !== 'function') return () => {};
  blockedListeners.add(callback);
  return () => {
    blockedListeners.delete(callback);
  };
}

/**
 * Resume Web Audio and play a silent probe inside a user gesture so browser
 * autoplay locks clear cleanly across both soundEngine and HTMLAudio playback.
 */
export function unlockRoomAudioOnGesture() {
  if (typeof window === 'undefined') return false;
  let unlocked = false;

  try {
    if (sharedEqCtx && sharedEqCtx.state === 'suspended' && typeof sharedEqCtx.resume === 'function') {
      sharedEqCtx.resume().catch(() => {});
    }
    const toneOk = playToneSequence(
      [{ freq: 440, delay: 0, duration: 0.04, type: 'sine', gain: 0.0001 }],
      { force: true }
    );
    if (toneOk) unlocked = true;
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
      const playPromise = probe.play?.();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            try { probe.pause(); } catch { /* ignore */ }
            markAudioAutoplayBlocked(false);
          })
          .catch((err) => {
            if (err && (err.name === 'NotAllowedError' || /not allowed|user didn't interact/i.test(String(err.message || '')))) {
              markAudioAutoplayBlocked(true);
            }
          });
      } else {
        markAudioAutoplayBlocked(false);
      }
      unlocked = true;
    }
  } catch {
    // ignore HTMLAudio unlock failure
  }

  if (unlocked) {
    markAudioAutoplayBlocked(false);
  }
  return unlocked;
}

const paAudioEnhancer = {
  PA_EQ_PRESETS,
  PA_CHIME_PRESETS,
  AUDIO_AUTOPLAY_BLOCKED_EVENT,
  normalizePaEqPreset,
  normalizePaChimePreset,
  normalizePaVolume,
  playPreAnnouncementChime,
  applyRoomEqPreset,
  isAudioAutoplayBlocked,
  markAudioAutoplayBlocked,
  onAudioAutoplayBlockedChange,
  unlockRoomAudioOnGesture,
};

export default paAudioEnhancer;
