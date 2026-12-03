/**
 * Browser WebPush (VAPID) Opt-In Client Helper
 *
 * Manages native PWA PushManager subscriptions for player waitlist call-ups
 * (`/commander/waitlist/status/[id]`) and roaming floor staff (`/commander/floor-calls`),
 * registering subscriptions via `/api/commander/notifications/push-subscribe` with
 * graceful fallback to browser Notification API when VAPID key is not yet configured.
 */

export function urlBase64ToUint8Array(base64String) {
  const safe = String(base64String || '').trim();
  if (!safe) return new Uint8Array(0);
  const padding = '='.repeat((4 - (safe.length % 4)) % 4);
  const base64 = (safe + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = typeof atob === 'function'
    ? atob(base64)
    : Buffer.from(base64, 'base64').toString('binary');
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isWebPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

/**
 * Requests permission and registers a native PushManager subscription with
 * `/api/commander/notifications/push-subscribe`.
 */
export async function subscribeToCommanderPush({
  venueId,
  scope = 'waitlist', // 'waitlist' | 'floor_staff'
  waitlistEntryId = null,
  headers = {},
  fetchImpl = typeof fetch === 'function' ? fetch : null,
} = {}) {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, mode: 'unsupported', error: 'Browser Notifications Are Not Supported On This Device' };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return { ok: false, mode: 'denied', error: 'Notification Permission Was Declined' };
  }

  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim();
  if (!isWebPushSupported() || !vapidPublicKey || typeof fetchImpl !== 'function') {
    return {
      ok: true,
      mode: 'browser_notification_only',
      subscription: null,
    };
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
    }

    const res = await fetchImpl('/api/commander/notifications/push-subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        venue_id: venueId || null,
        scope,
        waitlist_entry_id: waitlistEntryId || null,
        subscription: typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription,
      }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.success) {
      return {
        ok: true,
        mode: 'browser_notification_only',
        warning: json?.error?.message || json?.error || 'Push Registration Deferred To Local Alerts',
      };
    }

    return {
      ok: true,
      mode: 'web_push',
      subscription: typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription,
    };
  } catch (err) {
    return {
      ok: true,
      mode: 'browser_notification_only',
      warning: err?.message || 'Push Registration Unavailable',
    };
  }
}

export default {
  urlBase64ToUint8Array,
  isWebPushSupported,
  subscribeToCommanderPush,
};
