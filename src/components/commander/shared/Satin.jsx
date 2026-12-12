/**
 * Satin primitives (Lane B, 2026-12-11).
 *
 * The Members satin depth (#347, #356) - a raised upper highlight and a lower
 * cast shadow on every surface and control - was painted over pages by broad
 * selectors in styles/commander-smarterdesign.css. Any page that authored its
 * own flat `bg-*` button or inline `background:` was a page somebody had to
 * remember to sweep, and the owner kept finding the ones nobody did.
 *
 * These components carry the material BY CONSTRUCTION. Their classes are
 * defined once in styles/commander-satin-primitives.css from the same
 * variables the Members page uses (--sd-control, --sd-cobalt,
 * --sd-danger-key, --sd-navy, --sd-key-depth, --sd-panel-depth,
 * --sd-row-depth), so they look the same inside or outside the staff
 * workspace scope, in a portal, or in a dialog.
 *
 * Callers pass layout (flex, gap, padding, width, margin) through className
 * or style. The face, rim, shadow, focus ring, pressed and disabled states
 * belong to the primitive: do not add `bg-*`, a `background` style, a border
 * colour or a box-shadow to one. tests/unit/satinPrimitives.law.test.js pins
 * the markup; scripts/scan-flat-buttons.mjs keeps new raw flat buttons off
 * Commander pages.
 */
import { forwardRef } from 'react';

export const SATIN_BUTTON_VARIANTS = ['primary', 'secondary', 'danger', 'ghost', 'card'];
export const SATIN_SIZES = ['sm', 'md', 'lg'];

function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

/**
 * A raised satin key. `variant` is primary (cobalt), secondary (steel),
 * danger (garnet), ghost (quiet steel with ice text) or card (a whole
 * selectable navy panel, e.g. a table tile). `pressed` renders a toggle
 * (aria-pressed): keys light cobalt, a card takes a cobalt rim.
 */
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

/**
 * A small rounded satin chip (filters, segmented choices). Its face is
 * shallower than a key, as the Members quick filters were approved.
 * `tone="danger"` lights a selected alert chip garnet instead of cobalt.
 */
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

/**
 * A satin surface. `depth="raised"` is a page panel; `depth="inset"` is a
 * quieter nested panel; `depth="row"` is a list row. `as` picks the element.
 */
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

/**
 * A modal popup: scrim plus a satin sheet. `id` is the popup's registry id
 * (src/components/commander/shared/staffRouteRegistry.js SATIN_DIALOG_IDS);
 * the law test fails on an id that is not registered. Clicking the scrim
 * calls onDismiss; clicks inside the sheet do not.
 */
export function SatinDialog({
  id, open = true, onDismiss, labelledBy, label, tone = 'info', className, sheetClassName, style, children,
}) {
  if (!open) return null;
  // The sheet, not the scrim, is the dialog: assistive technology reads the
  // sheet, and the shared dialog finish in commander-smarterdesign.css paints
  // a [role="dialog"] element navy, which must never be the full-screen scrim.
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
