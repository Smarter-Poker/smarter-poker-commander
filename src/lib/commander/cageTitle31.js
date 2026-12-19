/**
 * One player's Title 31 row as the cage shows it. Pure: no I/O.
 * Moved out of pages/api/cashier/title31.js (2026-12-18) so the server and the
 * practice cashier (practice/) obey one copy. The thresholds and the flags
 * themselves stay in complianceGuard.js.
 */
import { roundMoney } from './cageReport';
import { evaluateTitle31DailyCash } from './complianceGuard';

export const TITLE31_WATCH_THRESHOLD = 2000;

/** A ledger name as it is compared: trimmed, single spaced, lower case. */
export function ledgerNameKey(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The names a member's unlinked ledger rows could carry (2026-12-17). The
 * member RECORD is the source: its own first and last name, read by id, so no
 * screen has to put a name in a request address. A `player_name` the caller
 * still sends is accepted as one more name (older clients), never instead of
 * the record's. Returns { names: [text as written], keys: Set(ledgerNameKey) }.
 */
export function memberNamesToMatch(memberRecord, suppliedName = '') {
  const names = [];
  const keys = new Set();
  const own = `${memberRecord?.first_name || ''} ${memberRecord?.last_name || ''}`.trim().replace(/\s+/g, ' ');
  for (const candidate of [own, typeof suppliedName === 'string' ? suppliedName.trim() : '']) {
    const key = ledgerNameKey(candidate);
    if (!key || keys.has(key)) continue;
    keys.add(key);
    names.push(candidate);
  }
  return { names, keys };
}

/**
 * The cage's tier for one player's day: the shared Title 31 flags
 * (complianceGuard.classifyTitle31Flags) plus the cage-only Watch tier.
 */
export function cageTitle31Tier(flags, cashIn, cashOut) {
  if (flags.ctr) return 'ctr';
  if (flags.mtl) return 'mtl';
  if (roundMoney(cashIn) >= TITLE31_WATCH_THRESHOLD || roundMoney(cashOut) >= TITLE31_WATCH_THRESHOLD) return 'watch';
  return 'standard';
}

export function cageRow(p, extra = {}) {
  return {
    player_key: p.player_key,
    player_id: null,
    player_name: p.player_name,
    cash_in: p.cash_in_usd,
    cash_out: p.cash_out_usd,
    total_cash: roundMoney(p.cash_in_usd + p.cash_out_usd),
    transaction_count: p.transaction_count,
    last_transaction_at: p.last_transaction_at,
    structuring_review: p.structuring_review,
    tier: cageTitle31Tier(p, p.cash_in_usd, p.cash_out_usd),
    ...extra,
  };
}

/** One person's Title 31 row from the rows given, or null when none count. */
export function aggregateAsOnePlayer(rows, memberId, playerName, matchedBy) {
  if (!rows.length) return null;
  const day = evaluateTitle31DailyCash(rows.map((row) => ({ ...row, player_id: memberId, player_name: playerName })));
  const p = day.players[0];
  return p ? cageRow(p, { player_id: memberId, matched_by: matchedBy }) : null;
}
