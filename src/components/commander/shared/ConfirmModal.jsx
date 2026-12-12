/**
 * ConfirmModal - Commander's shared confirmation dialog, on the satin
 * primitives (Lane B, 2026-12-11).
 *
 * This file used to re-export the vendored twin
 * (vendor/commander-shared/src/components/commander/shared/ConfirmModal.jsx),
 * which paints its sheet and keys with inline `background:` colours. The
 * satin depth then had to be recovered by staff-relief selectors matching
 * those inline strings, and a confirmation mounted outside the staff
 * workspace stayed flat. It is now a real local override: the calling
 * contract and behaviour are the vendored one, unchanged (both call styles,
 * settle-on-replace, 10 s auto-cancel, Escape cancels, resolve false on
 * unmount), and the face is SatinDialog + SatinButton by construction.
 * The vendored twin is untouched (CLAUDE.md 3.5); no Commander code imports
 * it directly.
 *
 * Supports BOTH calling styles:
 *   1. requestConfirm('Delete?', doDelete, { confirmLabel, cancelLabel, variant })
 *   2. const ok = await requestConfirm({ title, message, confirmLabel, cancelLabel, variant });
 *
 * In JSX: <ConfirmDialog />
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';

// The sheet loads only when a confirmation opens (as the PageHelp body does),
// so the busiest staff screens do not pay for it in their first load.
const ConfirmSheet = dynamic(() => import('./ConfirmSheet'), { ssr: false });

const DEFAULT_TIMEOUT_MS = 10000;

function toSafeText(value, fallback = '') {
  if (value == null) return fallback;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    if (typeof value.message === 'string') return value.message;
    if (typeof value.title === 'string') return value.title;
  }
  return fallback;
}

export function resolveVariant(opts) {
  const raw = opts?.variant || opts?.tone;
  if (raw === 'danger' || raw === 'warning' || raw === 'info') return raw;
  if (opts?.danger === true || opts?.destructive === true) return 'danger';
  return 'danger';
}

/**
 * Hook: useConfirmAction
 * Returns { requestConfirm, ConfirmDialog }
 */
export function useConfirmAction() {
  const [state, setState] = useState(null);
  const pendingRef = useRef(null);

  const settlePending = useCallback((confirmed) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending?.resolve) pending.resolve(Boolean(confirmed));
    return pending;
  }, []);

  const requestConfirm = useCallback((messageOrOptions, onConfirm, options = {}) => {
    // Settle any previously open confirmation cleanly so callers never hang.
    settlePending(false);

    let title = '';
    let message = '';
    let callback = null;
    let opts = {};

    if (messageOrOptions !== null && typeof messageOrOptions === 'object' && !Array.isArray(messageOrOptions)) {
      opts = messageOrOptions;
      title = toSafeText(opts.title, '');
      message = toSafeText(opts.message, title ? '' : 'Confirm This Action?');
      callback = typeof opts.onConfirm === 'function'
        ? opts.onConfirm
        : (typeof onConfirm === 'function' ? onConfirm : null);
    } else {
      opts = (options && typeof options === 'object') ? options : {};
      title = toSafeText(opts.title, '');
      message = toSafeText(messageOrOptions, 'Confirm This Action?');
      callback = typeof onConfirm === 'function'
        ? onConfirm
        : (typeof opts.onConfirm === 'function' ? opts.onConfirm : null);
    }

    const confirmLabel = toSafeText(opts.confirmLabel ?? opts.confirmText, 'Confirm') || 'Confirm';
    const cancelLabel = toSafeText(opts.cancelLabel ?? opts.cancelText, 'Cancel') || 'Cancel';
    const variant = resolveVariant(opts);
    const parsedTimeout = Number(opts.timeoutMs);
    const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS;

    return new Promise((resolve) => {
      pendingRef.current = { resolve, onConfirm: callback };
      setState({ title, message, confirmLabel, cancelLabel, variant, timeoutMs });
    });
  }, [settlePending]);

  const handleConfirm = useCallback(async () => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setState(null);
    try {
      if (pending?.onConfirm) await pending.onConfirm();
    } finally {
      if (pending?.resolve) pending.resolve(true);
    }
  }, []);

  const handleCancel = useCallback(() => {
    settlePending(false);
    setState(null);
  }, [settlePending]);

  // Auto-cancel after timeout and resolve the pending promise false.
  useEffect(() => {
    if (!state) return undefined;
    const t = setTimeout(() => {
      settlePending(false);
      setState(null);
    }, state.timeoutMs || DEFAULT_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [state, settlePending]);

  // Escape cancels the open dialog.
  useEffect(() => {
    if (!state || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state, handleCancel]);

  // Resolve the pending promise false on unmount so awaiting callers never leak.
  useEffect(() => () => { settlePending(false); }, [settlePending]);

  const ConfirmDialog = useCallback(() => {
    if (!state) return null;
    return (
      <ConfirmSheet
        title={toSafeText(state.title, '')}
        message={toSafeText(state.message, '')}
        confirmLabel={toSafeText(state.confirmLabel, 'Confirm') || 'Confirm'}
        cancelLabel={toSafeText(state.cancelLabel, 'Cancel') || 'Cancel'}
        variant={state.variant}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    );
  }, [state, handleConfirm, handleCancel]);

  return { requestConfirm, ConfirmDialog };
}

function ConfirmModal() { return null; } // Default export for compatibility
export default ConfirmModal;
