/**
 * FLOOR SANDBOX GUARD (2026-12-11) - may the scheduled floor probe write here?
 *
 * The floor probe (tests/e2e/floor-sandbox.spec.ts, scheduled by
 * .github/workflows/floor-sandbox-probe.yml) opens and closes games, moves
 * dealers and players and files floor calls in PRODUCTION. It may only ever do
 * that inside a dedicated sandbox venue. This pure function is the one place
 * that decides, and it fails closed: anything it cannot prove is a refusal.
 *
 * It requires ALL of:
 *   1. SANDBOX_VENUE_ID (repository variable) is a positive integer, never a
 *      hardcoded id;
 *   2. the signed staff session the probe holds is for that same venue;
 *   3. the audit (GET /api/commander/floor/sandbox-status, which runs
 *      commander_floor_sandbox_audit in the database) is for that venue, the
 *      venue exists, is_sandbox is true and Commander is enabled;
 *   4. the room has at least 2 tables, 2 dealers and 2 member cards, and every
 *      table and dealer is flagged sandbox and every member card is tagged
 *      'floor-sandbox' with no time or comp balance;
 *   5. the room has no money, chip, time, comp, jackpot, billing, tournament or
 *      timed-session activity at all, and no seat with a buy-in.
 * A count the database could not read arrives as null and refuses.
 *
 * The live floor state (open games, occupied seats, open rotations, open floor
 * calls, the waitlist) is NOT a refusal: setup brings it back to the baseline
 * (all zero) before the run, and teardown does again after it.
 */

export const SANDBOX_MEMBER_BATCH = 'floor-sandbox';

export const MINIMUM_ROOM = Object.freeze({ tables_total: 2, dealers_total: 2, members_total: 2 });

export const COMPOSITION_KEYS = Object.freeze([
  'tables_not_sandbox', 'dealers_not_sandbox', 'members_not_sandbox', 'members_with_balance',
]);

export const ACTIVITY_KEYS = Object.freeze([
  'cash_transactions', 'comp_transactions', 'time_purchases', 'card_time_receipts', 'jackpot_ledger',
  'subscriptions', 'tournaments', 'timed_sessions', 'seats_with_buyin',
]);

export const LIVE_KEYS = Object.freeze([
  'open_games', 'tables_not_available', 'open_rotations', 'dealers_not_available',
  'open_floor_calls', 'active_waitlist', 'occupied_table_seats', 'occupied_game_seats',
]);

const LABELS = {
  tables_not_sandbox: 'tables not flagged sandbox',
  dealers_not_sandbox: 'dealers not flagged sandbox',
  members_not_sandbox: "member cards not tagged 'floor-sandbox'",
  members_with_balance: 'member cards holding time or comps',
  cash_transactions: 'cash or chip ledger rows',
  comp_transactions: 'comp ledger rows',
  time_purchases: 'time purchases',
  card_time_receipts: 'card time receipts',
  jackpot_ledger: 'jackpot ledger rows',
  subscriptions: 'billing subscriptions',
  tournaments: 'tournaments',
  timed_sessions: 'timed table sessions',
  seats_with_buyin: 'seats with a buy-in',
};

/** A positive integer venue id from a variable or session value, else null. */
export function parseVenueId(raw) {
  const text = String(raw ?? '').trim();
  if (!/^[1-9][0-9]{0,9}$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) ? id : null;
}

const isCount = (value) => Number.isInteger(value) && value >= 0;

/**
 * @returns {{ ok: boolean, reasons: string[] }} ok only when every rule holds.
 */
export function evaluateFloorSandboxGuard({ configuredVenueId, sessionVenueId, audit } = {}) {
  const reasons = [];
  const venueId = parseVenueId(configuredVenueId);
  if (venueId == null) {
    reasons.push('SANDBOX_VENUE_ID is not set to a venue id');
    return { ok: false, reasons };
  }
  if (parseVenueId(sessionVenueId) !== venueId) {
    reasons.push(`the staff session is for venue ${sessionVenueId ?? 'none'}, not the sandbox venue ${venueId}`);
  }
  if (!audit || typeof audit !== 'object' || Array.isArray(audit)) {
    reasons.push('the sandbox audit could not be read');
    return { ok: false, reasons };
  }
  if (parseVenueId(audit.venue_id) !== venueId) {
    reasons.push(`the audit describes venue ${audit.venue_id ?? 'none'}, not ${venueId}`);
  }
  if (audit.venue_found !== true) reasons.push(`venue ${venueId} does not exist`);
  if (audit.venue_is_sandbox !== true) reasons.push(`venue ${venueId} is not flagged sandbox in the database`);
  if (audit.commander_enabled !== true) reasons.push(`venue ${venueId} does not have Commander enabled`);
  for (const [key, min] of Object.entries(MINIMUM_ROOM)) {
    const value = audit[key];
    if (!isCount(value)) reasons.push(`${key} could not be read`);
    else if (value < min) reasons.push(`${key} is ${value}; the sandbox needs at least ${min}`);
  }
  for (const key of [...COMPOSITION_KEYS, ...ACTIVITY_KEYS]) {
    const value = audit[key];
    if (!isCount(value)) reasons.push(`${LABELS[key]} could not be counted`);
    else if (value !== 0) reasons.push(`${value} ${LABELS[key]}`);
  }
  return { ok: reasons.length === 0, reasons };
}

/** Live-state keys that are not at the baseline (non-zero or unreadable). */
export function baselineDifferences(audit) {
  if (!audit || typeof audit !== 'object') return [...LIVE_KEYS];
  return LIVE_KEYS.filter((key) => audit[key] !== 0);
}

/** Composition or activity that changed between two audits (the run must not add any). */
export function compositionChanges(before, after) {
  const keys = [...Object.keys(MINIMUM_ROOM), ...COMPOSITION_KEYS, ...ACTIVITY_KEYS];
  return keys.filter((key) => !before || !after || before[key] !== after[key]);
}

export class FloorSandboxRefusal extends Error {
  constructor(reasons) {
    super(`Floor sandbox guard refused to run: ${reasons.join('; ')}`);
    this.name = 'FloorSandboxRefusal';
    this.reasons = reasons;
  }
}
