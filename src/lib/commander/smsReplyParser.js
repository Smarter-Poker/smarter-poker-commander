/**
 * Pure Two-Way SMS Waitlist Reply Parser & TwiML Formatter
 *
 * Isomorphic (zero Node built-ins) so it is safe in both API routes and unit tests.
 * Supports:
 *  - Y / YES / HERE / CHECKIN / CHECK-IN / CHECK IN -> checkin
 *  - 15 / +15 / 15M / EXTEND / LATE -> extend (+15m)
 *  - N / NO / DROP / CANCEL / LEAVE / REMOVE -> cancel
 *  - STATUS / POS / POSITION -> status
 */

const CHECKIN_TOKENS = new Set(['Y', 'YES', 'HERE', 'CHECKIN', 'CHECK-IN', 'CHECK IN', 'ARRIVED']);
const EXTEND_TOKENS = new Set(['15', '+15', '15M', '+15M', 'EXTEND', 'LATE', 'OMW']);
const CANCEL_TOKENS = new Set(['N', 'NO', 'DROP', 'CANCEL', 'LEAVE', 'REMOVE', 'STOP']);
const STATUS_TOKENS = new Set(['STATUS', 'POS', 'POSITION', 'WAIT', 'QUEUE']);

export function normalizePhoneDigits(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D+/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function parseSmsReplyCommand(rawBody) {
  const raw = String(rawBody || '').trim();
  const normalized = raw
    .replace(/[!.,?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();

  if (!normalized) {
    return { command: 'unknown', raw };
  }

  const firstToken = normalized.split(' ')[0];

  if (CHECKIN_TOKENS.has(normalized) || CHECKIN_TOKENS.has(firstToken)) {
    return { command: 'checkin', raw };
  }
  if (EXTEND_TOKENS.has(normalized) || EXTEND_TOKENS.has(firstToken)) {
    return { command: 'extend', minutes: 15, raw };
  }
  if (CANCEL_TOKENS.has(normalized) || CANCEL_TOKENS.has(firstToken)) {
    return { command: 'cancel', raw };
  }
  if (STATUS_TOKENS.has(normalized) || STATUS_TOKENS.has(firstToken)) {
    return { command: 'status', raw };
  }

  return { command: 'unknown', raw };
}

export function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildTwimlResponse(message) {
  const safe = escapeXml(String(message || '').trim() || 'Thank You For Messaging Smarter.Poker.');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${safe}</Message></Response>`;
}

export default {
  normalizePhoneDigits,
  parseSmsReplyCommand,
  escapeXml,
  buildTwimlResponse,
};
