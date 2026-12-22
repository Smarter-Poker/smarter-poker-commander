/**
 * Server-only signed QR for a tournament receipt or seat ticket.
 *
 * Format (all upper case, no dashes inside the ids, 110 characters or less, so
 * the QR stays small and survives Caps Lock keyboard scanners):
 *   TKT-V1.<venueId>.<tournamentId hex>.<entryId hex>.<128-bit HMAC hex>
 *
 * - It names one entry and nothing else: no player name, phone or member id.
 * - It names no table or seat. The entry row says where the player sits, so a
 *   receipt keeps working after a seat change or a table break.
 * - It carries no expiry. The entry and the event decide: player-scan-in
 *   refuses a ticket once the event is over or the entry is no longer live.
 * - Signed with a purpose-bound subkey. With no server secret, signing throws
 *   and verification answers 503.
 */
import crypto from 'node:crypto';
import { parseTournamentTicketToken } from './hardwareWedge';
import { getSigningSecret } from './seatTransferToken';

const TICKET_SUBKEY_LABEL = 'tournament-ticket-qr-v1';
const SIGNATURE_HEX_LENGTH = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTournamentTicketToken(raw) {
  return /^[?\]~]*TKT-V\d+\./i.test(String(raw || '').trim());
}

function ticketSignature({ venueId, tournamentId, entryId }, env) {
  const secret = getSigningSecret(env);
  if (!secret) throw new Error('[tournamentTicketToken] No signing secret configured');
  const key = crypto.createHmac('sha256', secret).update(`subkey|${TICKET_SUBKEY_LABEL}`, 'utf8').digest();
  const body = ['TKT-V1', Number(venueId), String(tournamentId).toLowerCase(), String(entryId).toLowerCase()].join('|');
  return crypto.createHmac('sha256', key).update(body, 'utf8').digest('hex').slice(0, SIGNATURE_HEX_LENGTH);
}

/** Mint a ticket. Throws on a bad id or a missing signing secret. */
export function signTournamentTicket({ venueId, tournamentId, entryId, env = process.env } = {}) {
  const venue = Number(venueId);
  if (!Number.isSafeInteger(venue) || venue <= 0) throw new Error('Valid Positive venueId Is Required');
  if (!UUID_RE.test(String(tournamentId || ''))) throw new Error('Valid tournamentId Is Required');
  if (!UUID_RE.test(String(entryId || ''))) throw new Error('Valid entryId Is Required');
  const sig = ticketSignature({ venueId: venue, tournamentId, entryId }, env);
  const compact = (id) => String(id).replace(/-/g, '');
  return `TKT-V1.${venue}.${compact(tournamentId)}.${compact(entryId)}.${sig}`.toUpperCase();
}

/**
 * Mint a ticket for a response that must succeed with or without one. A
 * registration is never failed because its QR could not be signed; the receipt
 * then prints without the code and the server log says why.
 */
export function issueTournamentTicket(ids) {
  try {
    return signTournamentTicket(ids);
  } catch (err) {
    console.warn('[tournamentTicketToken] ticket not issued:', err?.message || err);
    return null;
  }
}

/** Verify a scanned ticket. Never throws. */
export function verifyTournamentTicket(raw, { expectedVenueId = null, env = process.env } = {}) {
  const ticket = parseTournamentTicketToken(raw);
  if (!ticket) {
    return { ok: false, status: 400, code: 'INVALID_TICKET', error: 'This Tournament Ticket Could Not Be Read. Scan It Again.' };
  }
  let expected;
  try {
    expected = ticketSignature(ticket, env);
  } catch {
    return { ok: false, status: 503, code: 'TICKET_VERIFY_UNAVAILABLE', error: 'Tournament Tickets Cannot Be Checked Right Now. Scan The Player Card Instead.' };
  }
  const given = Buffer.from(ticket.sig, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) {
    return { ok: false, status: 403, code: 'INVALID_TICKET_SIGNATURE', error: 'This Tournament Ticket Is Not Valid. Check It At The Tournament Desk.' };
  }
  if (expectedVenueId !== null && expectedVenueId !== undefined && String(ticket.venueId) !== String(expectedVenueId)) {
    return { ok: false, status: 403, code: 'CARD_OTHER_VENUE', error: 'This Tournament Ticket Belongs To A Different Club' };
  }
  return { ok: true, ticket };
}
