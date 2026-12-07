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
