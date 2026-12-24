/**
 * What a cashier scan outcome sounds and feels like.
 *
 * The cashier page's own scan path (hardware wedge and page camera, through
 * handleScanResult in pages/commander/cashier.js) gave no audible or haptic
 * answer at all: a cashier looking at the player, not the screen, could not
 * tell a recognised card from a refused one. The Tournament Registration
 * dialog played tones but never vibrated.
 *
 * The tones themselves are NOT re-implemented here: scanFeedback.playScanTone
 * already synthesises distinct success (rising C6-E6 chime) and failure (low
 * falling buzz) tones with the Web Audio API, honours the global mute and the
 * scan sound preference, and survives a missing or suspended AudioContext. A
 * second oscillator implementation would drift from it. This module decides,
 * per outcome, which of those tones to play and which vibration pattern to use,
 * and performs both calls with every failure contained.
 *
 * Pure: the tone player, the vibrator and the haptics preference are injected.
 */

/** Outcome -> playScanTone kind and navigator.vibrate pattern (ms). */
export const SCAN_OUTCOME_FEEDBACK = Object.freeze({
  success: Object.freeze({ tone: 'success', vibrate: Object.freeze([40]) }),
  failure: Object.freeze({ tone: 'error', vibrate: Object.freeze([90, 60, 90]) }),
  alert: Object.freeze({ tone: 'alert', vibrate: Object.freeze([40, 50, 40]) }),
});

/** The feedback for an outcome; anything unknown is treated as a failure, never as silence. */
export function scanOutcomeFeedback(outcome) {
  if (outcome === 'success' || outcome === true) return SCAN_OUTCOME_FEEDBACK.success;
  if (outcome === 'alert') return SCAN_OUTCOME_FEEDBACK.alert;
  return SCAN_OUTCOME_FEEDBACK.failure;
}

/** The browser's vibrate function bound to navigator, or null where it is not supported. */
export function browserVibrator(nav = typeof navigator === 'undefined' ? undefined : navigator) {
  try {
    if (!nav || typeof nav.vibrate !== 'function') return null;
    return (pattern) => nav.vibrate(pattern);
  } catch {
    return null;
  }
}

/**
 * Signal one scan outcome. Never throws. Returns what actually happened so
 * callers and tests can see it: { tone: boolean, vibrated: boolean }.
 *
 * @param {'success'|'failure'|'alert'} outcome
 * @param {{ playTone?: (kind: string) => unknown, vibrate?: ((pattern: number[]) => unknown) | null, hapticsEnabled?: () => boolean }} deps
 */
export function signalScanOutcome(outcome, { playTone, vibrate, hapticsEnabled } = {}) {
  const feedback = scanOutcomeFeedback(outcome);
  let tone = false;
  let vibrated = false;
  if (typeof playTone === 'function') {
    try {
      tone = playTone(feedback.tone) !== false;
    } catch {
      tone = false;
    }
  }
  if (typeof vibrate === 'function') {
    let allowed = true;
    try {
      allowed = typeof hapticsEnabled === 'function' ? hapticsEnabled() !== false : true;
    } catch {
      allowed = true;
    }
    if (allowed) {
      try {
        vibrated = vibrate([...feedback.vibrate]) !== false;
      } catch {
        vibrated = false;
      }
    }
  }
  return { tone, vibrated };
}
