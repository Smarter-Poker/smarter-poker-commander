/**
 * Club Commander PWA Service Worker
 *
 * - Pre-caches the PWA manifest on install and activates immediately.
 * - Serves immutable Next.js static assets (/_next/static/) cache-first.
 * - Serves document navigations network-only with a #SMARTERDESIGN dark
 *   offline recovery shell so poker room iPads and kiosks never display a
 *   blank white browser error page AND never cache authenticated HTML across
 *   staff shifts or PIN switches.
 * - Never intercepts or caches non-GET requests, /api/ calls, /_next/data/
 *   fetches, /auth/ callbacks, credentialed requests, or cross-origin traffic.
 * - Supports explicit cache purge via postMessage({ type: 'COMMANDER_PURGE_CACHES' })
 *   on sign-out or staff switch.
 */

const CACHE_NAME = 'commander-shell-v4';
const ZXING_WASM_CACHE_NAME = 'commander-qr-wasm-v1';
const PRECACHE_URLS = [
  '/manifest.json',
  '/fonts/commander-tv-tabular.woff2',
  '/media/tv-keepawake.mp4',
  '/media/tv-keepawake.webm',
];
const ZXING_PRECACHE_URLS = [
  '/zxing/zxing_reader.wasm',
];

function isTvDisplayShellPath(pathname) {
  if (!pathname || typeof pathname !== 'string') return false;
  if (pathname === '/tv' || pathname === '/commander/tv') return true;
  if (pathname.startsWith('/commander/displays/')) return true;
  return /^\/commander\/tournaments\/[^/]+\/(clock-display|seating-display|structure-display)$/.test(pathname);
}

function isZeroPiiStaticShellPath(pathname) {
  if (!pathname || typeof pathname !== 'string') return false;
  if (pathname === '/commander/floor') return true;
  return /^\/commander\/(dealer|tablet)\/[^/]+$/.test(pathname);
}

function isResponseSafeForStaticCache(response) {
  if (!response || !response.ok || response.type !== 'basic') return false;
  if (response.headers.get('set-cookie')) return false;
  const cacheControl = String(response.headers.get('cache-control') || '').toLowerCase();
  if (cacheControl.includes('private') || cacheControl.includes('no-store')) return false;
  return true;
}

function storeTvDisplayShell(origin, pathname, response) {
  if (!isResponseSafeForStaticCache(response)) return;
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html') || contentType.includes('application/json')) return;
  const copy = response.clone();
  const shellRequest = new Request(`${origin}${pathname}`);
  caches
    .open(CACHE_NAME)
    .then((cache) => cache.put(shellRequest, copy))
    .catch(() => {});
}

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Club Commander: Connection Lost</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      min-height: 100%;
      background: #040D18;
      color: #F2F7FF;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      width: 100%;
      max-width: 460px;
      background: #0A1829;
      border: 1px solid #445E77;
      border-radius: 16px;
      padding: 28px 24px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 999px;
      background: #132A42;
      border: 1px solid #2A4560;
      color: #F2F7FF;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      margin-bottom: 18px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #EF4444;
    }
    h1 {
      font-size: 20px;
      line-height: 1.3;
      font-weight: 700;
      color: #F2F7FF;
      margin-bottom: 10px;
    }
    p {
      font-size: 14px;
      line-height: 1.5;
      color: #BDD0E2;
      margin-bottom: 22px;
    }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 10px 20px;
      border-radius: 10px;
      border: 1px solid #1054AE;
      background: #0C55C0;
      color: #F2F7FF;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }
    button:hover {
      background: #1054AE;
    }
    .note {
      margin-top: 16px;
      font-size: 12px;
      color: #9FB3C8;
    }
  </style>
</head>
<body>
  <main class="card" role="alert">
    <div class="badge"><span class="dot" aria-hidden="true"></span><span>Offline Recovery Mode</span></div>
    <h1>Connection Lost: Retrying Automatically...</h1>
    <p>Poker Room Network Connection Was Interrupted. This Screen Will Reload Automatically As Soon As Connectivity Returns.</p>
    <button type="button" id="retry-connection">Retry Connection Now</button>
    <div class="note">Club Commander Poker Room Operations</div>
  </main>
  <script>
    (function () {
      // Wired here, not with an inline onclick: the smarter.poker policy this
      // app runs under refuses inline handler attributes (script-src-attr 'none').
      var retry = document.getElementById('retry-connection');
      if (retry) retry.addEventListener('click', function () { window.location.reload(); });
      window.addEventListener('online', function () {
        window.location.reload();
      });
      setInterval(function () {
        if (navigator.onLine) {
          window.location.reload();
        }
      }, 10000);
    })();
  </script>
</body>
</html>`;

function buildOfflineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.addAll(PRECACHE_URLS))
        .catch(() => {}),
      caches
        .open(ZXING_WASM_CACHE_NAME)
        .then((cache) => cache.addAll(ZXING_PRECACHE_URLS))
        .catch(() => {}),
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME && key !== ZXING_WASM_CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const type = event && event.data && event.data.type;
  if (type === 'COMMANDER_PURGE_CACHES' || type === 'COMMANDER_CLEAR_SENSITIVE_CACHES') {
    const purgePromise = caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .catch(() => {})
      .then(() => {
        if (event.ports && event.ports[0]) {
          try { event.ports[0].postMessage({ ok: true }); } catch { /* ignore */ }
        }
      });
    if (typeof event.waitUntil === 'function') {
      event.waitUntil(purgePromise);
    }
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!request || request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests, API routes, Next data fetches,
  // auth callback endpoints, or requests carrying auth/session headers.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/_next/data/')) return;
  if (url.pathname.startsWith('/auth/')) return;
  if (
    request.headers &&
    (request.headers.has('authorization') ||
      request.headers.has('x-staff-session') ||
      request.headers.has('x-device-credential'))
  ) {
    return;
  }

  // Cache-first for immutable Next.js static bundles, self-hosted TV fonts, local TV keep-awake media, and ZXing QR WASM
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname.startsWith('/media/') ||
    url.pathname.startsWith('/zxing/')
  ) {
    const isZxing = url.pathname.startsWith('/zxing/');
    const targetCache = isZxing ? ZXING_WASM_CACHE_NAME : CACHE_NAME;
    event.respondWith(
      caches.match(request, isZxing ? { ignoreSearch: true } : undefined).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            const contentType = String(response?.headers?.get('content-type') || '').toLowerCase();
            if (isResponseSafeForStaticCache(response) && !contentType.includes('application/json')) {
              const copy = response.clone();
              caches
                .open(targetCache)
                .then((cache) => cache.put(request, copy))
                .catch(() => {});
            }
            return response;
          })
          .catch(() => new Response('', { status: 503, statusText: 'Offline' }));
      })
    );
    return;
  }

  // Document navigations:
  // - Public TV display shells (/tv, /commander/tv, /commander/displays/*,
  //   excluding ?manage=1) use network-first with cached-shell fallback so a TV
  //   that loses Wi-Fi AND power-cycles still boots Next.js and renders its
  //   tvOfflineSnapshot.
  // - All staff/authenticated pages remain strictly network-only with the dark
  //   offline fallback so authenticated HTML is NEVER cached across staff shifts.
  if (request.mode === 'navigate') {
    const isTvNav = isTvDisplayShellPath(url.pathname) && url.searchParams.get('manage') !== '1';
    const isZeroPiiShellNav = isZeroPiiStaticShellPath(url.pathname);
    if (isTvNav || isZeroPiiShellNav) {
      const shellKey = new Request(`${url.origin}${url.pathname}`);
      event.respondWith(
        fetch(request)
          .then((response) => {
            storeTvDisplayShell(url.origin, url.pathname, response);
            return response;
          })
          .catch(() => caches.match(shellKey).then((cached) => cached || buildOfflineResponse()))
      );
      return;
    }
    event.respondWith(
      fetch(request).catch(() => buildOfflineResponse())
    );
  }
});

const DEFAULT_PUSH_ICON = '/images/commander/icons/mg-floor-map.png';
const FLOOR_CALL_URGENCY_VIBRATE = [200, 100, 200, 100, 400];
const FLOOR_CALL_QUICK_ACTIONS = [
  { action: 'claim_call', title: 'Claim Ruling' },
  { action: 'dispatch_runner', title: 'Dispatch Runner' },
  { action: 'approve_move', title: 'Approve Move' },
];
const FLOOR_CALL_ACTION_IDS = new Set(['claim_call', 'dispatch_runner', 'approve_move']);

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch {
      try {
        const text = event.data.text();
        payload = text ? { body: text } : {};
      } catch {
        payload = {};
      }
    }
  }

  const nestedData = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const floorCallId =
    payload.floor_call_id
    || nestedData.floor_call_id
    || (payload.type === 'floor_call' ? payload.call_id || payload.id : null)
    || (nestedData.type === 'floor_call' ? nestedData.call_id || nestedData.id : null)
    || null;
  const isFloorCall =
    payload.type === 'floor_call'
    || nestedData.type === 'floor_call'
    || Boolean(floorCallId);

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : isFloorCall
        ? 'Floor Call Alert'
        : 'Club Commander Alert';
  const body =
    typeof payload.body === 'string' && payload.body.trim()
      ? payload.body.trim()
      : typeof payload.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : 'You Have A New Poker Room Update.';
  const icon =
    typeof payload.icon === 'string' && payload.icon.trim()
      ? payload.icon.trim()
      : DEFAULT_PUSH_ICON;
  const badge =
    typeof payload.badge === 'string' && payload.badge.trim()
      ? payload.badge.trim()
      : DEFAULT_PUSH_ICON;
  const tag =
    typeof payload.tag === 'string' && payload.tag.trim()
      ? payload.tag.trim()
      : isFloorCall && floorCallId
        ? `floor-call-${floorCallId}`
        : 'commander-alert';
  const targetUrl =
    typeof nestedData.url === 'string' && nestedData.url.trim()
      ? nestedData.url.trim()
      : typeof payload.url === 'string' && payload.url.trim()
        ? payload.url.trim()
        : isFloorCall
          ? '/commander/floor-calls'
          : '/commander';

  const options = {
    body,
    icon,
    badge,
    tag,
    renotify: isFloorCall ? true : Boolean(payload.renotify),
    requireInteraction: isFloorCall ? true : Boolean(payload.requireInteraction),
    ...(isFloorCall
      ? {
          actions: Array.isArray(payload.actions) && payload.actions.length > 0
            ? payload.actions
            : FLOOR_CALL_QUICK_ACTIONS,
          vibrate: Array.isArray(payload.vibrate) && payload.vibrate.length > 0
            ? payload.vibrate
            : FLOOR_CALL_URGENCY_VIBRATE,
        }
      : {}),
    data: {
      ...nestedData,
      ...(isFloorCall ? { type: 'floor_call' } : {}),
      ...(floorCallId ? { floor_call_id: String(floorCallId) } : {}),
      url: targetUrl,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notifData = (event.notification && event.notification.data) || {};
  const clickedAction = typeof event.action === 'string' ? event.action.trim() : '';
  const isFloorQuickAction = FLOOR_CALL_ACTION_IDS.has(clickedAction);
  const floorCallId = notifData.floor_call_id || notifData.call_id || notifData.id || '';

  const defaultActionUrl =
    isFloorQuickAction && floorCallId
      ? `/commander/floor-calls?call_id=${encodeURIComponent(String(floorCallId))}&quick_action=${encodeURIComponent(clickedAction)}`
      : null;

  const rawUrl =
    defaultActionUrl
    || (typeof notifData.url === 'string' && notifData.url.trim()
      ? notifData.url.trim()
      : '/commander');

  let resolvedUrl;
  try {
    const hasUnsafeChars = /[\u0000-\u001F\u007F\\]/.test(rawUrl);
    const parsed = hasUnsafeChars ? null : new URL(rawUrl, self.location.origin);
    if (
      parsed &&
      parsed.origin === self.location.origin &&
      (parsed.protocol === 'https:' || parsed.protocol === 'http:')
    ) {
      resolvedUrl = parsed.href;
    } else {
      resolvedUrl = new URL('/commander', self.location.origin).href;
    }
  } catch {
    resolvedUrl = new URL('/commander', self.location.origin).href;
  }

  const dispatchQuickAction =
    isFloorQuickAction && floorCallId
      ? fetch('/api/commander/floor-calls', {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: String(floorCallId),
            quick_action: clickedAction,
          }),
        }).catch(() => null)
      : Promise.resolve(null);

  event.waitUntil(
    Promise.all([
      dispatchQuickAction,
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
    ]).then(([, windowClients]) => {
      if (isFloorQuickAction && floorCallId) {
        for (const client of windowClients) {
          if (client.url && client.url.startsWith(self.location.origin) && typeof client.postMessage === 'function') {
            try {
              client.postMessage({
                type: 'COMMANDER_FLOOR_CALL_QUICK_ACTION',
                callId: String(floorCallId),
                quickAction: clickedAction,
              });
            } catch {
              /* ignore */
            }
          }
        }
      }
      for (const client of windowClients) {
        if (client.url === resolvedUrl && 'focus' in client) {
          return client.focus();
        }
      }
      for (const client of windowClients) {
        if (client.url && client.url.startsWith(self.location.origin) && 'focus' in client) {
          if ('navigate' in client && typeof client.navigate === 'function') {
            return client.navigate(resolvedUrl).then((navigated) => (navigated ? navigated.focus() : client.focus()));
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(resolvedUrl);
      }
      return undefined;
    })
  );
});
