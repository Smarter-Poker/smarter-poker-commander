/** Client helper for the login page (wave-2 QA D-18). */
/**
 * True when this browser holds a commander staff session that the server
 * refuses (expired, signed with an old secret, or edited). The stale session
 * is cleared so the next sign-in starts clean. Never throws.
 */
export async function staleStaffSessionRejected(fetchImpl) {
  let stored = '';
  try { stored = localStorage.getItem('commander_staff') || ''; } catch { return false; }
  if (!stored) return false;
  try {
    const res = await (fetchImpl || fetch)('/api/commander/settings', {
      headers: { 'x-staff-session': stored },
      cache: 'no-store',
    });
    if (res.status !== 401) return false;
    try { localStorage.removeItem('commander_staff'); } catch { /* ignore */ }
    return true;
  } catch {
    return false;
  }
}
