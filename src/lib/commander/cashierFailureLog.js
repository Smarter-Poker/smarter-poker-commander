// @ts-check
/**
 * Cashier failures in the venue health metrics (2026-12-18).
 *
 * A cage request the server turns away was visible only to the cashier who got
 * the message and in the server log. A room whose registrations started
 * failing looked healthy on the Venue Scanner & Station Health panel, which
 * counted successful scans only.
 *
 * This records one row per turned-away cage request in the store that panel
 * already reads (commander_activity_log, CLAUDE.md law 3.2: the existing venue
 * health metrics, no external telemetry). It is attached in applyRateLimit,
 * the one place every mutating route passes, the same way as venuePush.js, so
 * a new refusal in a cage route is counted without anyone remembering to.
 *
 * The row holds the action, the code and the status. Never a player name, a
 * message text, an amount or a card: the point is the count.
 */
export const CASHIER_FAILURE_EVENT = 'cashier_failure';
const WRITE_TIMEOUT_MS = 600;

/** @type {Array<[string, RegExp, string, string]>} */
const CAGE_ACTIONS = [
  ['POST', /^members\/scan$/, 'card_lookup', 'Card Lookup'],
  ['POST', /^tournaments\/[^/]+\/register$/, 'registration', 'Tournament Registration'],
  ['DELETE', /^tournaments\/[^/]+\/(?:register|entries)$/, 'cancel_registration', 'Cancel Registration'],
  ['POST', /^tournaments\/[^/]+\/entries\/[^/]+\/(?:rebuy|addon)$/, 'rebuy_addon', 'Rebuy Or Add-On'],
  ['POST', /^tournaments\/[^/]+\/entries\/[^/]+\/pay$/, 'tournament_payout', 'Tournament Payout'],
  ['PATCH', /^cashier(?:\/|$)/, 'void', 'Void Or Refund'],
  ['POST', /^cashier(?:\/|$)/, 'cage_transaction', 'Cage Transaction'],
];

/** The cage action a request is, or null when it is not one. */
export function cageActionFor(method, url) {
  const path = String(url || '').split('?')[0].replace(/^\/api\/(commander\/)?/, '').replace(/\/+$/, '');
  const verb = String(method || '').toUpperCase();
  const hit = CAGE_ACTIONS.find(([m, pattern]) => m === verb && pattern.test(path));
  return hit ? { action: hit[2], label: hit[3] } : null;
}

// Answered before anyone was recognised, or by the limiter itself: these say
// nothing about the cage, and counting them would let a stranger fill the log.
const NOT_THE_CAGE = new Set([401, 405, 429]);

/** 'failed' is ours to fix (5xx); 'refused' is a rule answering (4xx). */
export function failureKind(status) {
  const n = Number(status);
  if (!(n >= 400) || NOT_THE_CAGE.has(n)) return null;
  return n >= 500 ? 'failed' : 'refused';
}

/** The route's own code, from the body it is about to send. Codes only, never text. */
export function failureCode(payload) {
  let body = payload;
  if (typeof payload === 'string' || (typeof Buffer !== 'undefined' && Buffer.isBuffer(payload))) {
    const text = String(payload);
    if (text.length > 20_000) return 'NO_CODE';
    try { body = JSON.parse(text); } catch { return 'NO_CODE'; }
  }
  const code = body?.error?.code || body?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,59}$/.test(code) ? code : 'NO_CODE';
}

export function failureRow({ venueId, action, label, status, code, kind }) {
  return {
    venue_id: venueId,
    event_type: CASHIER_FAILURE_EVENT,
    message: `${label} ${kind === 'failed' ? 'Failed' : 'Refused'}`,
    detail: code,
    metadata: { action, code, status, kind },
  };
}

/** Write one row. Bounded and best effort: a metric never delays or breaks an answer. */
export async function writeCashierFailure(row, { fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !row?.venue_id || typeof fetchImpl !== 'function') return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${String(url).replace(/\/$/, '')}/rest/v1/commander_activity_log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}`, Prefer: 'return=minimal' },
      body: JSON.stringify(row),
      signal: controller.signal,
    });
    if (!res?.ok) console.warn('[cashier-failure-log] not recorded:', res ? res.status : 'no response');
    return Boolean(res?.ok);
  } catch (err) {
    console.warn('[cashier-failure-log] not recorded:', err?.name === 'AbortError' ? 'timeout' : (err?.message || err));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const HOOKED = Symbol.for('commander.cashierFailureLog.hooked');

/**
 * Record a turned-away cage request just before its answer is sent. The answer
 * waits for the write (at most WRITE_TIMEOUT_MS) because a serverless function
 * may be frozen the moment its response ends.
 *
 * @param {any} req
 * @param {any} res
 * @param {{ verifiedVenueId?: (req: any) => (number|null), write?: typeof writeCashierFailure }} [opts]
 *   verifiedVenueId: the venue of the request's SIGNED staff session, or null. Nothing is recorded without one.
 */
export function attachCashierFailureLog(req, res, { verifiedVenueId, write = writeCashierFailure } = {}) {
  if (!req || !res || res[HOOKED] || typeof res.end !== 'function' || typeof verifiedVenueId !== 'function') return;
  const cage = cageActionFor(req.method, req.url);
  if (!cage) return;
  res[HOOKED] = true;
  const originalEnd = res.end;
  res.end = function cashierFailureEnd(...args) {
    res.end = originalEnd;
    const kind = failureKind(res.statusCode);
    const venueId = kind ? verifiedVenueId(req) : null;
    if (!venueId) return originalEnd.apply(res, args);
    const row = failureRow({ venueId, ...cage, status: Number(res.statusCode), code: failureCode(args[0]), kind });
    const send = () => originalEnd.apply(res, args);
    Promise.resolve().then(() => write(row)).then(send, send);
    return res;
  };
}

/** Panel summary from stored rows, worst first. Pure. */
export function summarizeCashierFailures(rows) {
  const groups = new Map();
  const totals = { total: 0, failed: 0, refused: 0 };
  for (const row of rows || []) {
    if (row?.event_type !== CASHIER_FAILURE_EVENT) continue;
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const kind = meta.kind === 'failed' ? 'failed' : 'refused';
    const code = String(meta.code || row.detail || 'NO_CODE');
    const key = `${meta.action}|${code}|${kind}`;
    totals.total += 1;
    totals[kind] += 1;
    const g = groups.get(key) || { action: meta.action || 'cage_transaction', label: String(row.message || '').replace(/ (Failed|Refused)$/, ''), code, kind, count: 0, last_at: null };
    g.count += 1;
    if (!g.last_at || String(row.created_at) > g.last_at) g.last_at = row.created_at;
    groups.set(key, g);
  }
  return {
    ...totals,
    reasons: [...groups.values()].sort((a, b) => Number(b.kind === 'failed') - Number(a.kind === 'failed') || b.count - a.count),
  };
}
