/**
 * Standardized Satin form controls (2026-12-12):
 * SatinInput, SatinSelect, SatinTextarea, SatinSwitch.
 * Styled by styles/commander-satin-primitives.css with consistent 44px touch
 * targets, inset navy wells, #1054AE active states, and visible focus rings.
 */
import { forwardRef } from 'react';

function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

export const SatinInput = forwardRef(function SatinInput(
  { invalid = false, className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cx('cmd-satin-input', className)}
      aria-invalid={invalid ? 'true' : undefined}
      data-invalid={invalid ? 'true' : undefined}
      {...rest}
    />
  );
});

export const SatinSelect = forwardRef(function SatinSelect(
  { invalid = false, className, children, ...rest },
  ref,
) {
  return (
    <select
      ref={ref}
      className={cx('cmd-satin-input', 'cmd-satin-select', className)}
      aria-invalid={invalid ? 'true' : undefined}
      data-invalid={invalid ? 'true' : undefined}
      {...rest}
    >
      {children}
    </select>
  );
});

export const SatinTextarea = forwardRef(function SatinTextarea(
  { invalid = false, className, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      className={cx('cmd-satin-input', 'cmd-satin-textarea', className)}
      aria-invalid={invalid ? 'true' : undefined}
      data-invalid={invalid ? 'true' : undefined}
      {...rest}
    />
  );
});

export const SatinSwitch = forwardRef(function SatinSwitch(
  { checked = false, onChange, disabled = false, label, className, ...rest },
  ref,
) {
  const handleClick = (event) => {
    if (disabled) return;
    if (typeof onChange === 'function') onChange(!checked, event);
  };
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      disabled={disabled}
      onClick={handleClick}
      className={cx('cmd-satin-switch', className)}
      data-checked={checked ? 'true' : 'false'}
      {...rest}
    >
      <span className="cmd-satin-switch__track" aria-hidden="true">
        <span className="cmd-satin-switch__thumb" />
      </span>
    </button>
  );
});
