/**
 * ConfirmModal — Shared confirmation dialog for Commander pages.
 * Replaces browser confirm() with a non-blocking inline modal.
 *
 * Supports BOTH calling styles seamlessly:
 *   1. Legacy 3-arg callback style:
 *      requestConfirm('Delete?', doDelete, { confirmLabel, cancelLabel, variant })
 *   2. Promise / object style:
 *      const ok = await requestConfirm({ title, message, confirmLabel, cancelLabel, variant });
 *      if (!ok) return;
 *
 * In JSX: <ConfirmDialog />
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';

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
 *   - requestConfirm(message, onConfirm?, options?) -> Promise<boolean>
 *   - requestConfirm({ title?, message, confirmLabel?, cancelLabel?, variant?, tone?, onConfirm?, timeoutMs? }) -> Promise<boolean>
 *   <ConfirmDialog /> — renders the modal when active
 */
export function useConfirmAction({ SheetComponent = null } = {}) {
  const [state, setState] = useState(null);
  const pendingRef = useRef(null);

  const settlePending = useCallback((confirmed) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending?.resolve) {
      pending.resolve(Boolean(confirmed));
    }
    return pending;
  }, []);

  const requestConfirm = useCallback((messageOrOptions, onConfirm, options = {}) => {
    // Settle any previously open confirmation cleanly so callers never hang
    settlePending(false);

    let title = '';
    let message = '';
    let callback = null;
    let opts = {};

    if (
      messageOrOptions !== null &&
      typeof messageOrOptions === 'object' &&
      !Array.isArray(messageOrOptions)
    ) {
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
    const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : DEFAULT_TIMEOUT_MS;

    return new Promise((resolve) => {
      pendingRef.current = { resolve, onConfirm: callback };
      setState({
        title,
        message,
        confirmLabel,
        cancelLabel,
        variant,
        timeoutMs,
      });
    });
  }, [settlePending]);

  const handleConfirm = useCallback(async () => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setState(null);
    try {
      if (pending?.onConfirm) {
        await pending.onConfirm();
      }
    } finally {
      if (pending?.resolve) {
        pending.resolve(true);
      }
    }
  }, []);

  const handleCancel = useCallback(() => {
    settlePending(false);
    setState(null);
  }, [settlePending]);

  // Auto-cancel after timeout and resolve pending promise false
  useEffect(() => {
    if (!state) return undefined;
    const t = setTimeout(() => {
      settlePending(false);
      setState(null);
    }, state.timeoutMs || DEFAULT_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [state, settlePending]);

  // Escape key cancels the open dialog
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

  // Resolve pending promise false on unmount so awaiting callers never leak
  useEffect(() => () => {
    settlePending(false);
  }, [settlePending]);

  const ConfirmDialog = useCallback(() => {
    if (!state) return null;

    const safeTitle = toSafeText(state.title, '');
    const safeMessage = toSafeText(state.message, '');
    const safeConfirmLabel = toSafeText(state.confirmLabel, 'Confirm') || 'Confirm';
    const safeCancelLabel = toSafeText(state.cancelLabel, 'Cancel') || 'Cancel';

    if (SheetComponent) {
      return (
        <SheetComponent
          title={safeTitle}
          message={safeMessage}
          confirmLabel={safeConfirmLabel}
          cancelLabel={safeCancelLabel}
          variant={state.variant}
          onConfirm={handleConfirm}
          onCancel={handleCancel}
        />
      );
    }

    const colors = {
      danger: { bg: '#EF4444', border: '#EF444444', text: '#EF4444' },
      warning: { bg: '#1054AE', border: '#1054AE44', text: '#F2F7FF' },
      info: { bg: '#1054AE', border: '#1054AE44', text: '#F2F7FF' },
    };
    const c = colors[state.variant] || colors.danger;

    return (
      <div
        role="dialog"
        aria-modal="true"
        style={{
          position: 'fixed', inset: 0, zIndex: 99999,
          background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 16,
        }}
        onClick={handleCancel}
      >
        <div
          style={{
            background: '#0A1829', borderRadius: 16,
            border: `1px solid ${c.border}`,
            maxWidth: 400, width: '100%',
            padding: 24,
            boxShadow: '0 16px 48px rgba(0,0,0,0.5)',
            animation: 'fadeIn 0.15s ease',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 20 }}>
            <AlertTriangle size={20} color={c.text} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              {safeTitle ? (
                <h3 style={{ color: '#F2F7FF', fontSize: 15, fontWeight: 700, lineHeight: 1.35, margin: safeMessage ? '0 0 6px 0' : 0 }}>
                  {safeTitle}
                </h3>
              ) : null}
              {safeMessage ? (
                <p style={{ color: safeTitle ? '#BDD0E2' : '#F2F7FF', fontSize: 14, lineHeight: 1.5, margin: 0 }}>
                  {safeMessage}
                </p>
              ) : null}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              onClick={handleCancel}
              style={{
                flex: 1, height: 42, borderRadius: 10,
                background: '#2A4560', border: 'none', color: '#F2F7FF',
                fontSize: 14, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {safeCancelLabel}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              style={{
                flex: 1, height: 42, borderRadius: 10,
                background: c.bg, border: 'none', color: '#FFFFFF',
                fontSize: 14, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {safeConfirmLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }, [state, handleConfirm, handleCancel, SheetComponent]);

  return { requestConfirm, ConfirmDialog };
}

export default ConfirmModal;
function ConfirmModal() { return null; } // Default export for compatibility
