// @ts-check
/**
 * Visibility-Aware Background-Tab Polling Hook (Phase 8 - P8-11)
 *
 * Prevents hidden background staff browser tabs and idle floor tablets from
 * issuing redundant interval polling traffic or timer re-renders while
 * `document.visibilityState === 'hidden'`, and runs an immediate catch-up tick
 * when the tab returns to `'visible'` (debounced by `minCatchUpGapMs` = 1000ms
 * so rapid focus toggles never double-fire).
 */
import { useEffect, useRef } from 'react';

export const DEFAULT_VISIBILITY_CATCHUP_GAP_MS = 1000;

/**
 * @typedef {Object} VisibilityPollingOptions
 * @property {boolean} [enabled=true] - Whether interval polling is active.
 * @property {boolean} [refreshOnVisible=true] - Fire an immediate catch-up tick when returning to `'visible'`.
 * @property {number} [minCatchUpGapMs=1000] - Minimum gap (ms) before a visibility transition triggers another tick.
 */

/**
 * @param {() => unknown} callback
 * @param {number | null | undefined} intervalMs
 * @param {VisibilityPollingOptions} [options]
 */
export function useVisibilityPolling(callback, intervalMs, options = {}) {
  const {
    enabled = true,
    refreshOnVisible = true,
    minCatchUpGapMs = DEFAULT_VISIBILITY_CATCHUP_GAP_MS,
  } = options;

  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  const lastRunAtRef = useRef(0);

  useEffect(() => {
    const ms = Number(intervalMs);
    if (!enabled || !Number.isFinite(ms) || ms <= 0) {
      return undefined;
    }
    if (typeof window === 'undefined') {
      return undefined;
    }

    const safeGapMs = Number.isFinite(Number(minCatchUpGapMs)) && Number(minCatchUpGapMs) >= 0
      ? Number(minCatchUpGapMs)
      : DEFAULT_VISIBILITY_CATCHUP_GAP_MS;

    const isHidden = () =>
      typeof document !== 'undefined' && document.visibilityState === 'hidden';

    const invoke = () => {
      lastRunAtRef.current = Date.now();
      callbackRef.current?.();
    };

    const timerId = window.setInterval(() => {
      if (isHidden()) return;
      invoke();
    }, ms);

    const handleVisibilityChange = () => {
      if (!refreshOnVisible || isHidden()) return;
      const now = Date.now();
      if (lastRunAtRef.current > 0 && now - lastRunAtRef.current < safeGapMs) {
        return;
      }
      invoke();
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      window.clearInterval(timerId);
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [enabled, intervalMs, refreshOnVisible, minCatchUpGapMs]);
}

export default useVisibilityPolling;
