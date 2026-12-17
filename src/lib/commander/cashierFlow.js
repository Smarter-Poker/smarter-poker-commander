/**
 * Cashier flow routing (pure: no React, no DOM).
 *
 * The Cashier page opens one of a fixed set of flows and, while a flow is
 * open, may send the cashier off to look a player up and bring them back.
 * Both owner-reported defects of 2026-12-17 came from those rules being
 * open-coded across a 2,400 line page: a "return to this flow" target that
 * was written in several places and cleared in one, and a scan default that
 * was applied without asking whether a flow was already waiting.
 *
 * This module is the single source for:
 *   (a) the set of flows and which of them need club features,
 *   (b) the pending-lookup state machine (start, settle, target always cleared
 *       when the lookup ends),
 *   (c) where a card read that nobody asked for goes,
 *   (d) the `?action=&member_id=` deep link, parsed into one intent.
 *
 * The page keeps the React state; it asks this module what to do with it.
 */

export const CASHIER_FLOWS = Object.freeze([
  'buyin',
  'cash_out',
  'chip_fill',
  'table_credit',
  'addtime',
  'membership',
  'register_tournament',
  'seat_cash',
]);

/** Flows that exist only at a venue running club features (time and memberships). */
export const CLUB_FEATURE_FLOWS = Object.freeze(['addtime', 'membership']);

const FLOW_SET = new Set(CASHIER_FLOWS);
const CLUB_FLOW_SET = new Set(CLUB_FEATURE_FLOWS);

export function isCashierFlow(flow) {
  return typeof flow === 'string' && FLOW_SET.has(flow);
}

export function flowNeedsClubFeatures(flow) {
  return CLUB_FLOW_SET.has(flow);
}

/** A flow can open when it is a known flow and the venue offers what it needs. */
export function canOpenFlow(flow, { showClubFeatures = false } = {}) {
  if (!isCashierFlow(flow)) return false;
  return !flowNeedsClubFeatures(flow) || Boolean(showClubFeatures);
}

/**
 * Which piece of page state a flow lives in. The page maps `surface` to its
 * setter; `value` is what that setter receives.
 */
export function flowSurface(flow) {
  if (!isCashierFlow(flow)) return null;
  if (flow === 'buyin') return { surface: 'buyin', value: true };
  if (flow === 'cash_out' || flow === 'chip_fill' || flow === 'table_credit') return { surface: 'cage_op', value: flow };
  if (flow === 'addtime') return { surface: 'addtime', value: true };
  if (flow === 'membership') return { surface: 'membership', value: true };
  return { surface: 'seat_or_tournament', value: flow };
}

/* ------------------------------------------------------------------ */
/* (b) Pending lookup                                                  */
/* ------------------------------------------------------------------ */

/** No lookup is waiting to return anywhere. */
export const IDLE_LOOKUP = Object.freeze({ returnTo: null });

/**
 * How a lookup can end.
 *  - selected:        a player was chosen (search result or a card that resolved)
 *  - cancelled:       the search was closed, Escape, Stop Scanning, an empty read
 *  - failed:          the card was refused or could not be verified
 *  - voucher:         the read was a satellite voucher, which is a tournament entry
 *  - card_not_found:  NOT an end. The search stays open so staff can pick by hand,
 *                     and the flow keeps waiting.
 */
export const LOOKUP_OUTCOMES = Object.freeze(['selected', 'cancelled', 'failed', 'voucher', 'card_not_found']);

/** Begin a lookup. An unknown or missing flow means "return nowhere". */
export function startLookup(returnTo = null) {
  return isCashierFlow(returnTo) ? Object.freeze({ returnTo }) : IDLE_LOOKUP;
}

/**
 * Settle a lookup. Returns the next state and the flow to reopen (or null).
 * Invariant: every outcome except `card_not_found` returns IDLE_LOOKUP, so a
 * finished or abandoned lookup can never leave a target behind for a later,
 * unrelated selection to pick up.
 */
export function settleLookup(state, outcome, { showClubFeatures = false } = {}) {
  const current = state && isCashierFlow(state.returnTo) ? state : IDLE_LOOKUP;
  if (outcome === 'card_not_found') return { state: current, resume: null };
  if (outcome === 'voucher') return { state: IDLE_LOOKUP, resume: 'register_tournament' };
  const resume = canOpenFlow(current.returnTo, { showClubFeatures }) ? current.returnTo : null;
  return { state: IDLE_LOOKUP, resume };
}

/** Club features were switched off: a lookup waiting to return to one of them returns nowhere. */
export function withoutClubOnlyTarget(state) {
  return state && flowNeedsClubFeatures(state.returnTo) ? IDLE_LOOKUP : (state || IDLE_LOOKUP);
}

/* ------------------------------------------------------------------ */
/* (c) Unprompted card read                                            */
/* ------------------------------------------------------------------ */

export const DEFAULT_SCAN_MODE = 'register_tournament';
export const SCAN_MODES = Object.freeze(['register_tournament', 'seat_cash', 'buy_in', 'cash_out', 'profile_only']);
const SCAN_MODE_FLOW = Object.freeze({
  register_tournament: 'register_tournament',
  seat_cash: 'seat_cash',
  buy_in: 'buyin',
  cash_out: 'cash_out',
  profile_only: null,
});

/** The saved per-station preference, or the default when it is missing or unknown. */
export function normalizeScanMode(saved) {
  return SCAN_MODES.includes(saved) ? saved : DEFAULT_SCAN_MODE;
}

/**
 * Where a card read goes once the player is selected.
 * The station default applies only to a read nobody asked for: it came from a
 * scanner (not a search result), no lookup resumed a flow, and nothing is open.
 * Returns the flow to open, or null to leave the player on the cage strip.
 */
export function unpromptedScanFlow({ fromQrScan = false, resumed = false, anyFlowOpen = false, defaultScanMode } = {}) {
  if (!fromQrScan || resumed || anyFlowOpen) return null;
  return SCAN_MODE_FLOW[normalizeScanMode(defaultScanMode)];
}

/* ------------------------------------------------------------------ */
/* (d) Deep link                                                       */
/* ------------------------------------------------------------------ */

const DEEP_LINK_ACTION_FLOW = Object.freeze({
  addtime: 'addtime',
  buy_time: 'addtime',
  membership: 'membership',
  cashout: 'cash_out',
  register_tournament: 'register_tournament',
});

const first = (value) => (Array.isArray(value) ? value[0] : value);

/**
 * `?action=<addtime|buy_time|membership|cashout|register_tournament>&member_id=<id>`
 * into one intent. The member id is the only identity a link carries; a link
 * never carries a name. A link that names only the member selects that player
 * and opens nothing. No member id means there is nothing to do (null).
 */
export function parseCashierDeepLink(query) {
  const source = query && typeof query === 'object' ? query : {};
  const rawId = first(source.member_id) || first(source.memberId);
  const memberId = typeof rawId === 'string' ? rawId.trim() : '';
  if (!memberId || memberId.length > 128) return null;
  const rawAction = first(source.action);
  const action = typeof rawAction === 'string' ? rawAction.trim() : '';
  const flow = Object.prototype.hasOwnProperty.call(DEEP_LINK_ACTION_FLOW, action) ? DEEP_LINK_ACTION_FLOW[action] : null;
  return Object.freeze({
    memberId,
    action: action || null,
    flow,
    needsClubFeatures: flowNeedsClubFeatures(flow),
  });
}

/* ------------------------------------------------------------------ */
/* (e) Cashier messages                                                */
/* ------------------------------------------------------------------ */

/** How long a success message stays before it clears itself. */
export const SUCCESS_MESSAGE_MS = 5000;
/** The most messages shown at once. */
export const MESSAGE_STACK_CAP = 3;

/** An error or a warning stays until the cashier dismisses it. */
export function isStickyMessage(message) {
  return Boolean(message) && message.type !== 'success';
}

/**
 * Add a message to the stack, newest first.
 *  - An error or warning has no expiry: it stays until dismissed, and a later
 *    success never removes it.
 *  - A success replaces the previous success and expires on its own.
 *  - The same error raised again moves to the top instead of repeating.
 *  - Over the cap, the oldest success goes first; only when every message is
 *    an error or warning does the oldest of those go.
 */
export function pushCashierMessage(stack, message, { id, now = Date.now() } = {}) {
  const current = Array.isArray(stack) ? stack : [];
  if (!message || typeof message !== 'object') return current;
  const type = message.type === 'success' || message.type === 'warning' ? message.type : 'error';
  const text = typeof message.text === 'string' && message.text.trim() ? message.text : 'An Error Occurred';
  const entry = Object.freeze({
    id: id ?? `${now}-${current.length}`,
    type,
    text,
    expiresAt: type === 'success' ? now + SUCCESS_MESSAGE_MS : null,
  });
  const kept = current.filter((item) => (type === 'success' ? item.type !== 'success' : !(item.type === type && item.text === text)));
  const next = [entry, ...kept];
  while (next.length > MESSAGE_STACK_CAP) {
    let drop = -1;
    for (let i = next.length - 1; i > 0; i -= 1) {
      if (!isStickyMessage(next[i])) { drop = i; break; }
    }
    next.splice(drop === -1 ? next.length - 1 : drop, 1);
  }
  return next;
}

export function dismissCashierMessage(stack, id) {
  return (Array.isArray(stack) ? stack : []).filter((item) => item.id !== id);
}

/** Drop the successes whose time is up. Errors and warnings are never expired. */
export function expireCashierMessages(stack, now = Date.now()) {
  const current = Array.isArray(stack) ? stack : [];
  const next = current.filter((item) => item.expiresAt == null || item.expiresAt > now);
  return next.length === current.length ? current : next;
}

/** When the next success clears, or null when nothing is waiting to clear. */
export function nextCashierMessageExpiry(stack) {
  let soonest = null;
  for (const item of Array.isArray(stack) ? stack : []) {
    if (item.expiresAt != null && (soonest === null || item.expiresAt < soonest)) soonest = item.expiresAt;
  }
  return soonest;
}

// ── Identity and server contracts (2026-12-17) ───────────────────────────
// A name is not an identity. Everything below lets the page and its dialogs
// ask the server about ONE member by id, and keeps anything that only shares
// a name apart and labelled.

const MEMBER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The member card id of the selected player, or '' when the player is not a
 * member record (a walk-up, or a waitlist-only `wl-` search result). Only this
 * value may be sent as `member_id` to the cashier, Title 31 and pre-order routes.
 */
export function realMemberId(player) {
  if (!player || typeof player !== 'object') return '';
  for (const candidate of [player.member_id, player.id]) {
    const text = typeof candidate === 'string' ? candidate.trim() : '';
    if (text && MEMBER_UUID_RE.test(text)) return text;
  }
  return '';
}

const sameName = (a, b) => {
  const left = String(a || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return Boolean(left) && left === String(b || '').trim().replace(/\s+/g, ' ').toLowerCase();
};

const PICKUP_STAGES = new Set(['requested', 'racked']);
const awaitingPickup = (order) => Boolean(order) && PICKUP_STAGES.has(String(order.stage || '').toLowerCase());

/**
 * The chip pre-order waiting for the selected player.
 * `memberOrders` is the answer to `?member_id=` (the server already filtered
 * by id; the id is checked again here). `nameMatchedOrders` are the orders
 * that answer marked `matched_by: 'name'`. `venueOrders` is the room's queue
 * (used for a player with no member record) and
 * is used ONLY for orders recorded with no member at all whose name is the
 * same: those are returned with `confirmed: false` and may never be dispensed
 * without the cashier confirming who is at the window. An order recorded for
 * a different member is never returned.
 */
export function matchChipPreorder({ memberId = '', playerName = '', memberOrders = [], nameMatchedOrders = [], venueOrders = [] } = {}) {
  const wanted = String(memberId || '').toLowerCase();
  if (wanted) {
    const own = (memberOrders || []).find((order) => awaitingPickup(order)
      && String(order.member_id || '').toLowerCase() === wanted);
    if (own) return { order: own, confirmed: true };
    // Orders the SERVER matched to the member record's own name
    // (include_name_matches=1). Still only a name: never confirmed, and an
    // order that carries any member id is not one of these.
    const named = (nameMatchedOrders || []).find((order) => awaitingPickup(order) && !order.member_id);
    if (named) return { order: named, confirmed: false };
  }
  const byName = (venueOrders || []).find((order) => awaitingPickup(order)
    && !order.member_id && sameName(order.player_name, playerName));
  return byName ? { order: byName, confirmed: false } : null;
}

/**
 * Merge ledger pages: one row per id (the newer read wins), newest first.
 * Used by Load More and by a refresh after older pages were loaded, so a new
 * row at the top never opens a gap or shows a row twice.
 */
export function mergeLedgerPages(existing, incoming) {
  const byId = new Map();
  for (const row of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    if (row && row.id !== undefined && row.id !== null) byId.set(String(row.id), row);
  }
  return [...byId.values()].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || String(a.id).localeCompare(String(b.id)));
}
