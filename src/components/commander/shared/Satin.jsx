/**
 * Satin primitives (Lane B, 2026-12-11; hardened 2026-12-12).
 *
 * Actions & surfaces: SatinButton, SatinChip, SatinPanel, SatinDialog.
 * Standardized form controls live in ./SatinForms.jsx and unified
 * loading/empty/error states live in ./SatinStates.jsx so pages that only
 * import SatinButton pay zero extra First-Load JS bytes.
 */
import { forwardRef, useEffect, useRef } from 'react';

export const SATIN_BUTTON_VARIANTS = ['primary', 'secondary', 'danger', 'ghost', 'card'];
export const SATIN_SIZES = ['sm', 'md', 'lg'];

function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export const SatinButton = forwardRef(function SatinButton(
  { variant = 'secondary', size = 'md', pressed, type = 'button', className, children, ...rest },
  ref,
) {
  const v = pick(variant, SATIN_BUTTON_VARIANTS, 'secondary');
  const s = pick(size, SATIN_SIZES, 'md');
  return (
    <button
      ref={ref}
      type={type}
      className={cx('cmd-satin-btn', className)}
      data-variant={v}
      data-size={s}
      aria-pressed={typeof pressed === 'boolean' ? pressed : undefined}
      {...rest}
    >
      {children}
    </button>
  );
});

export const SatinChip = forwardRef(function SatinChip(
  { selected = false, tone = 'default', type = 'button', className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('cmd-satin-chip', className)}
      data-tone={pick(tone, ['default', 'danger'], 'default')}
      aria-pressed={Boolean(selected)}
      {...rest}
    >
      {children}
    </button>
  );
});

export const SatinPanel = forwardRef(function SatinPanel(
  { as: Tag = 'div', depth = 'raised', className, children, ...rest },
  ref,
) {
  const d = pick(depth, ['raised', 'inset', 'row'], 'raised');
  return (
    <Tag ref={ref} className={cx('cmd-satin-panel', className)} data-depth={d} {...rest}>
      {children}
    </Tag>
  );
});

export function SatinDialog({
  id, open = true, onDismiss, labelledBy, label, tone = 'info', className, sheetClassName, style, children,
}) {
  const prevFocus = useRef(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    prevFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape' && typeof onDismissRef.current === 'function') {
        e.preventDefault();
        onDismissRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      const el = prevFocus.current;
      prevFocus.current = null;
      if (el && el.isConnected) try { el.focus(); } catch { /* ignore */ }
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className={cx('cmd-satin-scrim', className)} onClick={onDismiss} data-satin-scrim="">
      <div
        className={cx('cmd-satin-sheet', sheetClassName)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        data-satin-dialog={id}
        data-tone={pick(tone, ['info', 'warning', 'danger'], 'info')}
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
