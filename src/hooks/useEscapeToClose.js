import { useEffect, useRef } from 'react';

/**
 * Escape closes the topmost open dialog (QA wave 2 A18, 2026-12-07).
 * closers: [[isOpen, close], ...] in priority order, topmost first.
 *
 * options.yieldToConfirm (2026-12-11): a page whose dialog can open the shared
 * confirm dialog on top of itself (useConfirmAction) passes true. That confirm
 * cancels itself on Escape and marks the key handled; this hook then waits
 * for the key event to finish and closes nothing, so one Escape closes only
 * the topmost dialog. A close function that refuses (a send in flight) is the
 * caller's own guard.
 */
export default function useEscapeToClose(closers, options = {}) {
  const ref = useRef(closers);
  ref.current = closers;
  const yieldToConfirm = Boolean(options && options.yieldToConfirm);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const hit = (ref.current || []).find(([open]) => Boolean(open));
      if (!hit) return;
      if (!yieldToConfirm) {
        e.preventDefault();
        hit[1]();
        return;
      }
      setTimeout(() => {
        if (e.defaultPrevented) return;
        const still = (ref.current || []).find(([open]) => Boolean(open));
        if (still) still[1]();
      }, 0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [yieldToConfirm]);
}
