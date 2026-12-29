/**
 * Kiosk & Tablet Idle Privacy Auto-Clear Hook (P7-09)
 *
 * SSR-safe React hook that monitors user interaction (`pointerdown`, `keydown`,
 * `touchstart`) and invokes `onIdleClear()` once the screen has been idle for
 * `timeoutMs` (default 45 seconds) while `enabled` is true. Cleans up all
 * timers and event listeners on unmount or when disabled.
 */
import { useEffect, useRef } from 'react';

export const DEFAULT_IDLE_PRIVACY_MS = 45000;

/**
 * Pure timer + event-listener controller used by `useIdlePrivacyClear`.
 * Returns a cleanup function that clears the active timer and removes all listeners.
 * @param {{ target?: EventTarget | null, timeoutMs?: number, onIdleClear?: (() => void) | null }} [opts]
 */
export function attachIdlePrivacyTimer({
  target = typeof window !== 'undefined' ? window : null,
  timeoutMs = DEFAULT_IDLE_PRIVACY_MS,
  onIdleClear,
} = {}) {
  if (!target || typeof target.addEventListener !== 'function') {
    return () => {};
  }
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) {
    return () => {};
  }

  /** @type {ReturnType<typeof setTimeout> | null} */
  let timerId = null;

  const schedule = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = setTimeout(() => {
      timerId = null;
      if (typeof onIdleClear === 'function') {
        onIdleClear();
      }
    }, ms);
  };

  const handleActivity = () => {
    schedule();
  };

  schedule();
  target.addEventListener('pointerdown', handleActivity, { passive: true });
  target.addEventListener('keydown', handleActivity);
  target.addEventListener('touchstart', handleActivity, { passive: true });

  return () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    target.removeEventListener('pointerdown', handleActivity);
    target.removeEventListener('keydown', handleActivity);
    target.removeEventListener('touchstart', handleActivity);
  };
}

/**
 * @param {{ enabled?: boolean, timeoutMs?: number, onIdleClear?: (() => void) | null }} [opts]
 */
export function useIdlePrivacyClear({
  enabled = true,
  timeoutMs = DEFAULT_IDLE_PRIVACY_MS,
  onIdleClear,
} = {}) {
  const callbackRef = useRef(onIdleClear);
  callbackRef.current = onIdleClear;

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (!enabled) return undefined;
    const cleanup = attachIdlePrivacyTimer({
      target: window,
      timeoutMs,
      onIdleClear: () => {
        if (typeof callbackRef.current === 'function') {
          callbackRef.current();
        }
      },
    });
    return () => {
      cleanup();
    };
  }, [enabled, timeoutMs]);
}

export default useIdlePrivacyClear;
