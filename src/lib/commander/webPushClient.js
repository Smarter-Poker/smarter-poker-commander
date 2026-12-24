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

export function isCommanderServiceWorkerHost(hostname = typeof window !== 'undefined' ? window.location?.hostname : '') {
  const host = String(hostname || '').trim().toLowerCase();
  return host !== 'smarter.poker' && host !== 'www.smarter.poker';
}

async function resolveServiceWorkerRegistration(timeoutMs = 3000) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (typeof navigator.serviceWorker.getRegistration === 'function') {
    const existing = await navigator.serviceWorker.getRegistration().catch(() => null);
    if (existing?.pushManager) return existing;
  }
  const readyPromise = navigator.serviceWorker.ready;
  if (!readyPromise || typeof readyPromise.then !== 'function') return null;

  let timer = null;
  try {
    return await Promise.race([
      readyPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(25, Number(timeoutMs) || 3000));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * This browser's push subscription, made if there is none. Null when the
 * browser, the page's origin or the server cannot do push.
 */
export async function browserPushSubscription(swReadyTimeoutMs = 3000) {
  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || '').trim();
  if (!isWebPushSupported() || !vapidPublicKey || !isCommanderServiceWorkerHost() || Notification.permission !== 'granted') return null;
  const registration = await resolveServiceWorkerRegistration(swReadyTimeoutMs);
  if (!registration?.pushManager) return null;
  const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });
  return typeof subscription?.toJSON === 'function' ? subscription.toJSON() : subscription || null;
}

/** The `k` capability of the waitlist status link this page was opened from, or ''. */
function currentLinkCapability() {
  try {
    return new URLSearchParams(window.location.search).get('k') || '';
  } catch {
    return '';
  }
}

/**
 * Requests permission and registers a native PushManager subscription with
 * `/api/commander/notifications/push-subscribe`.
 */
export async function subscribeToCommanderPush({
  venueId,
  scope = 'waitlist', // 'waitlist' | 'floor_staff'
  waitlistEntryId = null,
  waitlistCapability = '',
  headers = {},
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  swReadyTimeoutMs = 3000,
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
  if (!isWebPushSupported() || !vapidPublicKey || typeof fetchImpl !== 'function' || !isCommanderServiceWorkerHost()) {
    return {
      ok: true,
      mode: 'browser_notification_only',
      subscription: null,
    };
  }

  try {
    // Bounded wait: per the W3C SW spec, `navigator.serviceWorker.ready` never
    // settles when no Service Worker controls the page, which would otherwise
    // freeze the opt-in UI indefinitely.
    const registration = await resolveServiceWorkerRegistration(swReadyTimeoutMs);
    if (!registration?.pushManager) {
      return {
        ok: true,
        mode: 'browser_notification_only',
        warning: 'Push Service Worker Not Active Yet; Using Local Alerts',
      };
    }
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
        // The holder's capability from the status link. The server requires it
        // (or a sign-in as the entry's own account) since 2026-12-08.
        ...(scope === 'waitlist' ? { k: waitlistCapability || currentLinkCapability() } : {}),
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
