/**
 * Quick Jump dock spacing (2026-12-07 QA, A16 / B-22).
 *
 * The Power Host's floating toolbar (Quick Jump, rulebook, shortcuts, mute;
 * bottom-left on desktop) and its urgent floor-call pill (bottom-right) sat on
 * top of page content: the desk's Join Wait List button, the last event's
 * Reschedule button on Tournament Maintenance (nothing left to scroll), and
 * the left end of every Tournament Director bottom nav.
 *
 * Fixed at the root instead of page by page:
 *  1. The page keeps an empty strip at the bottom of its document as tall as
 *     the toolbar, so whatever is last on a page can always be scrolled clear.
 *  2. A page that docks its own full-width bar to the bottom of the screen
 *     (the TD nav) lifts the toolbar above that bar instead of under it.
 */
export const DOCK_GAP_PX = 16;
export const DOCK_TOOLBAR_PX = 40;
export const DOCK_STYLE_ID = 'cmd-quickjump-dock-style';
export const DOCK_BODY_CLASS = 'cmd-quickjump-dock';

/** Bottom padding a page needs so the toolbar never covers its last row. */
export function reserveFor(barHeight) {
  return DOCK_GAP_PX + DOCK_TOOLBAR_PX + DOCK_GAP_PX + Math.max(0, Math.round(barHeight || 0));
}

/**
 * Height of a full-width bar the page has fixed to the bottom of the screen,
 * or 0. `doc`/`win` are injectable for tests.
 */
export function measureBottomBar(doc = document, win = window) {
  const vw = win.innerWidth || 0;
  const vh = win.innerHeight || 0;
  let tallest = 0;
  const candidates = doc.querySelectorAll('nav, footer, [data-bottom-bar]');
  candidates.forEach((el) => {
    if (el.closest && el.closest('[data-power-host]')) return;
    const style = win.getComputedStyle(el);
    if (style.position !== 'fixed' || style.display === 'none' || style.visibility === 'hidden') return;
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.height > vh / 3) return;
    if (r.bottom < vh - 2 || r.width < vw * 0.6) return;
    tallest = Math.max(tallest, r.height);
  });
  return Math.round(tallest);
}

export function dockCss() {
  return `@media (min-width: 768px) {
  body.${DOCK_BODY_CLASS} { padding-bottom: var(--cmd-quickjump-reserve, ${reserveFor(0)}px); }
}
@media print { body.${DOCK_BODY_CLASS} { padding-bottom: 0; } }`;
}

/** Install the reserve on <body>; returns an updater and a remover. */
export function installDock(doc = document) {
  if (!doc.getElementById(DOCK_STYLE_ID)) {
    const el = doc.createElement('style');
    el.id = DOCK_STYLE_ID;
    el.textContent = dockCss();
    doc.head.appendChild(el);
  }
  doc.body.classList.add(DOCK_BODY_CLASS);
  const update = (barHeight) => {
    doc.body.style.setProperty('--cmd-quickjump-reserve', `${reserveFor(barHeight)}px`);
  };
  update(0);
  const remove = () => {
    doc.body.classList.remove(DOCK_BODY_CLASS);
    doc.body.style.removeProperty('--cmd-quickjump-reserve');
  };
  return { update, remove };
}

/*
 * Collapsed dock (2026-12-11, Promotions and Displays lane 4).
 *
 * The reserve above only clears the LAST row of a page. While a page scrolls,
 * the four-button toolbar (about 290 px wide) still sat over list rows and
 * over the third promotion card. The toolbar now rests as one small button
 * that opens to the full toolbar on hover, keyboard focus or a first tap, and
 * that small button steps aside (fades out and lets clicks through) whenever
 * a control of the page lies under it. Cmd+K and "?" keep working meanwhile,
 * and tabbing to the button brings it back.
 */
export const DOCK_BUTTON_PX = 36;
export const DOCK_LEFT_PX = 8;

export const DOCK_CONTROL_SELECTOR = [
  'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="checkbox"]', '[role="switch"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** True when two {left, top, right, bottom} rectangles share any area. */
export function rectsIntersect(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** Where the collapsed button sits for a viewport height and bottom offset. */
export function collapsedRect(viewportHeight, bottomOffset) {
  const bottom = viewportHeight - bottomOffset;
  return { left: DOCK_LEFT_PX, right: DOCK_LEFT_PX + DOCK_BUTTON_PX, top: bottom - DOCK_BUTTON_PX, bottom };
}

/**
 * First visible page control whose box meets `rect`, or null. Controls inside
 * the power host itself are ignored. `win` is injectable for tests.
 */
export function findCoveredControl(doc, rect, win = (typeof window !== 'undefined' ? window : null)) {
  const nodes = doc.querySelectorAll(DOCK_CONTROL_SELECTOR);
  for (const el of nodes) {
    if (el.closest && el.closest('[data-power-host]')) continue;
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) continue;
    if (!rectsIntersect(r, rect)) continue;
    if (win && win.getComputedStyle) {
      const s = win.getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.pointerEvents === 'none') continue;
    }
    return el;
  }
  return null;
}
