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
import { forwardRef, useEffect, useRef } from 'react';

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
 *
 * @typedef {import('react').ButtonHTMLAttributes<HTMLButtonElement> & {
 *   variant?: string,
 *   size?: string,
 *   pressed?: boolean,
 * }} SatinButtonProps
 */
/** @type {import('react').ForwardRefExoticComponent<SatinButtonProps & import('react').RefAttributes<HTMLButtonElement>>} */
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
 *
 * @typedef {import('react').ButtonHTMLAttributes<HTMLButtonElement> & {
 *   selected?: boolean,
 *   tone?: string,
 * }} SatinChipProps
 */
/** @type {import('react').ForwardRefExoticComponent<SatinChipProps & import('react').RefAttributes<HTMLButtonElement>>} */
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

// Informational status on a player display is never a toggle or a tab stop.
export function SatinBadge({ tone, className, children }) {
  return (
    <span className={cx('cmd-satin-chip', 'cmd-satin-badge', className)}
      data-tone={pick(tone, ['default', 'danger'], 'default')}>
      {children}
    </span>
  );
}

/**
 * A satin surface. `depth="raised"` is a page panel; `depth="inset"` is a
 * quieter nested panel; `depth="row"` is a list row. `as` picks the element.
 *
 * @typedef {import('react').HTMLAttributes<HTMLElement> & {
 *   as?: import('react').ElementType,
 *   depth?: string,
 * }} SatinPanelProps
 */
/** @type {import('react').ForwardRefExoticComponent<SatinPanelProps & import('react').RefAttributes<HTMLElement>>} */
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

const FOCUSABLE = 'a[href],area[href],button,input,select,textarea,iframe,[contenteditable="true"],[tabindex]';
const dialogStack = [];
const focusEl = (el) => el?.focus?.({ preventScroll: true });

function getFocusables(root) {
  if (!root) return [];
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter((el) => {
    if (el.disabled || el.tabIndex === -1 || el.type === 'hidden') return false;
    for (let n = el; n && n !== root; n = n.parentElement) {
      if (n.hidden || n.hasAttribute('inert') || n.getAttribute('aria-hidden') === 'true') return false;
      const s = window.getComputedStyle?.(n);
      if (s && (s.display === 'none' || s.visibility === 'hidden')) return false;
    }
    return true;
  });
}

/**
 * The keyboard behavior of every modal window, for SatinDialog and for a
 * window that draws its own layer. Attach the returned ref to the sheet.
 * Without it focus stays on the page behind: Tab walks hidden keys and Enter
 * presses the tile under the window (Cashier Buy-In, 2026-12-18).
 */
export function useDialogFocus({ open = true, onDismiss, disableEscape = false, pauseFocusTrap = false, focusSheet = false } = {}) {
  const sheetRef = useRef(null);
  const metaRef = useRef({ wasOpen: false, prev: null, onDismiss, disableEscape, pauseFocusTrap });
  metaRef.current.onDismiss = onDismiss;
  metaRef.current.disableEscape = disableEscape;
  metaRef.current.pauseFocusTrap = pauseFocusTrap;

  if (open && !metaRef.current.wasOpen) {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    metaRef.current.prev = typeof active?.focus === 'function' ? active : null;
  }

  useEffect(() => {
    const meta = metaRef.current;
    if (!open) {
      meta.wasOpen = false;
      meta.prev = null;
      return undefined;
    }

    meta.wasOpen = true;
    const sheet = sheetRef.current;
    const trigger = meta.prev;
    dialogStack.push(sheetRef);

    if (sheet && !sheet.contains(document.activeElement)) {
      // focusSheet: a keypad, where a stray Enter must not press the first key.
      focusEl((!focusSheet && getFocusables(sheet)[0]) || sheet);
    }

    const onKeyDown = (e) => {
      if (dialogStack[dialogStack.length - 1] !== sheetRef) return;
      if (e.key === 'Escape') {
        if (!meta.disableEscape && !e.defaultPrevented && meta.onDismiss) {
          e.preventDefault();
          e.stopPropagation();
          meta.onDismiss();
        }
        return;
      }
      if (e.defaultPrevented) return;
      const cur = e.key === 'Tab' && sheetRef.current;
      // A sheet parked under `hidden` (the camera is open) must not hold the keyboard.
      if (!cur || meta.pauseFocusTrap || cur.closest('[hidden]')) return;
      const list = getFocusables(cur);
      const active = document.activeElement;
      const outside = !cur.contains(active);
      if (!list.length) {
        e.preventDefault();
        focusEl(cur);
      } else if (e.shiftKey ? (active === list[0] || active === cur || outside) : (active === list[list.length - 1] || outside)) {
        e.preventDefault();
        focusEl(e.shiftKey ? list[list.length - 1] : list[0]);
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const i = dialogStack.lastIndexOf(sheetRef);
      if (i >= 0) dialogStack.splice(i, 1);
      meta.wasOpen = false;
      const top = dialogStack[dialogStack.length - 1];
      if (trigger && document.contains(trigger) && !trigger.hasAttribute('disabled') && !sheet?.contains(trigger) && (!top || top.current?.contains(trigger))) {
        focusEl(trigger);
      }
    };
  }, [open]);

  return sheetRef;
}

/**
 * A modal popup: scrim plus a satin sheet. `id` is the popup's registry id
 * (src/components/commander/shared/staffRouteRegistry.js SATIN_DIALOG_IDS);
 * the law test fails on an id that is not registered. Clicking the scrim
 * calls onDismiss; clicks inside the sheet do not.
 *
 * Automatically provides WCAG modal keyboard behavior for every dialog:
 *  - Captures trigger focus on open, moves initial focus into the sheet
 *    (preserving any child autoFocus), and restores focus on close.
 *  - Traps Tab / Shift+Tab inside the topmost dialog sheet.
 *  - Dismisses the topmost dialog on Escape unless `disableEscape` is true.
 */
export function SatinDialog({
  id,
  open = true,
  onDismiss,
  disableEscape = false,
  pauseFocusTrap = false,
  focusSheet = false,
  labelledBy,
  label,
  tone = 'info',
  className,
  sheetClassName,
  style,
  scrimRef,
  testId,
  'data-testid': dataTestId,
  children,
}) {
  const sheetRef = useDialogFocus({ open, onDismiss, disableEscape, pauseFocusTrap, focusSheet });

  if (!open) return null;
  // The sheet, not the scrim, is the dialog: assistive technology reads the
  // sheet, and the shared dialog finish in commander-smarterdesign.css paints
  // a [role="dialog"] element navy, which must never be the full-screen scrim.
  return (
    <div
      ref={scrimRef}
      className={cx('cmd-satin-scrim', className)}
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismiss?.();
      }}
      data-satin-scrim=""
    >
      <div
        ref={sheetRef}
        className={cx('cmd-satin-sheet', sheetClassName)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        data-satin-dialog={id}
        data-testid={dataTestId || testId}
        data-tone={pick(tone, ['info', 'warning', 'danger'], 'info')}
        tabIndex={-1}
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
