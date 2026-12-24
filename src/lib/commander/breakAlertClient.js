/**
 * Registers this browser for a tournament's break alerts. Returns true only
 * when the server confirmed it. The page used to ignore the answer, so "Alerts
 * On" was shown over a registration that always failed.
 */
export async function registerBreakAlert({ tournamentId, subscription, locale, fetchImpl = fetch }) {
  const valid = Boolean(subscription?.endpoint && subscription?.keys?.p256dh && subscription?.keys?.auth);
  try {
    const res = await fetchImpl(`/api/commander/tournaments/${encodeURIComponent(tournamentId)}/break-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(valid ? { subscription, locale } : { channel: 'browser', locale }),
    });
    const json = await res.json().catch(() => null);
    return Boolean(res.ok && json?.success);
  } catch {
    return false;
  }
}
