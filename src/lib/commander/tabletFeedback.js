import { playToneSequence, playClockWarning, playLevelEnd, playSuccess } from './soundEngineCore.js';

export const TABLET_HAPTICS_KEY = 'commander_tablet_haptics';
export const TABLET_HAPTICS_EVENT = 'commander-tablet-haptics-change';
let lastKnownHaptics = true;
let unsavedHaptics = null;

export function tabletHapticsEnabled() {
  if (typeof window === 'undefined') return false;
  if (unsavedHaptics !== null) return unsavedHaptics;
  try { lastKnownHaptics = window.localStorage.getItem(TABLET_HAPTICS_KEY) !== 'off'; }
  catch { /* Retain the last readable or explicitly chosen preference. */ }
  return lastKnownHaptics;
}
export function setTabletHapticsEnabled(enabled) {
  if (typeof window === 'undefined') return false;
  const next = Boolean(enabled);
  lastKnownHaptics = next;
  try {
    window.localStorage.setItem(TABLET_HAPTICS_KEY, next ? 'on' : 'off');
    unsavedHaptics = null;
  } catch {
    // The visible switch and vibration share this page's fallback after a failed write.
    unsavedHaptics = next;
  }
  window.dispatchEvent(new CustomEvent(TABLET_HAPTICS_EVENT, { detail: { enabled: next } }));
  return next;
}
export function tabletHaptic(pattern = 12) {
  if (!tabletHapticsEnabled() || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false;
  try { return navigator.vibrate(pattern); } catch { return false; }
}
export function tabletFeedback(kind = 'tap') {
  if (kind === 'warning') { tabletHaptic([35, 60, 35]); return playClockWarning(); }
  if (kind === 'expired') { tabletHaptic([80, 70, 80, 70, 120]); return playLevelEnd(); }
  if (kind === 'success') { tabletHaptic([12, 40, 12]); return playSuccess(); }
  if (kind === 'tick') { tabletHaptic(12); return playToneSequence([{ freq: 880, duration: 0.055, gain: 0.055 }]); }
  tabletHaptic(12);
  return playToneSequence([{ freq: 660, endFreq: 440, duration: 0.045, gain: 0.035 }]);
}
export function tabletControlFeedback(event) {
  if (event.nativeEvent?.commanderTabletFeedback) return;
  const target = event.target?.closest?.('button, [role="button"]');
  if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true' || target.closest('[data-tablet-feedback="off"]')) return;
  if (event.nativeEvent) event.nativeEvent.commanderTabletFeedback = true;
  tabletFeedback('tap');
}
