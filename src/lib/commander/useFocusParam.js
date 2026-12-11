import { useEffect, useRef } from 'react';
import { useRouter } from 'next/router';

/**
 * Land on the clearing action (2026-12-11). A Needs Attention or Shift
 * Handoff link may carry ?focus=<name>; the page marks the control that
 * clears that item with data-focus="<name>", and this hook scrolls to it and
 * moves keyboard focus there once, as soon as it has rendered. Nothing is
 * pressed for the user.
 */
const FOCUS_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,80}$/;

export function focusTargetName(value) {
  const name = Array.isArray(value) ? value[0] : value;
  return typeof name === 'string' && FOCUS_NAME.test(name) ? name : null;
}

export function focusMarkedControl(doc, name) {
  if (!doc || !name) return false;
  // Prefer a control that can be used now; a disabled one is still scrolled to,
  // with its blocked reason beside it.
  const marked = Array.from(doc.querySelectorAll(`[data-focus="${name}"]`));
  const el = marked.find(node => !node.disabled) || marked[0] || null;
  if (!el) return false;
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (typeof el.focus === 'function') el.focus({ preventScroll: true });
  return true;
}

export function useFocusParam() {
  const router = useRouter();
  const name = router?.isReady ? focusTargetName(router.query?.focus) : null;
  const key = name ? `${router.asPath}` : null;
  const done = useRef(null);
  // Runs after every render until the marked control exists, then stops.
  useEffect(() => {
    if (!key || done.current === key || typeof document === 'undefined') return;
    if (focusMarkedControl(document, name)) done.current = key;
  });
}

export default useFocusParam;
