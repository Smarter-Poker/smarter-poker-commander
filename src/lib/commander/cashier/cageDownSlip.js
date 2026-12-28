// @ts-check
/**
 * CAGE DOWN SLIPS (2026-12-22)
 *
 * When the room's internet drops, the cashier cannot scan, register or take
 * buy-ins through Commander. Cashiers write each transaction on a printed
 * "Cage Down" slip (pages/commander/cashier/cage-down-slip.js), and a manager
 * enters the slips afterwards (pages/commander/cashier/cage-down.js).
 *
 * Each entered row is written by the cashier POST itself (pages/api/cashier.js
 * handlePost with operation 'cage_down', reached through
 * pages/api/cashier/cage-down.js). There is no second ledger writer.
 *
 * This module is the one definition of:
 *  - the slip serial and row number a paper slip carries;
 *  - the ledger note marker "[CAGE DOWN <serial>#<row>]" that says the row was
 *    recorded after the fact from that slip row (machine readable, parsed by
 *    parseCageDownMarker);
 *  - the idempotency key derived from serial and row, so the same slip row can
 *    never post twice (the cashier POST scopes it to the venue);
 *  - which transaction types and tenders a slip row may carry;
 *  - the per-slip summary the entry screen reconciles against the paper.
 *
 * Dependency-free: imported by the API route, the cashier POST and the pages.
 */
import { BUY_IN_PAYMENT_METHODS, BUY_IN_PAYMENT_TEXT, CASH_TX_PAYMENT_METHODS } from '../paymentMethods';

/** Rows printed on one slip. Entry accepts row numbers 1..CAGE_DOWN_MAX_ROW. */
export const CAGE_DOWN_ROWS_PER_SLIP = 15;
export const CAGE_DOWN_MAX_ROW = 50;

/** How far back a slip row may be dated (the outage is recent by nature). */
export const CAGE_DOWN_MAX_AGE_DAYS = 7;
/** Clock drift allowed between the entry device and the server. */
export const CAGE_DOWN_FUTURE_SKEW_MS = 5 * 60 * 1000;

export const CAGE_DOWN_NOTE_MAX = 300;
export const CAGE_DOWN_INITIALS_MAX = 6;

/**
 * The cash types the cashier offers for a player at the window. Chip fills,
 * table credits, memberships, prepaid card time and voids each have their own
 * settlement path and are not taken on paper.
 */
export const CAGE_DOWN_TYPES = Object.freeze(['buy_in', 'add_on', 'cash_out', 'time_purchase']);
export const CAGE_DOWN_TYPE_LABELS = Object.freeze({
  buy_in: 'Buy-In',
  add_on: 'Add-On',
  cash_out: 'Cash Out',
  time_purchase: 'Time Purchase',
});

/**
 * Tenders a slip row may carry. Comp is refused: redeeming comps deducts a
 * member balance that could not be checked while the cage was down.
 */
// The cashier's vocabulary minus what a paper row cannot carry: comp (above),
// and credit and marker, which draw on a balance that could not be checked.
const onASlip = (m) => m !== 'comp' && m !== 'credit' && m !== 'marker';
export const CAGE_DOWN_METHODS = Object.freeze(CASH_TX_PAYMENT_METHODS.filter(onASlip));
/** What one row type may be paid with: a buy-in or add-on is cash or chips, never a card. */
export const cageDownMethodsFor = (type) => (type === 'buy_in' || type === 'add_on' ? BUY_IN_PAYMENT_METHODS : CAGE_DOWN_METHODS);

/** Serial: letters, digits and dashes, 4 to 32 characters, stored upper case. */
const SERIAL_RE = /^[A-Z0-9][A-Z0-9-]{3,31}$/;
const MARKER_RE = /\[CAGE DOWN ([A-Z0-9][A-Z0-9-]{3,31})#([0-9]{1,2})\]/;
const ANY_MARKER_RE = /\s*\[CAGE DOWN[^\]]*\]/gi;

export function normalizeCageDownSerial(value) {
  if (typeof value !== 'string') return null;
  const serial = value.trim().toUpperCase();
  return SERIAL_RE.test(serial) ? serial : null;
}

export function normalizeCageDownRow(value) {
  const n = typeof value === 'number' ? value : (typeof value === 'string' && /^[0-9]{1,2}$/.test(value.trim()) ? Number(value.trim()) : NaN);
  return Number.isInteger(n) && n >= 1 && n <= CAGE_DOWN_MAX_ROW ? n : null;
}

/** The ledger marker for one slip row. */
export function cageDownMarker(serial, row) {
  const s = normalizeCageDownSerial(serial);
  const r = normalizeCageDownRow(row);
  if (!s || !r) throw new TypeError('cageDownMarker needs a slip serial and row number');
  return `[CAGE DOWN ${s}#${r}]`;
}

/** { serial, row } from a ledger note, or null when the row did not come from a slip. */
export function parseCageDownMarker(notes) {
  const match = String(notes || '').match(MARKER_RE);
  if (!match) return null;
  const row = normalizeCageDownRow(match[2]);
  return row ? { serial: match[1], row } : null;
}

/** The note with every [CAGE DOWN ...] text removed: only the slip path may write one. */
export function stripCageDownMarkers(notes) {
  if (typeof notes !== 'string') return notes ?? null;
  const cleaned = notes.replace(ANY_MARKER_RE, '').replace(/\s{2,}/g, ' ').trim();
  return cleaned || null;
}

/**
 * The client idempotency key for a slip row. The cashier POST stores it as
 * cashier:<venue>:cage-down:<serial>:<row>, so venue + serial + row is one
 * ledger row for ever.
 */
export function cageDownClientKey(serial, row) {
  const s = normalizeCageDownSerial(serial);
  const r = normalizeCageDownRow(row);
  if (!s || !r) throw new TypeError('cageDownClientKey needs a slip serial and row number');
  return `cage-down:${s}:${r}`;
}

/** The stored-key prefix of every row of one slip (for the per-slip summary read). */
export function cageDownStoredKeyPrefix(venueId, serial) {
  const s = normalizeCageDownSerial(serial);
  if (!s) throw new TypeError('cageDownStoredKeyPrefix needs a slip serial');
  return `cashier:${venueId}:cage-down:${s}:`;
}

function refusal(code, error) {
  return { ok: false, code, error };
}

/**
 * Validates the slip part of a cage-down entry (the cashier POST body).
 * Returns { ok: true, serial, row, occurredAt, initials, clientKey, marker }
 * or { ok: false, code, error }.
 *
 * Body fields: cage_down: { serial, row, occurred_at, initials }, plus the
 * cashier POST's own type and payment_method. A slip row never carries a
 * session, a split tender, a prepaid card or a membership.
 */
export function readCageDownEntry(body, { nowMs = Date.now() } = {}) {
  const slip = body?.cage_down;
  if (!slip || typeof slip !== 'object' || Array.isArray(slip)) {
    return refusal('CAGE_DOWN_SLIP_REQUIRED', 'Slip Serial, Row And Time Are Required');
  }
  const serial = normalizeCageDownSerial(slip.serial);
  if (!serial) return refusal('CAGE_DOWN_BAD_SERIAL', 'Enter The Slip Serial Exactly As Printed');
  const row = normalizeCageDownRow(slip.row);
  if (!row) return refusal('CAGE_DOWN_BAD_ROW', `Row Number Must Be 1 To ${CAGE_DOWN_MAX_ROW}`);
  const occurredMs = typeof slip.occurred_at === 'string' ? Date.parse(slip.occurred_at) : NaN;
  if (!Number.isFinite(occurredMs)) return refusal('CAGE_DOWN_BAD_TIME', 'Enter The Time The Transaction Happened');
  if (occurredMs > nowMs + CAGE_DOWN_FUTURE_SKEW_MS) {
    return refusal('CAGE_DOWN_FUTURE_TIME', 'The Time On The Slip Cannot Be In The Future');
  }
  if (occurredMs < nowMs - CAGE_DOWN_MAX_AGE_DAYS * 86400000) {
    return refusal('CAGE_DOWN_TOO_OLD', `Slips Older Than ${CAGE_DOWN_MAX_AGE_DAYS} Days Cannot Be Entered`);
  }
  const rawInitials = slip.initials;
  if (rawInitials !== undefined && rawInitials !== null && typeof rawInitials !== 'string') {
    return refusal('CAGE_DOWN_BAD_INITIALS', 'Cashier Initials Must Be Letters');
  }
  const initials = typeof rawInitials === 'string' ? rawInitials.trim().toUpperCase() : '';
  if (initials && !/^[A-Z.]{1,6}$/.test(initials)) {
    return refusal('CAGE_DOWN_BAD_INITIALS', `Cashier Initials Must Be Up To ${CAGE_DOWN_INITIALS_MAX} Letters`);
  }
  if (!CAGE_DOWN_TYPES.includes(body?.type)) {
    return refusal('CAGE_DOWN_BAD_TYPE', 'A Slip Row Must Be A Buy-In, Add-On, Cash Out Or Time Purchase');
  }
  const method = body?.payment_method === undefined || body?.payment_method === null || body?.payment_method === ''
    ? 'cash' : body.payment_method;
  if (!CAGE_DOWN_METHODS.includes(method)) {
    return refusal('CAGE_DOWN_BAD_METHOD', 'A Slip Row Must Be Paid In Cash, Card, Chips, Transfer Or Other');
  }
  if (!cageDownMethodsFor(body.type).includes(method)) return refusal('CAGE_DOWN_BAD_METHOD', BUY_IN_PAYMENT_TEXT);
  if ((body?.session_id !== undefined && body?.session_id !== null && body?.session_id !== '')
    || (body?.split_tender !== undefined && body?.split_tender !== null)
    || body?.prepaid_card) {
    return refusal('CAGE_DOWN_UNSUPPORTED', 'A Slip Row Cannot Carry A Session, Split Tender Or Prepaid Card');
  }
  if (typeof body?.notes === 'string' && body.notes.trim().length > CAGE_DOWN_NOTE_MAX) {
    return refusal('CAGE_DOWN_NOTE_TOO_LONG', `Slip Notes Must Be ${CAGE_DOWN_NOTE_MAX} Characters Or Fewer`);
  }
  return {
    ok: true,
    serial,
    row,
    occurredAt: new Date(occurredMs).toISOString(),
    initials,
    clientKey: cageDownClientKey(serial, row),
    marker: cageDownMarker(serial, row),
  };
}

/**
 * The ledger note for a slip row: the marker first (cashMemberTag then puts
 * the member tag in front of it), who wrote the paper row, when it was entered
 * and the slip's own note. A marker typed into the note is removed first.
 */
export function cageDownNote(entry, notes, { enteredAtIso = new Date().toISOString() } = {}) {
  const text = stripCageDownMarkers(typeof notes === 'string' ? notes : null);
  const parts = [entry.marker];
  if (entry.initials) parts.push(`Slip Initials ${entry.initials}.`);
  parts.push(`Entered ${String(enteredAtIso).slice(0, 16).replace('T', ' ')} UTC.`);
  if (text) parts.push(text);
  return parts.join(' ');
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * The per-slip summary from ledger rows: each row with its slip row number,
 * live totals by type and by tender, and the row numbers entered. Voided rows
 * are listed and left out of the totals.
 */
export function summarizeCageDownSlip(rows) {
  const entries = [];
  const byType = {};
  const byMethod = {};
  let total = 0;
  for (const tx of rows || []) {
    const marker = parseCageDownMarker(tx?.notes);
    if (!marker) continue;
    const voided = Boolean(tx.voided_at) || tx.type === 'void';
    entries.push({
      id: tx.id, row: marker.row, serial: marker.serial, type: tx.type, amount: money(tx.amount),
      payment_method: tx.payment_method || 'cash', player_name: tx.player_name || '',
      occurred_at: tx.created_at || null, voided,
    });
    if (voided) continue;
    const amount = money(tx.amount);
    byType[tx.type] = money((byType[tx.type] || 0) + amount);
    const method = tx.payment_method || 'cash';
    byMethod[method] = money((byMethod[method] || 0) + amount);
    const signed = tx.type === 'cash_out' ? -amount : amount;
    total = money(total + signed);
  }
  entries.sort((a, b) => a.row - b.row);
  return {
    rows: entries,
    row_count: entries.length,
    live_count: entries.filter((e) => !e.voided).length,
    by_type: byType,
    by_method: byMethod,
    net_in: total,
  };
}

const RECENT_AUTO_SERIALS_MAX = 256;
const _recentAutoSerials = new Set();

/** A fresh slip serial: CD-YYMMDD-XXXX, four random characters so two print runs never share one. */
export function newCageDownSerial(date = new Date(), randomValues = null) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${pad(date.getFullYear() % 100)}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;

  if (randomValues) {
    const tail = Array.from(randomValues).slice(0, 4).map((b) => alphabet[b % alphabet.length]).join('');
    return `CD-${stamp}-${tail}`;
  }

  for (let attempt = 0; attempt < 16; attempt += 1) {
    const out = new Uint8Array(4);
    globalThis.crypto.getRandomValues(out);
    const tail = Array.from(out).map((b) => alphabet[b % alphabet.length]).join('');
    const candidate = `CD-${stamp}-${tail}`;
    if (!_recentAutoSerials.has(candidate)) {
      if (_recentAutoSerials.size >= RECENT_AUTO_SERIALS_MAX) {
        const oldest = _recentAutoSerials.values().next().value;
        _recentAutoSerials.delete(oldest);
      }
      _recentAutoSerials.add(candidate);
      return candidate;
    }
  }

  const fallback = new Uint8Array(4);
  globalThis.crypto.getRandomValues(fallback);
  const tail = Array.from(fallback).map((b) => alphabet[b % alphabet.length]).join('');
  return `CD-${stamp}-${tail}`;
}
