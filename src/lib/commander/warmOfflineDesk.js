/**
 * Offline desk (2026-12-13): load, while the internet is up, the code-split
 * screens a desk action needs (add-player form, enrollment form, the offline
 * queue itself), so they still open after the connection drops. The service
 * worker keeps these immutable chunks cache-first. Runs once the page is idle.
 */
export function warmOfflineDesk(loaders) {
  if (typeof window === 'undefined') return;
  const run = () => {
    for (const load of loaders) {
      try { Promise.resolve(load()).catch(() => {}); } catch { /* best effort */ }
    }
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 6000 });
  else setTimeout(run, 3000);
}
