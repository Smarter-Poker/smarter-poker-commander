/**
 * useVisibilityInterval — Visibility-aware polling interval hook.
 *
 * Runs `callback` on a `delayMs` interval ONLY while `document.visibilityState !== 'hidden'`.
 * Automatically pauses when the tab or iPad app is backgrounded to reduce Supabase load
 * and battery drain. When visibility returns to `'visible'`, fires one immediate catch-up
 * `callback()` (unless `options.skipOnResume === true`) and resumes the interval cleanly.
 */
import { useEffect, useRef } from 'react';

export function useVisibilityInterval(callback, delayMs, options = {}) {
  const savedCallback = useRef(callback);
  const skipOnResume = Boolean(options?.skipOnResume);
  const enabled = options?.enabled !== false;

  useEffect(() => {
    savedCallback.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled || delayMs == null || delayMs <= 0) return undefined;
    if (typeof document === 'undefined') return undefined;

    let timerId = null;

    const stopTimer = () => {
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    };

    const startTimer = () => {
      stopTimer();
      if (document.visibilityState === 'hidden') return;
      timerId = setInterval(() => {
        if (document.visibilityState === 'hidden') {
          stopTimer();
          return;
        }
        if (typeof savedCallback.current === 'function') {
          savedCallback.current();
        }
      }, delayMs);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopTimer();
      } else if (document.visibilityState === 'visible') {
        if (!skipOnResume && typeof savedCallback.current === 'function') {
          savedCallback.current();
        }
        startTimer();
      }
    };

    if (document.visibilityState !== 'hidden') {
      startTimer();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      stopTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [delayMs, enabled, skipOnResume]);
}

export default useVisibilityInterval;
