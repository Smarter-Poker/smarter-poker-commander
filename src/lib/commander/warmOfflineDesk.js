/**
 * Offline desk: once a desk page is idle, load the code-split screens its
 * offline actions need, so they still open after the connection drops. Called
 * by the on-demand CommanderPowerHost, so no page's first load carries it.
 *
 * The webpackChunkName is what makes this work. Without one, webpack may give
 * each import() of the same module its own file: this list had loaded one copy
 * of resilientWrite while Add To Waitlist asked for another, which could not be
 * fetched offline (2026-12-24). Every import() of a module listed here carries
 * the same name everywhere; tests/unit/offlineDeskFiles.law.test.js checks it.
 */
const SCREENS = {
  '/commander/waitlist/desk': [
    () => import(/* webpackChunkName: "desk-add" */ '../../components/commander/waitlist/AddPlayerModal'),
    () => import(/* webpackChunkName: "desk-more" */ '../../components/commander/waitlist/WaitlistSecondaryModals'),
    () => import(/* webpackChunkName: "write" */ './resilientWrite'),
  ],
  '/commander/members': [
    () => import(/* webpackChunkName: "queue" */ './offlineEnqueue'),
    () => import(/* webpackChunkName: "qr" */ './offlineQrCache'),
  ],
};

/** Returns a cancel function. */
export function warmOfflineDesk(pathname) {
  const screens = SCREENS[pathname];
  if (!screens || typeof window === 'undefined') return () => {};
  const timer = setTimeout(() => {
    for (const load of screens) load().catch(() => {});
  }, 2500);
  return () => clearTimeout(timer);
}
