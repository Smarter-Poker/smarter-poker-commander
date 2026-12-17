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
