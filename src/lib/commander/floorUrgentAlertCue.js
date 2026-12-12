/**
 * Loud-Room Visual Flash & Opt-In Web Audio Chime Helper (Wave 3 - Lane 3)
 *
 * Shared by `/commander/floor-calls` and `/commander/displays/floor-wallboard`.
 * - Tracks seen urgent call / overdue fill / overdue hold IDs in a ref so the
 *   initial page load never false-flashes.
 * - Activates a 3.5-second high-contrast screen-edge pulse ring on any new
 *   urgent ID, falling back to a steady high-contrast border when the device
 *   requests `prefers-reduced-motion: reduce`.
 * - Plays a clean 2-tone Web Audio chime ONLY when the operator explicitly
 *   opted in (persisted per venue in localStorage).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export const URGENT_FLASH_DURATION_MS = 3500;

export const URGENT_ALERT_RING_CSS = `
  @keyframes cmd-urgent-edge-pulse {
    0%, 100% { box-shadow: inset 0 0 0 6px rgba(239, 68, 68, 0.92), inset 0 0 42px 8px rgba(239, 68, 68, 0.45); }
    50% { box-shadow: inset 0 0 0 10px rgba(239, 68, 68, 1), inset 0 0 64px 16px rgba(239, 68, 68, 0.72); }
  }
  .cmd-urgent-flash-ring {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 95;
    animation: cmd-urgent-edge-pulse 0.7s ease-in-out infinite;
  }
  .cmd-urgent-flash-ring--reduced {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 95;
    box-shadow: inset 0 0 0 8px #EF4444;
  }
  @media (prefers-reduced-motion: reduce) {
    .cmd-urgent-flash-ring {
      animation: none;
      box-shadow: inset 0 0 0 8px #EF4444;
    }
  }
`;

export function prefersReducedMotion() {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

export function readStoredSoundPreference(storageKey, defaultEnabled = false) {
  if (!storageKey) return Boolean(defaultEnabled);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return Boolean(defaultEnabled);
    const raw = window.localStorage.getItem(storageKey);
    if (raw === 'on' || raw === 'true' || raw === '1') return true;
    if (raw === 'off' || raw === 'false' || raw === '0') return false;
    return Boolean(defaultEnabled);
  } catch {
    return Boolean(defaultEnabled);
  }
}

export function writeStoredSoundPreference(storageKey, enabled) {
  if (!storageKey) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, enabled ? 'on' : 'off');
  } catch {
    // Restricted or private storage
  }
}

/**
 * Plays a crisp 2-tone ascending Web Audio chime (A5 -> D6).
 * Safe in headless/SSR/autoplay-blocked environments; never throws.
 */
export function playUrgentChime() {
  try {
    if (typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioCtx !== 'function') return false;

    const ctx = new AudioCtx();
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      const p = ctx.resume();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }

    const now = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    const tones = [
      { freq: 880, start: now, duration: 0.16, peak: 0.24 },
      { freq: 1174.66, start: now + 0.18, duration: 0.24, peak: 0.28 },
    ];

    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      if (osc.frequency && typeof osc.frequency.setValueAtTime === 'function') {
        osc.frequency.setValueAtTime(tone.freq, tone.start);
      }
      if (gain.gain && typeof gain.gain.setValueAtTime === 'function') {
        gain.gain.setValueAtTime(0.001, tone.start);
        if (typeof gain.gain.linearRampToValueAtTime === 'function') {
          gain.gain.linearRampToValueAtTime(tone.peak, tone.start + 0.02);
        }
        if (typeof gain.gain.exponentialRampToValueAtTime === 'function') {
          gain.gain.exponentialRampToValueAtTime(0.001, tone.start + tone.duration);
        }
      }
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(tone.start);
      osc.stop(tone.start + tone.duration + 0.01);
    }

    if (typeof ctx.close === 'function') {
      setTimeout(() => {
        try {
          const closing = ctx.close();
          if (closing && typeof closing.catch === 'function') closing.catch(() => {});
        } catch { /* ignore */ }
      }, 650);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Tracks urgent alert IDs and triggers a timed high-contrast screen flash
 * (3500ms) + optional opt-in Web Audio chime whenever a brand-new urgent ID
 * arrives after initial hydration.
 */
export function useUrgentAlertCue({
  urgentIds = [],
  storageKey = 'commander_urgent_alert_sound',
  ready = true,
  flashDurationMs = URGENT_FLASH_DURATION_MS,
  defaultSoundEnabled = false,
} = {}) {
  const [soundEnabled, setSoundEnabled] = useState(() => readStoredSoundPreference(storageKey, defaultSoundEnabled));
  const [flashing, setFlashing] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());
  const [announcement, setAnnouncement] = useState('');

  const seenIdsRef = useRef(null);
  const flashTimerRef = useRef(null);
  const soundEnabledRef = useRef(soundEnabled);
  const triggerSeqRef = useRef(0);

  soundEnabledRef.current = soundEnabled;

  // Sync persisted preference when venue-scoped storageKey changes.
  useEffect(() => {
    const stored = readStoredSoundPreference(storageKey, defaultSoundEnabled);
    setSoundEnabled(stored);
    soundEnabledRef.current = stored;
  }, [storageKey, defaultSoundEnabled]);

  // Listen to OS reduced-motion preference changes when supported.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    try {
      const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
      setReducedMotion(Boolean(mql.matches));
      const onChange = (event) => setReducedMotion(Boolean(event?.matches));
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onChange);
        return () => mql.removeEventListener('change', onChange);
      }
      if (typeof mql.addListener === 'function') {
        mql.addListener(onChange);
        return () => mql.removeListener(onChange);
      }
    } catch { /* ignore */ }
    return undefined;
  }, []);

  // Cleanup timer on unmount.
  useEffect(() => () => {
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  }, []);

  const activateCue = useCallback((labelText, { forceAudio = false } = {}) => {
    if (flashTimerRef.current) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    triggerSeqRef.current += 1;
    setReducedMotion(prefersReducedMotion());
    setFlashing(true);
    setAnnouncement(labelText || `Urgent Floor Alert Active (${triggerSeqRef.current})`);

    if (forceAudio || soundEnabledRef.current) {
      playUrgentChime();
    }

    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlashing(false);
    }, Math.max(250, Number(flashDurationMs) || URGENT_FLASH_DURATION_MS));
  }, [flashDurationMs]);

  const idsSignature = Array.isArray(urgentIds)
    ? urgentIds.map((id) => String(id || '').trim()).filter(Boolean).sort().join('\u0001')
    : '';

  useEffect(() => {
    if (!ready) return;
    const normalized = idsSignature ? idsSignature.split('\u0001') : [];

    // Initial hydration: capture existing IDs without false-flashing.
    if (seenIdsRef.current === null) {
      seenIdsRef.current = new Set(normalized);
      return;
    }

    const brandNew = normalized.filter((id) => !seenIdsRef.current.has(id));
    seenIdsRef.current = new Set(normalized);

    if (brandNew.length > 0) {
      activateCue(
        brandNew.length === 1
          ? 'New Urgent Floor Alert Requires Attention'
          : `${brandNew.length} New Urgent Floor Alerts Require Attention`
      );
    }
  }, [ready, idsSignature, activateCue]);

  const toggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      soundEnabledRef.current = next;
      writeStoredSoundPreference(storageKey, next);
      return next;
    });
  }, [storageKey]);

  const triggerTestCue = useCallback(({ forceAudio = false } = {}) => {
    activateCue('Urgent Floor Alert Test Cue Active', { forceAudio });
  }, [activateCue]);

  return {
    flashing,
    reducedMotion,
    soundEnabled,
    toggleSound,
    triggerTestCue,
    announcement,
  };
}
