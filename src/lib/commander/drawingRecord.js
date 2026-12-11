/**
 * Drawing dispute record (2026-12-11, lane 3).
 *
 * When a drawing is drawn, the draw row in commander_promotions
 * .settings.drawing.draws[] keeps `record`: the entrants that could win, in
 * the order their tickets were laid out, each with its ticket count and
 * ticket range, the method, the seed, and a receipt (SHA-256 of the
 * entrants, seed and total). The award row's metadata keeps the method and
 * the receipt too. Anyone can re-derive the winner from the record
 * (verifyDrawingRecord), and a changed entrant list no longer matches the
 * receipt. Draws made before this have no record; the page says so.
 *
 * Pure apart from the hash.
 */
import crypto from 'crypto';
import { ticketsOf } from './drawing';

export const DRAWING_METHOD = 'Seed Mod Total Tickets: A 32-Byte Seed From The Server\'s Cryptographic Random Generator, Read As An Unsigned Integer, Modulo The Total Ticket Count, Gives The Winning Ticket. Tickets Are Laid Out By Entry Key In Order.';

/** Entries this many draws back keep their receipt but not the entrant list (settings size). */
export const FULL_RECORD_DRAWS = 50;

function canonical(entrants, seed, total) {
  return JSON.stringify({
    seed,
    total,
    entrants: entrants.map((e) => [e.key, e.tickets]),
  });
}

export function receiptFor(entrants, seed, total) {
  return crypto.createHash('sha256').update(canonical(entrants, seed, total)).digest('hex');
}

/** The record for one draw. `pool` is the ordered eligible entries. */
export function drawingRecordFor(pool, seed, pick, extra = {}) {
  let cursor = 0;
  const entrants = (pool || []).map((e) => {
    const tickets = ticketsOf(e);
    const row = {
      key: e.key,
      member_id: e.member_id || null,
      player_name: e.player_name || '',
      tickets,
      manual_tickets: Math.max(0, Math.floor(Number(e.manual_tickets) || 0)),
      qualifying_tickets: Math.max(0, Math.floor(Number(e.qualifying_tickets) || 0)),
      first_ticket: cursor,
      last_ticket: cursor + tickets - 1,
    };
    cursor += tickets;
    return row;
  });
  const total = pick?.total ?? cursor;
  return {
    version: 1,
    method: DRAWING_METHOD,
    seed,
    total_tickets: total,
    winning_ticket: pick?.index ?? null,
    entrants,
    receipt: receiptFor(entrants, seed, total),
    ...extra,
  };
}

/** Re-derives the winner and checks the receipt. { ok, winnerKey, receiptOk } */
export function verifyDrawingRecord(record) {
  if (!record || !Array.isArray(record.entrants) || !record.seed) return { ok: false, winnerKey: null, receiptOk: false };
  const total = record.entrants.reduce((s, e) => s + (Number(e.tickets) || 0), 0);
  if (total <= 0) return { ok: false, winnerKey: null, receiptOk: false };
  const index = Number(BigInt(`0x${record.seed}`) % BigInt(total));
  let cursor = 0;
  let winnerKey = null;
  for (const e of record.entrants) {
    cursor += Number(e.tickets) || 0;
    if (index < cursor) { winnerKey = e.key; break; }
  }
  const receiptOk = receiptFor(record.entrants, record.seed, total) === record.receipt;
  return { ok: index === record.winning_ticket && receiptOk, winnerKey, receiptOk, index };
}

/** Keeps the full entrant list on the newest draws only. */
export function trimDrawRecords(draws) {
  return (draws || []).map((d, i) => {
    if (i < FULL_RECORD_DRAWS || !d?.record?.entrants) return d;
    const { entrants: _dropped, ...rest } = d.record;
    return { ...d, record: { ...rest, entrants_trimmed: true } };
  });
}
