import { useCallback, useEffect, useRef } from 'react';

export const TABLET_PLAYER_HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 12;

// One gesture owns one activation. Moving/scrolling, changing tables, or
// unmounting cancels the hold; the browser's follow-up click cannot fire twice.
export default function useTabletPlayerPress(scope) {
  const gesture = useRef(null);
  const consumed = useRef(null);
  const cancel = useCallback(() => {
    if (gesture.current) clearTimeout(gesture.current.timer);
    gesture.current = null;
  }, []);
  useEffect(() => {
    cancel();
    consumed.current = null;
    // Element scroll events do not bubble; capture also covers a scrolling ancestor.
    window.addEventListener('scroll', cancel, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', cancel, true);
      cancel();
    };
  }, [scope, cancel]);

  return useCallback((key, open, disabled = false) => ({
    onPointerDown(event) {
      if (disabled || event.isPrimary === false || (event.button != null && event.button !== 0)) return;
      const control = event.target?.closest?.('button, a, input, select, textarea');
      if (control && control !== event.currentTarget && !control.classList?.contains('tt-player-avatar')) return;
      cancel();
      consumed.current = null;
      const active = { x: event.clientX, y: event.clientY, key, timer: null };
      active.timer = setTimeout(() => {
        if (gesture.current !== active) return;
        consumed.current = key;
        gesture.current = null;
        open();
      }, TABLET_PLAYER_HOLD_MS);
      gesture.current = active;
    },
    onPointerMove(event) {
      const active = gesture.current;
      if (active && Math.hypot(event.clientX - active.x, event.clientY - active.y) > MOVE_TOLERANCE_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture(event) {
      if (consumed.current !== key) return;
      consumed.current = null;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu(event) {
      if (disabled) return;
      event.preventDefault();
    },
  }), [cancel]);
}
