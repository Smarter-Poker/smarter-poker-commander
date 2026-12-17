import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export const TABLET_PLAYER_HOLD_MS = 500;
const MOVE_TOLERANCE_PX = 12;

// After a hold, touchend still targets the original portrait, but the browser
// can hit-test its compatibility click against the newly opened menu. React's
// card click capture cannot intercept a click on that backdrop or its controls.
function protectTouchRelease({ target, identifier }, consumed) {
  function detach() {
    target.removeEventListener('touchend', finish);
    target.removeEventListener('touchcancel', finish);
    consumed.current = null;
  }
  function finish(event) {
    if (!Array.from(event.changedTouches).some(touch => touch.identifier === identifier)) return;
    if (event.type === 'touchend' && event.cancelable) event.preventDefault();
    detach();
  }
  target.addEventListener('touchend', finish, { passive: false });
  target.addEventListener('touchcancel', finish);
  return { detach };
}

// One gesture owns one activation. Moving/scrolling, changing tables, or
// unmounting cancels the hold; the browser's follow-up click cannot fire twice.
export default function useTabletPlayerPress(scope) {
  const gesture = useRef(null);
  const consumed = useRef(null);
  const cancel = useCallback(() => {
    if (gesture.current) clearTimeout(gesture.current.timer);
    gesture.current = null;
  }, []);
  const reset = useCallback(() => {
    cancel();
    consumed.current?.detach?.();
    consumed.current = null;
  }, [cancel]);
  useEffect(() => {
    // Element scroll events do not bubble; capture also covers a scrolling ancestor.
    window.addEventListener('scroll', cancel, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', cancel, true);
  }, [cancel]);
  // A table change or unmount ends the gesture in progress. This teardown runs
  // inside the commit that changes the scope, so it can only reach a gesture
  // begun under the old scope. As a passive effect it ran after the commit, and
  // a press that landed on the new table in between was cancelled unopened.
  useIsoLayoutEffect(() => reset, [scope, reset]);

  return useCallback((key, open, disabled = false) => ({
    onPointerDown(event) {
      if (disabled || event.isPrimary === false || (event.button != null && event.button !== 0)) return;
      const control = event.target?.closest?.('button, a, input, select, textarea');
      if (control && control !== event.currentTarget && !control.classList?.contains('tt-player-avatar')) return;
      reset();
      const active = { x: event.clientX, y: event.clientY, key, timer: null };
      active.timer = setTimeout(() => {
        if (gesture.current !== active) return;
        consumed.current = active.touch ? protectTouchRelease(active.touch, consumed) : { key };
        gesture.current = null;
        open();
      }, TABLET_PLAYER_HOLD_MS);
      gesture.current = active;
    },
    onTouchStart(event) {
      const active = gesture.current;
      if (active && active.key === key && !active.touch && event.changedTouches.length === 1) {
        active.touch = { target: event.target, identifier: event.changedTouches[0].identifier };
      }
    },
    onPointerMove(event) {
      const active = gesture.current;
      if (active && Math.hypot(event.clientX - active.x, event.clientY - active.y) > MOVE_TOLERANCE_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture(event) {
      if (consumed.current?.key !== key) return;
      consumed.current = null;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu(event) {
      if (disabled) return;
      event.preventDefault();
    },
  }), [cancel, reset]);
}
