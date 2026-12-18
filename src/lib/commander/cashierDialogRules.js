/**
 * Rules used only inside the cashier's lazily loaded dialogs (Tournament
 * Registration, Player History). They live apart from cashierFlow.js so the
 * Cashier page's first load carries only the routing it needs at first paint.
 * Pure: no React, no DOM.
 */
/**
 * Player History rows split by how the server tied them to the player. Rows
 * marked `matched_by: 'name'` only share a name; they are listed apart and are
 * never part of the member's totals.
 */
export function splitHistoryByMatch(rows) {
  const confirmed = [];
  const unconfirmed = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    (row.matched_by === 'name' ? unconfirmed : confirmed).push(row);
  }
  return { confirmed, unconfirmed };
}

const TITLE31_TIER_RANK = { standard: 0, watch: 1, mtl: 2, ctr: 3 };

/**
 * What the dialog shows from GET /cashier/title31?member_id=&include_name_matches=1.
 *
 * Title 31 must never UNDER-count (2026-12-17). A ledger row is tied to a
 * member only when it was written with the member selected; older rows, and
 * rows written by paths that record a name only, carry no link. A total of
 * linked rows alone can therefore be lower than the member's real cash, and
 * for a cash-reporting alert that is the dangerous direction.
 *
 * So the alert tier is decided by `combined`: the member's linked rows PLUS
 * same-name rows linked to NO member. The server never puts a row that is
 * linked to a different member in `name_match` or `combined`, so a namesake's
 * own card activity never counts. When unlinked rows are part of the figures
 * the alert says so (`includesUnlinked`, `unlinkedTotal`), because they may be
 * this member's walk-up cash or another person's: the cashier verifies ID.
 *
 * `alert` is the row whose tier and totals the alert shows. `combined` absent
 * (an answer without the opt-in) falls back to `member`, and then a
 * `name_match` is returned as `unconfirmed` and shown apart, not counted.
 */
export function title31ForMember(data) {
  const row = (value) => (value && typeof value === 'object' ? value : null);
  const money = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
  };
  const member = row(data?.member);
  const nameMatch = row(data?.name_match);
  const combined = row(data?.combined);
  const rank = (r) => TITLE31_TIER_RANK[String(r?.tier || 'standard')] ?? 0;
  const counted = Boolean(combined);
  const alert = combined || member;
  const includesUnlinked = Boolean(counted && nameMatch);
  const raisedByUnlinked = includesUnlinked
    && (rank(combined) > rank(member) || (Boolean(combined.structuring_review) && !member?.structuring_review));
  return {
    alert,
    member,
    includesUnlinked,
    raisedByUnlinked,
    unlinkedTotal: includesUnlinked ? money(money(nameMatch.cash_in) + money(nameMatch.cash_out)) : 0,
    unconfirmed: counted ? null : nameMatch,
  };
}

/** Whether a Title 31 row is at a level the cashier must see. */
export function title31NeedsAlert(row) {
  return Boolean(row && (row.tier === 'ctr' || row.tier === 'mtl' || row.tier === 'watch' || row.structuring_review));
}

/** The most tournaments one player-entries request carries, and the most the dialog checks. */
export const PLAYER_ENTRY_IDS_PER_REQUEST = 100;
export const PLAYER_ENTRY_LOOKUP_MAX = 500;

/**
 * The open tournaments' ids as request batches. 500 ids in one request
 * address is about 19 KB, more than a hosting edge is sure to accept, so the
 * dialog asks in batches of 100 and merges the answers.
 */
export function playerEntryIdBatches(tournaments, { perRequest = PLAYER_ENTRY_IDS_PER_REQUEST, max = PLAYER_ENTRY_LOOKUP_MAX } = {}) {
  const seen = new Set();
  const ids = [];
  for (const t of Array.isArray(tournaments) ? tournaments : []) {
    const id = t && t.id !== undefined && t.id !== null ? String(t.id) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= max) break;
  }
  const batches = [];
  for (let start = 0; start < ids.length; start += perRequest) batches.push(ids.slice(start, start + perRequest));
  return batches;
}

/**
 * Tournament list rows split by `is_stale_schedule` (the list marks a row left
 * in scheduled or registration more than a day after its start). Stale rows
 * are never the 1-tap target and do not count as an open tournament.
 */
export function splitTournamentsByStaleness(list) {
  const open = [];
  const stale = [];
  for (const row of Array.isArray(list) ? list : []) {
    if (!row) continue;
    (row.is_stale_schedule === true ? stale : open).push(row);
  }
  return { open, stale };
}

/**
 * How the dialog answers a refused tournament registration
 * (POST /tournaments/[id]/register). `resetKey` says whether the retry key is
 * finished: a key the server will never accept again must be dropped, while a
 * refusal that leaves the outcome open keeps it so a repeat cannot make a
 * second entry. `refreshEntries` re-reads the player's entries.
 */
export function registrationRefusal(payload, fallback = 'Tournament Registration Failed') {
  const err = payload && typeof payload === 'object' ? payload.error : null;
  const code = err && typeof err === 'object' && typeof err.code === 'string' ? err.code : '';
  const serverMessage = typeof err === 'string' ? err.trim()
    : (err && typeof err.message === 'string' ? err.message.trim() : '');
  if (code === 'ALREADY_REGISTERED') {
    return {
      code,
      message: 'Already Registered In This Tournament. No Second Entry Or Buy-In Was Recorded.',
      resetKey: false,
      refreshEntries: true,
    };
  }
  if (code === 'IDEMPOTENCY_KEY_REUSED') {
    return {
      code,
      message: 'This Registration Was Already Submitted For A Different Player. Nothing New Was Recorded. Check The Player, Then Press Register Again.',
      resetKey: true,
      refreshEntries: true,
    };
  }
  if (code === 'REGISTRATION_CANCELLED') {
    return {
      code,
      message: 'This Registration Was Cancelled After It Was Submitted. Press Register Again To Make A New Entry.',
      resetKey: true,
      refreshEntries: true,
    };
  }
  if (code === 'INVALID_IDEMPOTENCY_KEY') {
    return {
      code,
      message: 'This Registration Could Not Be Sent. Nothing Was Recorded. Press Register Again.',
      resetKey: true,
      refreshEntries: false,
    };
  }
  return { code, message: serverMessage || fallback, resetKey: false, refreshEntries: false };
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
