import { createHmac, timingSafeEqual } from 'node:crypto';
import { deriveSessionSubkey } from './auth';
import { SEAT_SLIP_REFERENCE_PATTERN } from './seatSlipLink';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function validFields(fields) {
  return Array.isArray(fields) && fields.length === 6 &&
    isPositiveInteger(fields[0]) && typeof fields[1] === 'string' && UUID.test(fields[1]) &&
    typeof fields[2] === 'string' && UUID.test(fields[2]) &&
    fields.slice(3).every(isPositiveInteger);
}

function sign(encoded) {
  return createHmac('sha256', deriveSessionSubkey('seat-slip-verification-v1')).update(`s1.${encoded}`).digest();
}

/** Called only with the destination and timestamp of a successful move. */
export function createSeatSlipReference({ venueId, tournamentId, entryId, toTable, toSeat, movedAt }) {
  const fields = [Number(venueId), tournamentId, entryId, Number(toTable), Number(toSeat), Date.parse(movedAt)];
  if (!validFields(fields)) return null;
  try {
    const encoded = Buffer.from(JSON.stringify(fields)).toString('base64url');
    return `s1.${encoded}.${sign(encoded).toString('base64url')}`;
  } catch {
    // Printing the move card remains available if the signing key is unavailable.
    return null;
  }
}

export function readSeatSlipReference(token) {
  if (typeof token !== 'string' || token.length > 330) return null;
  const match = SEAT_SLIP_REFERENCE_PATTERN.exec(token);
  if (!match) return null;
  const [, encoded, supplied] = match;
  try {
    const signature = Buffer.from(supplied, 'base64url');
    if (signature.toString('base64url') !== supplied || !timingSafeEqual(signature, sign(encoded))) return null;
    const fields = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!validFields(fields)) return null;
    const [venueId, tournamentId, entryId, table, seat, movedAtMs] = fields;
    return { venueId, tournamentId, entryId, table, seat, movedAtMs };
  } catch {
    return null;
  }
}
