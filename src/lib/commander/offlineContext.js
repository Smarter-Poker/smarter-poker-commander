/**
 * Offline write identity (2026-12-11, split out of offlineQueue.js).
 *
 * resilientWrite captures the staff identity synchronously before a write
 * starts: a late network failure can arrive after the operator has already
 * moved to another room. This tiny module is all resilientWrite needs on a
 * page's first load; the IndexedDB queue itself (offlineQueue.js, about
 * 3.4 kB gzip) is loaded on demand and warmed once the page is idle
 * (docs/changelog/2026-12-11-lane-h-device-a11y-weight.md).
 */
export function offlineWriteContext() {
  try {
    const session = JSON.parse(window.localStorage.getItem('commander_staff'));
    return session ? JSON.stringify([String(session.venue_id), session.user_id, session.id, session.role]) : '';
  } catch { return ''; }
}
