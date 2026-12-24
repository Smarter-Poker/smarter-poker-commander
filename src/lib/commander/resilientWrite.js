/**
 * Resilient Offline-Capable Write Layer for Club Commander
 *
 * Wraps `commanderFetch` for staff write mutations with:
 *  1. Automatic `X-Idempotency-Key` UUID header on POST/PATCH/PUT/DELETE writes
 *     so double-taps and retries never duplicate financial or operational side effects.
 *  2. Optional Optimistic Concurrency Control (`expectedUpdatedAt` -> `If-Match` &
 *     `X-Expected-Updated-At` headers) with clean `409 CONFLICT` reporting.
 *  3. Automatic IndexedDB (`enqueueIdbMutation`) queueing on true network outages
 *     (`navigator.onLine === false`, fetch `TypeError`, or transient `503`/`504`),
 *     returning `{ ok: true, queuedOffline: true, mutation }` so staff screens
 *     display an honest "Queued Offline — Will Auto-Sync" indicator rather than
 *     failing hard or faking server persistence.
 */
import { commanderFetch } from './commanderFetch';
import { offlineWriteContext } from './offlineContext';

// The IndexedDB queue is needed only when a write fails for lack of network,
// so it is not part of the first load of the desk and cashier screens
// (2026-12-11). It is warmed as soon as the page is idle, so it is already in
// memory by the time a connection drops; if it still cannot be loaded, the
// write reports that it could not be queued instead of pretending it was.
let offlineQueueModule = null;
export function loadOfflineQueue() {
  if (!offlineQueueModule) {
    offlineQueueModule = import(/* webpackChunkName: "queue" */ './offlineEnqueue').catch((err) => {
      offlineQueueModule = null;
      throw err;
    });
  }
  return offlineQueueModule;
}
if (typeof window !== 'undefined') {
  const warm = () => { loadOfflineQueue().catch(() => {}); };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warm, { timeout: 4000 });
  else setTimeout(warm, 1500);
}

const MUTATION_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export function createIdempotencyKey(prefix = 'cmd') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isOfflineNetworkError(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return false;
  const msg = String(err.message || err).toLowerCase();
  return (
    err.name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('offline')
  );
}

function isBrowserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function normalizeHeaders(rawHeaders) {
  const out = {};
  if (!rawHeaders) return out;
  if (typeof Headers !== 'undefined' && rawHeaders instanceof Headers) {
    rawHeaders.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const [k, v] of rawHeaders) {
      if (k) out[k] = String(v);
    }
    return out;
  }
  if (typeof rawHeaders === 'object') {
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
  }
  return out;
}

function parseBodyForQueue(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }
  return body;
}

/**
 * Executes a staff write request with automatic idempotency key, optimistic
 * concurrency headers, and transparent offline IndexedDB queueing on network loss.
 *
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {object} [meta]
 * @param {string} [meta.actionType]       - Offline action key (e.g., 'waitlist_join')
 * @param {string} [meta.label]            - Human-readable queue label
 * @param {string} [meta.entityKey]        - Optional entity key for conflict reconciliation
 * @param {string} [meta.expectedUpdatedAt]- Optional ISO timestamp for CAS (`If-Match`)
 * @param {boolean} [meta.allowOfflineQueue=true]
 * @param {typeof commanderFetch} [meta.fetchImpl]
 */
export async function resilientWrite(url, init = {}, meta = {}) {
  const method = String(init.method || 'POST').toUpperCase();
  const headers = normalizeHeaders(init.headers);
  const staffContext = offlineWriteContext();
  const allowOfflineQueue = meta.allowOfflineQueue !== false
    // A practice write is never real work to send later (practiceWall.js).
    && !(typeof window !== 'undefined' && window.__cashierPractice);
  const fetcher = typeof meta.fetchImpl === 'function' ? meta.fetchImpl : commanderFetch;

  // Ensure Content-Type when sending JSON body
  if (init.body !== undefined && init.body !== null && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json';
  }

  // Attach idempotency key on all mutations unless caller already supplied one
  let idempotencyKey = headers['X-Idempotency-Key'] || headers['x-idempotency-key'] || headers['Idempotency-Key'] || headers['idempotency-key'];
  if (MUTATION_METHODS.has(method) && !idempotencyKey) {
    idempotencyKey = createIdempotencyKey(meta.actionType || 'write');
    headers['X-Idempotency-Key'] = idempotencyKey;
  }

  // Attach optimistic concurrency headers when caller provides expectedUpdatedAt
  if (meta.expectedUpdatedAt) {
    if (!headers['If-Match']) headers['If-Match'] = `"${String(meta.expectedUpdatedAt)}"`;
    if (!headers['X-Expected-Updated-At']) headers['X-Expected-Updated-At'] = String(meta.expectedUpdatedAt);
  }

  const requestInit = {
    ...init,
    method,
    headers,
    body:
      init.body !== undefined && init.body !== null && typeof init.body !== 'string'
        ? JSON.stringify(init.body)
        : init.body,
  };

  const enqueueNow = async () => {
    let queue = null;
    if (allowOfflineQueue) {
      try {
        queue = await loadOfflineQueue();
      } catch {
        queue = null;
      }
    }
    const resolved = queue ? queue.resolveOfflineActionUrl(meta.actionType, url) : null;
    if (!allowOfflineQueue || !resolved) {
      return {
        ok: false,
        status: 0,
        queuedOffline: false,
        conflict: false,
        data: null,
        error: 'Network Offline — Action Cannot Be Queued',
      };
    }
    const mutation = await queue.enqueueIdbMutation({
      url: resolved,
      staff_context: staffContext,
      method,
      body: parseBodyForQueue(init.body),
      headers,
      idempotency_key: idempotencyKey,
      action_type: meta.actionType || 'generic_mutation',
      entity_key: meta.entityKey || null,
      label: meta.label || `${method} ${resolved}`,
    });
    return {
      ok: Boolean(mutation),
      status: 202,
      queuedOffline: Boolean(mutation),
      conflict: false,
      mutation,
      data: { success: Boolean(mutation), queued_offline: Boolean(mutation), mutation },
      error: mutation ? null : 'Unable To Queue Offline Action',
    };
  };

  if (allowOfflineQueue && isBrowserOffline()) {
    return enqueueNow();
  }

  try {
    const res = await fetcher(url, requestInit);
    const status = Number(res?.status || 0);

    // Queue on transient gateway/service outages when offline queueing is permitted
    if (allowOfflineQueue && (status === 503 || status === 504)) {
      return enqueueNow();
    }

    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }

    if (status === 409) {
      const errMsg =
        typeof json?.error === 'string'
          ? json.error
          : json?.error?.message || 'Conflict: Record Was Updated By Another Device';
      const serverState = json?.server_state || json?.data || null;
      if (meta.recordConflict !== false) {
        try {
          const { addConflict } = await import('./conflictBus');
          addConflict({
            url,
            method,
            label: meta.label || `${method} ${url}`,
            actionType: meta.actionType || 'generic_mutation',
            entityKey: meta.entityKey || null,
            localPayload: parseBodyForQueue(init.body),
            serverState,
            error: errMsg,
          });
        } catch {
          // conflict bus recording is non-blocking
        }
      }
      return {
        ok: false,
        status: 409,
        queuedOffline: false,
        conflict: true,
        serverState,
        data: json,
        res,
        error: errMsg,
      };
    }

    const ok = Boolean(res?.ok) && json?.success !== false;
    const errMsg = ok
      ? null
      : (typeof json?.error === 'string'
        ? json.error
        : json?.error?.message || json?.message || `Request Failed (${status || 'Error'})`);

    return {
      ok,
      status,
      queuedOffline: false,
      conflict: false,
      data: json,
      res,
      error: errMsg,
    };
  } catch (err) {
    if (allowOfflineQueue && isOfflineNetworkError(err)) {
      return enqueueNow();
    }
    return {
      ok: false,
      status: 0,
      queuedOffline: false,
      conflict: false,
      data: null,
      error: err?.message || 'Network Request Failed',
    };
  }
}

export default resilientWrite;
