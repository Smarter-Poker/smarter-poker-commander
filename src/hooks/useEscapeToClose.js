import { useEffect, useRef } from 'react';

/**
 * Escape closes the topmost open dialog (QA wave 2 A18, 2026-12-07).
 * closers: [[isOpen, close], ...] in priority order, topmost first.
 */
export default function useEscapeToClose(closers) {
  const ref = useRef(closers);
  ref.current = closers;
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const hit = (ref.current || []).find(([open]) => Boolean(open));
      if (hit) {
        e.preventDefault();
        hit[1]();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
