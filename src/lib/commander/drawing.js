/**
 * Virtual Drawings (Table Captain parity, QA 2026-12-07 O-11).
 *
 * A drawing is a commander_promotions row with promotion_type 'drawing'. Its
 * entries and its draw history live in settings.drawing:
 *   entries: [{ key, member_id, player_name, manual_tickets, qualifying_tickets,
 *               added_by, added_at }]
 *   draws:   [{ id, drawn_at, drawn_by_id, drawn_by_name, seed, total_tickets,
 *               ticket_index, winner: { key, member_id, player_name },
 *               prize_value, award_id }]
 *   hours_per_ticket, exclude_previous_winners
 * A winner becomes a commander_promotion_awards row (approved, not paid) and
 * is paid through the same award Pay path as every other promotion prize,
 * which records the cage payout.
 *
 * The pick is fair and reproducible: a 32-byte seed from the operating
 * system's cryptographic generator, read as an unsigned integer, modulo the
 * total ticket count, against the ticket line ordered by entry key. The seed,
 * the ticket count and the index are stored, so anyone can re-derive the
 * winner from the record.
 */
import crypto from 'crypto';

export function emptyDrawing(settings) {
  const d = settings && typeof settings.drawing === 'object' && settings.drawing ? settings.drawing : {};
  return {
    entries: Array.isArray(d.entries) ? d.entries : [],
    draws: Array.isArray(d.draws) ? d.draws : [],
    hours_per_ticket: Number(d.hours_per_ticket) > 0 ? Number(d.hours_per_ticket) : 1,
    exclude_previous_winners: d.exclude_previous_winners !== false,
  };
}

export function entryKey({ member_id, player_name }) {
  if (member_id) return `m:${member_id}`;
  return `n:${String(player_name || '').trim().toLowerCase()}`;
}

export function ticketsOf(entry) {
  return Math.max(0, Math.floor(Number(entry?.manual_tickets) || 0))
    + Math.max(0, Math.floor(Number(entry?.qualifying_tickets) || 0));
}

/** Entries that can win: tickets > 0, not excluded, not a previous winner when that rule is on. */
export function eligibleEntries(drawing, excludedKeys = new Set()) {
  const won = new Set(drawing.exclude_previous_winners ? drawing.draws.map((d) => d?.winner?.key).filter(Boolean) : []);
  return drawing.entries
    .filter((e) => ticketsOf(e) > 0 && !won.has(e.key) && !excludedKeys.has(e.key))
    .sort((a, b) => String(a.key).localeCompare(String(b.key)));
}

/** Pure, reproducible: which entry holds ticket (seed mod total)? */
export function pickWinner(entries, seedHex) {
  const total = entries.reduce((s, e) => s + ticketsOf(e), 0);
  if (total <= 0) return null;
  const index = Number(BigInt(`0x${seedHex}`) % BigInt(total));
  let cursor = 0;
  for (const e of entries) {
    cursor += ticketsOf(e);
    if (index < cursor) return { entry: e, index, total };
  }
  return null;
}

export function newSeed() {
  return crypto.randomBytes(32).toString('hex');
}

/** Tickets earned from seat time: one ticket per hours_per_ticket hours played. */
export function qualifyingTicketsFromMinutes(minutes, hoursPerTicket) {
  const per = Number(hoursPerTicket) > 0 ? Number(hoursPerTicket) : 1;
  return Math.max(0, Math.floor((Number(minutes) || 0) / 60 / per));
}
