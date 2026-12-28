/**
 * Registers this phone for a tournament's break alerts, or takes it off.
 * True only when the server confirmed it. With a push subscription the server
 * sends the alert, so the page may be closed; without one the open page raises it.
 * @param {{ tournamentId: string | number, subscription?: any, locale?: string, enabled?: boolean, fetchImpl?: typeof fetch }} params
 * @returns {Promise<boolean>}
 */
export async function registerBreakAlert({ tournamentId, subscription, locale, enabled = true, fetchImpl = fetch }) {
  const valid = Boolean(subscription?.endpoint && subscription?.keys?.p256dh && subscription?.keys?.auth);
  try {
    const res = await fetchImpl(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/break-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(valid ? { subscription } : { channel: 'browser' }), locale, ...(enabled ? {} : { enabled: false }) }),
    });
    const json = await res.json().catch(() => null);
    return Boolean(res.ok && json?.success);
  } catch {
    return false;
  }
}
