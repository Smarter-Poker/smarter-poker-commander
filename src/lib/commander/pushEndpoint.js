/**
 * Route audit 2026-12-10 (CMD-G). A browser Web Push subscription names the
 * address the server posts to when it sends an alert. POST
 * /api/notifications/push-subscribe accepted any https address and POST
 * /api/notifications/subscribe any text at all, and the sender then posted a
 * signed request to it from the server, so a registration could point the
 * server at an internal address or any host on the internet. A browser only
 * ever hands out an address on one of the push services below, so only those
 * are stored or sent to. Pure.
 */

const EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);
const HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com'];

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/** True for an https address on a browser Web Push service, default port, no IP literal. */
export function isBrowserPushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 1024) return false;
  let url;
  try { url = new URL(value.trim()); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || IPV4_RE.test(host) || host.includes(':') || host.startsWith('[')) return false;
  if (EXACT_HOSTS.has(host)) return true;
  return HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export default { isBrowserPushEndpoint };
