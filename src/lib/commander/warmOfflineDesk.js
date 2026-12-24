/**
 * Offline desk: once a desk page is idle, load the code-split screens its
 * offline actions need, so they still open after the connection drops. Called
 * by the on-demand CommanderPowerHost, so no page's first load carries it.
 */
const SCREENS = {
  '/commander/waitlist/desk': [
    () => import('../../components/commander/waitlist/AddPlayerModal'),
    () => import('../../components/commander/waitlist/WaitlistSecondaryModals'),
    () => import('./resilientWrite'),
  ],
  '/commander/members': [
    () => import('./offlineEnqueue'),
    () => import('./offlineQrCache'),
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
