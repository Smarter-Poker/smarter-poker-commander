/**
 * Global Hardware Barcode / MagStripe / AAMVA Driver's License Wedge Detector
 *
 * Detects rapid keyboard-wedge bursts from USB wired AND Bluetooth HID barcode/QR/RFID
 * scanners (including Socket Mobile S740 paired as a Bluetooth keyboard on macOS/iPadOS)
 * anywhere in Club Commander - even when staff haven't clicked a search input box.
 *
 * Supports:
 * - Member QR cards & check-in URLs (CMD-, MBR-, SP-, /check-in/..., ?code=...)
 * - Staff / Dealer QR badges (STAFF-..., DLR-..., EMP-...)
 * - Multi-line AAMVA PDF417 Driver's Licenses scanned by 2D imagers like Socket S740
 * - AAMVA & payment MagStripe tracks
 * - Bluetooth HID inter-keystroke jitter, Shift/CapsLock bridges, Caps-Lock / prefix
 *   normalization, duplicate-scan cooldown, and live diagnostic timing stats.
 */

import {
  HARDWARE_SCAN_EVENT,
  isHardwareWedgeBurstActive,
  markHardwareWedgeBurstUntil,
  resetHardwareWedgeBurstStateForTests,
} from './hardwareWedgeState';

export {
  HARDWARE_SCAN_EVENT,
  isHardwareWedgeBurstActive,
  resetHardwareWedgeBurstStateForTests,
};
export const DEFAULT_MAX_INTERKEY_MS = 180;
export const DEFAULT_MIN_SCAN_LENGTH = 6;
export const DEFAULT_MAX_SCAN_LENGTH = 2048;
export const DEFAULT_IDLE_FLUSH_MS = 220;
export const DEFAULT_AAMVA_IDLE_FLUSH_MS = 320;
export const DEFAULT_DUPLICATE_WINDOW_MS = 1500;

const STRUCTURED_SCAN_KINDS = new Set([
  'member_card',
  'staff_badge',
  'bag_tag',
  'seat_transfer',
  'seat_plaque',
  'custody_ticket',
  'seat_ready_pass',
  'receipt_verify',
  'payout_lookup',
  'express_pay_qr',
  'satellite_voucher',
  'bounty_envelope',
  'world_hub_profile',
  'aamva_id',
  'magstripe',
]);

const S740_COMMAND_BARCODE_RE = /^#FNB[0-9A-F]{4,}#$/i;

const MODIFIER_BRIDGE_KEYS = new Set(['Shift', 'CapsLock', 'Dead']);
const STAFF_BADGE_PREFIX_RE = /^(?:(?:STAFF|DLR|EMP)-[A-Za-z0-9-]{2,}|GUEST-DEALER\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

/**
 * True when a parsed hardware scan represents a member card / QR / RFID code.
 * Explicitly excludes staff badges so STAFF-... scans never collide with member listeners.
 * @param {object} parsed
 */
export function isMemberCardScan(parsed) {
  if (!parsed || isStaffBadgeScan(parsed)) return false;
  return parsed.kind === 'member_card' || parsed.kind === 'barcode_id';
}

/**
 * True when a parsed hardware scan represents a staff / dealer badge QR code.
 * Recognizes STAFF-, DLR-, and EMP- prefixes.
 * @param {object} parsed
 */
export function isStaffBadgeScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'staff_badge') return true;
  const code = String(parsed.code || parsed.raw || '').trim();
  return STAFF_BADGE_PREFIX_RE.test(code);
}

/**
 * True when a parsed hardware scan represents a multi-day tournament Bag & Tag QR code.
 * @param {object} parsed
 */
export function isBagTagScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'bag_tag') return true;
  const code = String(parsed.code || parsed.raw || '').trim();
  return /^BAG-[A-Za-z0-9-]{4,128}$/i.test(code);
}

const SEAT_TRANSFER_RE = /^SEAT-MOVE-(\d{1,12})-(\d{1,4})-(\d{1,4})-(\d{1,2})-([A-Za-z0-9_-]{2,64})$/i;
const SEAT_TRANSFER_V2_RE = /^SEAT-MOVE-V2-(\d{1,12})-(\d{1,4})-(\d{1,4})-(\d{1,2})-([A-Za-z0-9_-]{2,64})-(\d{9,13})-([a-f0-9]{32,64})$/i;

/**
 * Build a scannable Must-Move / Table-Break Seat Transfer QR payload (unsigned v1 display payload).
 * Server-side table-tablet authorization requires signed `SEAT-MOVE-V2-...` tokens from
 * `src/lib/commander/seatTransferToken.js`.
 */
export function buildSeatTransferToken({ venueId, fromTable, toTable, toSeat = 0, memberId }) {
  const v = Number.parseInt(String(venueId ?? ''), 10);
  const f = Number.parseInt(String(fromTable ?? 0), 10);
  const t = Number.parseInt(String(toTable ?? ''), 10);
  const s = Number.parseInt(String(toSeat ?? 0), 10);
  const m = String(memberId ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(t) || t <= 0 || !m) return '';
  return `SEAT-MOVE-${v}-${Number.isFinite(f) && f >= 0 ? f : 0}-${t}-${Number.isFinite(s) && s >= 0 ? s : 0}-${m}`;
}

/**
 * Parse a Must-Move / Table-Break Seat Transfer QR payload.
 * Supports both HMAC-signed v2 tokens (`SEAT-MOVE-V2-...`, `signed: true`) and
 * legacy unsigned v1 tokens (`SEAT-MOVE-...`, `signed: false`).
 * Cryptographic verification MUST be performed server-side via `verifySeatTransferToken`.
 */
export function parseSeatTransferToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  const v2Match = value.match(SEAT_TRANSFER_V2_RE);
  if (v2Match) {
    return {
      code: value,
      version: 2,
      signed: true,
      venueId: Number.parseInt(v2Match[1], 10),
      fromTable: Number.parseInt(v2Match[2], 10),
      toTable: Number.parseInt(v2Match[3], 10),
      toSeat: Number.parseInt(v2Match[4], 10) || null,
      memberId: v2Match[5],
      exp: Number.parseInt(v2Match[6], 10),
      sig: v2Match[7].toLowerCase(),
    };
  }
  const match = value.match(SEAT_TRANSFER_RE);
  if (!match) return null;
  return {
    code: value,
    version: 1,
    signed: false,
    venueId: Number.parseInt(match[1], 10),
    fromTable: Number.parseInt(match[2], 10),
    toTable: Number.parseInt(match[3], 10),
    toSeat: Number.parseInt(match[4], 10) || null,
    memberId: match[5],
  };
}

const TOURNAMENT_TICKET_RE = /^TKT-V1\.(\d{1,10})\.([a-f0-9]{32})\.([a-f0-9]{32})\.([a-f0-9]{32})$/i;

/**
 * Read a tournament receipt / seat ticket QR (`TKT-V1...`). Case does not
 * matter. The signature is checked on the server only, by
 * `src/lib/commander/tournamentTicketToken.js`.
 */
export function parseTournamentTicketToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim().replace(/^[?\]~]+/, '').replace(/[?~]+$/, '');
  const match = value.match(TOURNAMENT_TICKET_RE);
  if (!match) return null;
  const uuid = (hex) => hex.toLowerCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  return {
    code: value.toUpperCase(),
    venueId: Number.parseInt(match[1], 10),
    tournamentId: uuid(match[2]),
    entryId: uuid(match[3]),
    sig: match[4].toLowerCase(),
  };
}

/**
 * True when a parsed hardware scan is a tournament receipt / seat ticket.
 * @param {object} parsed
 */
export function isTournamentTicketScan(parsed) {
  return Boolean(parsed && parseTournamentTicketToken(parsed.code || parsed.raw || ''));
}

/**
 * True when a parsed hardware scan represents a Must-Move / Table-Break transfer ticket.
 * @param {object} parsed
 */
export function isSeatTransferScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'seat_transfer') return true;
  return Boolean(parseSeatTransferToken(parsed.code || parsed.raw || ''));
}

/**
 * True when a parsed hardware scan represents a driver's license (PDF417 or MagStripe).
 * @param {object} parsed
 */
export function isDriverLicenseScan(parsed) {
  return Boolean(parsed && (parsed.kind === 'aamva_id' || parsed.kind === 'magstripe'));
}

const SIGNED_RECEIPT_TOKEN_RE = /^v1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}$/;

/**
 * Extract a signed receipt/voucher verification token (`v1.<payload>.<sig>`) from
 * either a full `/commander/verify-receipt?t=...` URL or a raw token string.
 */
export function extractReceiptVerifyToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  if (SIGNED_RECEIPT_TOKEN_RE.test(value)) return value;
  const queryMatch = value.match(/\/verify-receipt\b[^#]*?[?&](?:t|token)=([^&#]+)/i);
  if (queryMatch && queryMatch[1]) {
    let tok = queryMatch[1].trim();
    try { tok = decodeURIComponent(tok).trim(); } catch { /* keep raw */ }
    if (SIGNED_RECEIPT_TOKEN_RE.test(tok)) return tok;
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      if (/\/verify-receipt\/?$/i.test(u.pathname)) {
        const tok = String(u.searchParams.get('t') || u.searchParams.get('token') || '').trim();
        if (SIGNED_RECEIPT_TOKEN_RE.test(tok)) return tok;
      }
    } catch { /* ignore */ }
  }
  return '';
}

/**
 * True when a parsed hardware scan represents a signed Club Commander receipt / voucher QR.
 * @param {object} parsed
 */
export function isReceiptVerifyScan(parsed) {
  return Boolean(parsed && parsed.kind === 'receipt_verify' && parsed.token);
}

const SIGNED_SATELLITE_TOKEN_RE = /^SAT1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}$/;
const LEGACY_SATELLITE_CODE_RE = /^SAT-[A-Za-z0-9-]{4,64}$/i;
const SIGNED_EXPRESS_PAY_TOKEN_RE = /^EXPR1\.([A-Za-z0-9_-]{8,})\.([0-9a-fA-F]{64})$/;

/**
 * Extract a signed Tournament Express Pay QR token (`EXPR1.<base64urlPayload>.<hmacSha256Hex>`)
 * from either a raw scanner burst or a URL carrying `?express_qr=...` / `?express_pay=...`.
 */
export function extractExpressPayToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  const directMatch = value.match(SIGNED_EXPRESS_PAY_TOKEN_RE);
  if (directMatch) {
    return `EXPR1.${directMatch[1]}.${directMatch[2].toLowerCase()}`;
  }
  if (/^expr1\./i.test(value)) {
    const fixed = `EXPR1.${value.slice(6)}`;
    const fixedMatch = fixed.match(SIGNED_EXPRESS_PAY_TOKEN_RE);
    if (fixedMatch) {
      return `EXPR1.${fixedMatch[1]}.${fixedMatch[2].toLowerCase()}`;
    }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const q = String(u.searchParams.get('express_qr') || u.searchParams.get('express_pay') || '').trim();
      if (q) return extractExpressPayToken(q);
    } catch { /* ignore */ }
  }
  const qMatch = value.match(/[?&](?:express_qr|express_pay)=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    let decoded = qMatch[1].trim();
    try { decoded = decodeURIComponent(decoded).trim(); } catch { /* keep raw */ }
    if (decoded && decoded !== value) return extractExpressPayToken(decoded);
  }
  return '';
}

/**
 * True when a parsed hardware scan represents a Tournament Express Pay QR (`EXPR1.<payload>.<hmac>`).
 * @param {object} parsed
 */
export function isExpressPayScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'express_pay_qr') return true;
  return Boolean(extractExpressPayToken(parsed.token || parsed.code || parsed.raw || ''));
}

/**
 * Extract a signed (`SAT1.<payload>.<sig>`) or tracked (`SAT-XXXXXX`) Satellite Seat Voucher
 * token from a raw QR string or URL (`?voucher=...` / `?sat_voucher=...`).
 */
export function extractSatelliteVoucherToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  if (SIGNED_SATELLITE_TOKEN_RE.test(value)) return value;
  if (/^sat1\./i.test(value)) {
    const fixed = `SAT1.${value.slice(5)}`;
    if (SIGNED_SATELLITE_TOKEN_RE.test(fixed)) return fixed;
  }
  if (LEGACY_SATELLITE_CODE_RE.test(value)) return value.toUpperCase();
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const q = String(u.searchParams.get('voucher') || u.searchParams.get('sat_voucher') || '').trim();
      if (q) return extractSatelliteVoucherToken(q);
    } catch { /* ignore */ }
  }
  const qMatch = value.match(/[?&](?:voucher|sat_voucher)=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    let decoded = qMatch[1].trim();
    try { decoded = decodeURIComponent(decoded).trim(); } catch { /* keep raw */ }
    if (decoded && decoded !== value) return extractSatelliteVoucherToken(decoded);
  }
  return '';
}

/**
 * True when a parsed hardware scan represents a Satellite Seat Voucher (`SAT1...` or `SAT-...`).
 * @param {object} parsed
 */
export function isSatelliteVoucherScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'satellite_voucher') return true;
  return Boolean(extractSatelliteVoucherToken(parsed.token || parsed.code || parsed.raw || ''));
}

const SIGNED_BOUNTY_TOKEN_RE = /^BOUNTY1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}$/;
const LEGACY_BOUNTY_CODE_RE = /^BOUNTY-[A-Za-z0-9-]{3,64}$/i;

/**
 * Extract a signed (`BOUNTY1.<payload>.<sig>`) or physical envelope (`BOUNTY-XXXX`) Mystery Bounty
 * token from a raw QR string or URL (`?bounty=...`).
 */
export function extractBountyEnvelopeToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  if (SIGNED_BOUNTY_TOKEN_RE.test(value)) return value;
  if (/^bounty1\./i.test(value)) {
    const fixed = `BOUNTY1.${value.slice(8)}`;
    if (SIGNED_BOUNTY_TOKEN_RE.test(fixed)) return fixed;
  }
  if (LEGACY_BOUNTY_CODE_RE.test(value)) return value.toUpperCase();
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const q = String(u.searchParams.get('bounty') || u.searchParams.get('bounty_envelope') || '').trim();
      if (q) return extractBountyEnvelopeToken(q);
    } catch { /* ignore */ }
  }
  const qMatch = value.match(/[?&](?:bounty|bounty_envelope)=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    let decoded = qMatch[1].trim();
    try { decoded = decodeURIComponent(decoded).trim(); } catch { /* keep raw */ }
    if (decoded && decoded !== value) return extractBountyEnvelopeToken(decoded);
  }
  return '';
}

/**
 * True when a parsed hardware scan represents a Mystery Bounty Envelope QR (`BOUNTY1...` or `BOUNTY-...`).
 * @param {object} parsed
 */
export function isBountyEnvelopeScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'bounty_envelope') return true;
  return Boolean(extractBountyEnvelopeToken(parsed.token || parsed.code || parsed.raw || ''));
}

const WORLD_HUB_PREFIX_RE = /^(?:SP-HUB|SP-USER|HUB-USER)-([A-Za-z0-9_.-]{2,64})$/i;

/**
 * Extract a Smarter.Poker World Hub player profile reference (username or UUID) from
 * `/hub/user/<ref>`, `/hub/profile/<ref>`, `?hub_user=<ref>`, or `SP-HUB-<ref>` / `SP-USER-<ref>`.
 * Preserves `SP-<venueId>-<hex>` club member cards as `member_card`.
 */
export function extractWorldHubProfileRef(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  const prefixMatch = value.match(WORLD_HUB_PREFIX_RE);
  if (prefixMatch && prefixMatch[1]) return prefixMatch[1].trim();
  const pathMatch = value.match(/\/hub\/(?:user|profile)\/([A-Za-z0-9_.-]{2,64})(?:[/?#]|$)/i);
  if (pathMatch && pathMatch[1]) {
    try { return decodeURIComponent(pathMatch[1]).trim(); } catch { return pathMatch[1].trim(); }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const q = String(u.searchParams.get('hub_user') || u.searchParams.get('sp_profile') || '').trim();
      if (q && /^[A-Za-z0-9_.-]{2,64}$/.test(q)) return q;
    } catch { /* ignore */ }
  }
  const qMatch = value.match(/[?&](?:hub_user|sp_profile)=([A-Za-z0-9_.-]{2,64})(?:[&#]|$)/i);
  if (qMatch && qMatch[1]) return qMatch[1].trim();
  return '';
}

/**
 * True when a parsed hardware scan represents a Smarter.Poker World Hub Player Profile QR.
 * @param {object} parsed
 */
export function isWorldHubProfileScan(parsed) {
  return Boolean(parsed && parsed.kind === 'world_hub_profile' && (parsed.profileRef || parsed.code));
}

const COMPACT_SEAT_PLAQUE_RE = /^SEAT-(?!MOVE-)([A-Za-z0-9_-]{1,36})-(\d{1,3})-(\d{1,2})$/i;

/**
 * Parse a Seat Plaque QR payload into `{ venueId, tableNumber, seatNumber, code }`.
 * Supports both full URLs (`/commander/player/{table}?venue={v}&seat={s}`) and
 * compact tokens (`SEAT-{venueId}-{table}-{seat}`).
 */
export function parseSeatPlaqueScan(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return null;
  const compact = value.match(COMPACT_SEAT_PLAQUE_RE);
  if (compact) {
    const tableNumber = Number(compact[2]);
    const seatNumber = Number(compact[3]);
    if (Number.isInteger(tableNumber) && tableNumber > 0 && Number.isInteger(seatNumber) && seatNumber > 0 && seatNumber <= 12) {
      return {
        venueId: compact[1],
        tableNumber,
        seatNumber,
        code: `SEAT-${compact[1]}-${tableNumber}-${seatNumber}`.toUpperCase(),
      };
    }
  }
  const pathMatch = value.match(/\/commander\/player\/(\d{1,3})(?:[/?#]|$)/i);
  if (pathMatch) {
    const tableNumber = Number(pathMatch[1]);
    let seatRaw = '';
    let venueRaw = '';
    if (/^https?:\/\//i.test(value)) {
      try {
        const u = new URL(value);
        seatRaw = String(u.searchParams.get('seat') || '').trim();
        venueRaw = String(u.searchParams.get('venue') || u.searchParams.get('venue_id') || '').trim();
      } catch { /* ignore */ }
    } else {
      const sMatch = value.match(/[?&]seat=(\d{1,2})(?:[&#]|$)/i);
      const vMatch = value.match(/[?&](?:venue|venue_id)=([A-Za-z0-9_-]{1,36})(?:[&#]|$)/i);
      seatRaw = sMatch ? sMatch[1] : '';
      venueRaw = vMatch ? vMatch[1] : '';
    }
    const seatNumber = Number(seatRaw);
    if (Number.isInteger(tableNumber) && tableNumber > 0 && Number.isInteger(seatNumber) && seatNumber > 0 && seatNumber <= 12) {
      return {
        venueId: venueRaw || null,
        tableNumber,
        seatNumber,
        code: `SEAT-${venueRaw || '0'}-${tableNumber}-${seatNumber}`,
      };
    }
  }
  return null;
}

export function isSeatPlaqueScan(parsed) {
  return Boolean(parsed && parsed.kind === 'seat_plaque' && parsed.seatPlaque?.tableNumber && parsed.seatPlaque?.seatNumber);
}

const SIGNED_CUSTODY_TOKEN_RE = /^CUST1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}$/;
const LEGACY_CUSTODY_CODE_RE = /^(?:FILL|CRED|DROP)-[A-Za-z0-9-]{3,64}$/i;

/**
 * Extract a signed (`CUST1.<payload>.<sig>`) or tracked (`FILL-...`, `CRED-...`, `DROP-...`)
 * 2-Scan Table Fill / Credit / Drop-Box Custody ticket token.
 */
export function extractCustodyTicketToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  if (SIGNED_CUSTODY_TOKEN_RE.test(value)) return value;
  if (/^cust1\./i.test(value)) {
    const fixed = `CUST1.${value.slice(6)}`;
    if (SIGNED_CUSTODY_TOKEN_RE.test(fixed)) return fixed;
  }
  if (LEGACY_CUSTODY_CODE_RE.test(value)) return value.toUpperCase();
  const qMatch = value.match(/[?&](?:custody|custody_ticket)=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    let decoded = qMatch[1].trim();
    try { decoded = decodeURIComponent(decoded).trim(); } catch { /* keep raw */ }
    if (decoded && decoded !== value) return extractCustodyTicketToken(decoded);
  }
  return '';
}

export function isCustodyTicketScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'custody_ticket') return true;
  return Boolean(extractCustodyTicketToken(parsed.token || parsed.code || parsed.raw || ''));
}

const SIGNED_SEAT_READY_TOKEN_RE = /^SEATREADY1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}$/;

export function extractSeatReadyPassToken(raw) {
  const value = String(raw || '').replace(/[\x00-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  if (SIGNED_SEAT_READY_TOKEN_RE.test(value)) return value;
  if (/^seatready1\./i.test(value)) {
    const fixed = `SEATREADY1.${value.slice(11)}`;
    if (SIGNED_SEAT_READY_TOKEN_RE.test(fixed)) return fixed;
  }
  const qMatch = value.match(/[?&]seat_ready=([^&#]+)/i);
  if (qMatch && qMatch[1]) {
    let decoded = qMatch[1].trim();
    try { decoded = decodeURIComponent(decoded).trim(); } catch { /* keep raw */ }
    if (decoded && decoded !== value) return extractSeatReadyPassToken(decoded);
  }
  return '';
}

export function isSeatReadyPassScan(parsed) {
  if (!parsed) return false;
  if (parsed.kind === 'seat_ready_pass') return true;
  return Boolean(extractSeatReadyPassToken(parsed.token || parsed.code || parsed.raw || ''));
}

export const SCANNER_HEALTH_EVENT = 'commander:scanner-health';

/**
 * Normalize minor hardware-wedge quirks (STX/ETX wrappers, stray leading/trailing
 * prefix characters on structured prefixes, and Caps-Lock prefix inversion).
 */
export function normalizeHardwareToken(raw) {
  let value = String(raw || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/g, '').trim();
  if (!value) return '';
  // Strip stray leading '?' or ']' prefix some scanners inject before structured tokens
  const strippedNoise = value.replace(/^[?\]~]+(?=(?:https?:\/\/|CAGE1-|CMDV2\.|TKT-V1\.|EXPR1\.|SAT1\.|BOUNTY1\.|CUST1\.|SEATREADY1\.|GUEST-DEALER\.|CMD-|STAFF-|DLR-|EMP-|MBR-|SP-|HUB-USER-|SAT-|BOUNTY-|BAG-|FILL-|CRED-|DROP-|SEAT-|v1\.))/i, '');
  if (strippedNoise !== value) {
    value = strippedNoise.replace(/[?~]+$/, '').trim();
  }
  // Normalize rotating mobile pass and signed express-pay/voucher/bounty/custody/seat-ready/receipt prefix casing
  if (/^cmdv2\./i.test(value)) {
    value = `CMDV2.${value.slice(6)}`;
  } else if (/^expr1\./i.test(value)) {
    value = `EXPR1.${value.slice(6)}`;
  } else if (/^sat1\./i.test(value)) {
    value = `SAT1.${value.slice(5)}`;
  } else if (/^bounty1\./i.test(value)) {
    value = `BOUNTY1.${value.slice(8)}`;
  } else if (/^cust1\./i.test(value)) {
    value = `CUST1.${value.slice(6)}`;
  } else if (/^seatready1\./i.test(value)) {
    value = `SEATREADY1.${value.slice(11)}`;
  } else if (/^guest-dealer\./i.test(value)) {
    value = `GUEST-DEALER.${value.slice(13)}`;
  } else if (/^V1\./.test(value)) {
    value = `v1.${value.slice(3)}`;
  }
  // Normalize known structured prefix casing (e.g. "cmd-1996-abc" -> "CMD-1996-abc")
  // while preserving the suffix case so lowercase hex QR codes stay exact.
  const prefixMatch = value.match(/^(cmd|staff|dlr|emp|mbr|sp|sat|bounty|bag|fill|cred|drop|seat)-([A-Za-z0-9-]{2,})$/i);
  if (prefixMatch) {
    value = `${prefixMatch[1].toUpperCase()}-${prefixMatch[2]}`;
  }
  return value;
}

/**
 * True when a partial buffer looks like the beginning of a multi-line AAMVA PDF417 scan.
 * Prevents embedded Enter keys inside AAMVA payloads from splitting the scan on line 1.
 */
function isAamvaMultiLineBuffer(buf) {
  if (!buf) return false;
  const trimmed = buf.replace(/^[\x00-\x1F]+/, '');
  if (!trimmed) return false;
  if (trimmed === '@' || trimmed.startsWith('@\n') || trimmed.startsWith('@\r')) return true;
  if (/^@?[\r\n\s]*ANSI\s*\d{0,6}/i.test(trimmed)) return true;
  if (/^@?[\r\n\s]*AAMVA/i.test(trimmed)) return true;
  if (/\bANSI\s+\d{6}/i.test(trimmed) || (/\bDCS[A-Z]/i.test(trimmed) && trimmed.length >= 12)) {
    return true;
  }
  return false;
}

/**
 * Classify a scanned hardware payload into actionable member / card / staff / ID types.
 * @param {string} raw
 */
export function classifyHardwareScan(raw) {
  const value = normalizeHardwareToken(raw);
  if (!value || value.length < DEFAULT_MIN_SCAN_LENGTH) {
    return { kind: 'unknown', raw: value, lookupQuery: '' };
  }

  if (/^CAGE1-/i.test(value)) return { kind: 'payout_lookup', raw: value, code: value, lookupQuery: '' };

  // AAMVA PDF417 Driver's License header or field markers (ANSI / AAMVA / DCS + DAC)
  if (
    /^@\s*[\r\n]?.*(?:ANSI|AAMVA)\s+\d{6}/i.test(value) ||
    /\bANSI\s+\d{6}/i.test(value) ||
    (/\bDCS[A-Z]/i.test(value) && (/\bDAC[A-Z]/i.test(value) || /\bDCT[A-Z]/i.test(value) || /\bDAQ[A-Z0-9]/i.test(value)))
  ) {
    const lastMatch = value.match(/DCS([^\r\n^]+)/i);
    const firstMatch = value.match(/(?:DAC|DCT)([^\r\n^]+)/i);
    const idMatch = value.match(/DAQ([^\r\n^]+)/i);
    const first = firstMatch ? firstMatch[1].trim() : '';
    const last = lastMatch ? lastMatch[1].trim() : '';
    const idNumber = idMatch ? idMatch[1].trim() : '';
    const fullName = `${first} ${last}`.trim();
    return {
      kind: 'aamva_id',
      raw: value,
      firstName: first,
      lastName: last,
      idNumber,
      fullName,
      lookupQuery: fullName || idNumber || value.slice(0, 24),
    };
  }

  // AAMVA MagStripe (e.g. %NVLAS VEGAS^VARGAS$ELENA^...?;636049...=...) or Track 1/2 (%B...^LAST/FIRST^)
  if (/^%[A-Z]{2}[^^]{1,20}\^([A-Z'-]+)\$([A-Z'-]+)/i.test(value)) {
    const m = value.match(/^%[A-Z]{2}[^^]{1,20}\^([A-Z'-]+)\$([A-Z'-]+)/i);
    const last = m?.[1]?.trim() || '';
    const first = m?.[2]?.trim() || '';
    const fullName = `${first} ${last}`.trim();
    return {
      kind: 'magstripe',
      raw: value,
      firstName: first,
      lastName: last,
      fullName,
      lookupQuery: fullName,
    };
  }
  if (/^%B\d{6,}\^([^/^]+)\/([^\^]+)\^/i.test(value)) {
    const m = value.match(/^%B\d{6,}\^([^/^]+)\/([^\^]+)\^/i);
    const last = m?.[1]?.trim() || '';
    const first = m?.[2]?.trim() || '';
    const fullName = `${first} ${last}`.trim();
    return {
      kind: 'magstripe',
      raw: value,
      firstName: first,
      lastName: last,
      fullName,
      lookupQuery: fullName,
    };
  }

  // Signed Receipt / Voucher Verification QR URLs or raw v1 tokens
  // Socket Mobile S740 hardware configuration/command barcodes (e.g. #FNB00F40001#)
  // Must be classified explicitly so they never hit /api/commander/members/scan or open Command Palette.
  if (S740_COMMAND_BARCODE_RE.test(value)) {
    return { kind: 'scanner_command', raw: value, code: value.toUpperCase(), lookupQuery: '' };
  }

  const receiptToken = extractReceiptVerifyToken(value);
  if (receiptToken) {
    return {
      kind: 'receipt_verify',
      raw: value,
      token: receiptToken,
      code: receiptToken,
      lookupQuery: receiptToken,
    };
  }

  // Rotating Signed Mobile Pass QR (`CMDV2.<venueId>.<memberId>.<window>.<sig>`)
  if (/^CMDV2\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9-]{4,64}\.\d{5,14}\.[a-f0-9]{16}$/i.test(value)) {
    return { kind: 'member_card', raw: value, code: value, lookupQuery: value };
  }

  // Tournament receipt / seat ticket (`TKT-V1...`). It seats a player, so every
  // tablet handles it as a player scan; `ticket` tells the rest it is not a card.
  const tournamentTicket = parseTournamentTicketToken(value);
  if (tournamentTicket) {
    return {
      kind: 'member_card',
      raw: value,
      code: tournamentTicket.code,
      lookupQuery: tournamentTicket.code,
      ticket: true,
    };
  }

  // Signed Tournament Express Pay QR (`EXPR1.<base64urlPayload>.<hmacSha256Hex>`)
  const expressPayToken = extractExpressPayToken(value);
  if (expressPayToken) {
    return {
      kind: 'express_pay_qr',
      raw: value,
      token: expressPayToken,
      code: expressPayToken,
      signed: true,
      lookupQuery: expressPayToken,
    };
  }

  // Signed or tracked Club Commander satellite seat voucher codes (`SAT1.<payload>.<sig>` or `SAT-XXXXXX`)
  // Classified BEFORE generic ?code= URL extraction so specialized URLs are never hijacked as member_card.
  const satToken = extractSatelliteVoucherToken(value);
  if (satToken) {
    const signed = satToken.startsWith('SAT1.');
    const code = signed ? satToken : satToken.toUpperCase();
    return {
      kind: 'satellite_voucher',
      raw: signed ? value : code,
      token: code,
      code,
      signed,
      lookupQuery: code,
    };
  }

  // Signed or tracked Mystery Bounty envelope QR codes (`BOUNTY1.<payload>.<sig>` or `BOUNTY-XXXX`)
  const bountyToken = extractBountyEnvelopeToken(value);
  if (bountyToken) {
    const signed = bountyToken.startsWith('BOUNTY1.');
    const code = signed ? bountyToken : bountyToken.toUpperCase();
    return {
      kind: 'bounty_envelope',
      raw: signed ? value : code,
      token: code,
      code,
      signed,
      lookupQuery: code,
    };
  }

  // Signed SMS "Seat Ready" Express QR Pass (`SEATREADY1.<payload>.<sig>` or `?seat_ready=...`)
  const seatReadyToken = extractSeatReadyPassToken(value);
  if (seatReadyToken) {
    return {
      kind: 'seat_ready_pass',
      raw: value,
      token: seatReadyToken,
      code: seatReadyToken,
      signed: true,
      lookupQuery: seatReadyToken,
    };
  }

  // Signed or tracked 2-Scan Custody Ticket QR (`CUST1.<payload>.<sig>`, `FILL-...`, `CRED-...`, `DROP-...`)
  const custodyToken = extractCustodyTicketToken(value);
  if (custodyToken) {
    const signed = custodyToken.startsWith('CUST1.');
    const code = signed ? custodyToken : custodyToken.toUpperCase();
    return {
      kind: 'custody_ticket',
      raw: signed ? value : code,
      token: code,
      code,
      signed,
      lookupQuery: code,
    };
  }

  // Smarter.Poker World Hub player profile QR (`/hub/user/<ref>`, `?hub_user=<ref>`, `SP-HUB-<ref>`, `SP-USER-<ref>`)
  const hubProfileRef = extractWorldHubProfileRef(value);
  if (hubProfileRef) {
    return {
      kind: 'world_hub_profile',
      raw: value,
      profileRef: hubProfileRef,
      code: hubProfileRef,
      lookupQuery: hubProfileRef,
    };
  }

  // Must-Move / Table-Break Seat Transfer QR tickets (MUST precede seat_plaque so SEAT-MOVE-* never collides)
  const seatTransfer = parseSeatTransferToken(value);
  if (seatTransfer) {
    return {
      kind: 'seat_transfer',
      raw: value,
      code: seatTransfer.code,
      lookupQuery: seatTransfer.memberId,
      transfer: seatTransfer,
    };
  }

  // Per-seat table plaque QR (`/commander/player/{table}?venue={v}&seat={s}` or `SEAT-{v}-{t}-{s}`)
  const seatPlaque = parseSeatPlaqueScan(value);
  if (seatPlaque) {
    return {
      kind: 'seat_plaque',
      raw: value,
      code: seatPlaque.code,
      lookupQuery: seatPlaque.code,
      seatPlaque,
    };
  }

  // Check-in URL QR codes (e.g. https://commander.smarter.poker/check-in/CMD-101-a1b2c3d4 or ?code=...)
  const checkInMatch = value.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    let extracted = checkInMatch[1].trim();
    try { extracted = decodeURIComponent(extracted).trim(); } catch { /* keep raw */ }
    extracted = normalizeHardwareToken(extracted);
    if (extracted) {
      const kind = STAFF_BADGE_PREFIX_RE.test(extracted) ? 'staff_badge' : 'member_card';
      return { kind, raw: value, code: extracted, lookupQuery: extracted };
    }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const u = new URL(value);
      const qCode = u.searchParams.get('code') || u.searchParams.get('qr_code') || u.searchParams.get('member_number');
      if (qCode && qCode.trim()) {
        const extracted = normalizeHardwareToken(qCode.trim());
        const kind = STAFF_BADGE_PREFIX_RE.test(extracted) ? 'staff_badge' : 'member_card';
        return { kind, raw: value, code: extracted, lookupQuery: extracted };
      }
    } catch { /* fall through */ }
  }

  // Multi-day tournament Bag & Tag QR codes (`BAG-<tournamentId>-<entryId>` or `BAG-<entryId>`)
  if (/^BAG-[A-Za-z0-9-]{4,128}$/i.test(value)) {
    return { kind: 'bag_tag', raw: value, code: value, lookupQuery: value };
  }

  // Staff / dealer QR badges (STAFF-, DLR-, EMP-) preserve original suffix case (classified strictly as 'staff_badge', never 'member_card')
  if (STAFF_BADGE_PREFIX_RE.test(value)) {
    return { kind: 'staff_badge', raw: value, code: value, lookupQuery: value };
  }

  // Preserve original suffix case for CMD-/MBR-/SP- member tokens so lowercase hex QR codes stay exact
  if (/^(CMD-|MBR-|SP-)[A-Za-z0-9-]{3,}$/i.test(value)) {
    return { kind: 'member_card', raw: value, code: value, lookupQuery: value };
  }

  // Pure hex/numeric RFID/NFC badge or barcode ID
  if (/^[A-Za-z0-9_-]{6,48}$/.test(value)) {
    return { kind: 'barcode_id', raw: value, code: value, lookupQuery: value };
  }

  return { kind: 'raw_scan', raw: value, lookupQuery: value.slice(0, 48) };
}

/**
 * Creates a stateful keydown detector for USB & Bluetooth HID wedge scanners.
 * Pure factory - easily testable in Vitest without DOM globals.
 */
export function createHardwareWedgeDetector({
  onScan,
  onDuplicate,
  onKeystroke,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  minLength = DEFAULT_MIN_SCAN_LENGTH,
  maxLength = DEFAULT_MAX_SCAN_LENGTH,
  idleFlushMs = 0,
  aamvaIdleFlushMs = DEFAULT_AAMVA_IDLE_FLUSH_MS,
  duplicateWindowMs = 0,
} = {}) {
  let buffer = '';
  let firstKeyTs = 0;
  let lastKeyTs = 0;
  let gapSum = 0;
  let gapCount = 0;
  let idleTimer = null;
  let lastEmittedRaw = '';
  let lastEmittedAt = 0;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const reset = () => {
    clearIdleTimer();
    buffer = '';
    firstKeyTs = 0;
    lastKeyTs = 0;
    gapSum = 0;
    gapCount = 0;
  };

  const buildStats = (endedWithEnter, now) => {
    const durationMs = firstKeyTs > 0 && now >= firstKeyTs ? Math.round(now - firstKeyTs) : 0;
    const avgInterKeyMs = gapCount > 0 ? Math.round(gapSum / gapCount) : 0;
    return {
      charCount: buffer.length,
      avgInterKeyMs,
      durationMs,
      endedWithEnter: Boolean(endedWithEnter),
    };
  };

  const deliverParsed = (parsed, stats, now) => {
    const key = parsed.code || parsed.raw;
    const isDuplicate = Boolean(
      duplicateWindowMs > 0 &&
      key &&
      key === lastEmittedRaw &&
      lastEmittedAt > 0 &&
      now - lastEmittedAt <= duplicateWindowMs
    );
    const enriched = { ...parsed, stats, isDuplicate };
    if (isDuplicate) {
      if (typeof onDuplicate === 'function') {
        onDuplicate(enriched);
      }
      return true;
    }
    lastEmittedRaw = key;
    lastEmittedAt = now;
    if (typeof onScan === 'function') {
      onScan(enriched);
    }
    return true;
  };

  const emitScan = (candidate, endedWithEnter, now) => {
    const stats = buildStats(endedWithEnter, now);
    const parsed = classifyHardwareScan(candidate);
    if (parsed.kind === 'unknown') return false;
    return deliverParsed(parsed, stats, now);
  };

  const flushIfStructured = (now = Date.now()) => {
    const candidate = buffer.trim();
    const stats = buildStats(false, lastKeyTs > 0 ? lastKeyTs : now);
    reset();
    if (candidate.length < minLength) return false;
    const parsed = classifyHardwareScan(candidate);
    if (!STRUCTURED_SCAN_KINDS.has(parsed.kind)) return false;
    return deliverParsed(parsed, stats, now);
  };

  const scheduleIdleFlush = () => {
    clearIdleTimer();
    const isAamva = isAamvaMultiLineBuffer(buffer);
    const delay = isAamva ? Math.max(idleFlushMs || 0, aamvaIdleFlushMs) : idleFlushMs;
    if (!delay || delay <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      flushIfStructured(Date.now());
    }, delay);
  };

  const handleKeyDown = (event, now = Date.now()) => {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = String(event.key || '');
    const code = String(event.code || '');

    if (typeof onKeystroke === 'function') {
      const delta = lastKeyTs > 0 ? Math.round(now - lastKeyTs) : null;
      onKeystroke({ key, code, deltaMs: delta, bufferLength: buffer.length, now });
    }

    if (key === 'Enter' || key === 'Tab' || code === 'Enter' || code === 'NumpadEnter') {
      const elapsed = lastKeyTs > 0 ? now - lastKeyTs : Infinity;
      // Multi-line AAMVA PDF417 barcode: embedded newlines arrive rapidly between fields.
      // Preserve '\n' in buffer and let idle flush deliver the complete license payload.
      if (key === 'Enter' && isAamvaMultiLineBuffer(buffer) && elapsed <= maxInterKeyMs * 3) {
        buffer = (buffer + '\n').slice(0, maxLength);
        lastKeyTs = now;
        scheduleIdleFlush();
        return true;
      }

      const candidate = buffer.trim();
      const matched = candidate.length >= minLength && elapsed <= maxInterKeyMs * 3
        ? emitScan(candidate, true, now)
        : false;
      reset();
      return matched;
    }

    // Bluetooth HID scanners (e.g. Socket Mobile S740) emit Shift packets before
    // uppercase letters and URL punctuation. Keep the burst timestamp alive across
    // modifier transitions so the scan buffer is never split mid-code.
    if (MODIFIER_BRIDGE_KEYS.has(key)) {
      if (buffer.length > 0 && lastKeyTs > 0 && now - lastKeyTs <= maxInterKeyMs) {
        lastKeyTs = now;
        scheduleIdleFlush();
      }
      return false;
    }

    if (key.length !== 1) return false;

    if (lastKeyTs > 0 && now - lastKeyTs > maxInterKeyMs) {
      buffer = key;
      firstKeyTs = now;
      gapSum = 0;
      gapCount = 0;
    } else {
      if (firstKeyTs === 0) firstKeyTs = now;
      if (lastKeyTs > 0) {
        gapSum += (now - lastKeyTs);
        gapCount += 1;
      }
      buffer = (buffer + key).slice(0, maxLength);
    }
    lastKeyTs = now;
    if (buffer.length >= minLength || isAamvaMultiLineBuffer(buffer)) {
      scheduleIdleFlush();
    } else {
      clearIdleTimer();
    }
    return false;
  };

  return {
    handleKeyDown,
    flushIfStructured,
    reset,
    getBuffer: () => buffer,
  };
}

/**
 * Default typing-target guard: skips inputs, textareas, selects, and contenteditable nodes.
 */
export function isEditableElement(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * Text-entry target guard for hardware wedge scanners: skips inputs, textareas,
 * and contenteditable nodes, but NEVER ignores <select> dropdowns so changing
 * a station/table/filter dropdown never swallows the next Socket S740 QR scan.
 */
export function isHardwareWedgeIgnoredTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea') return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * Attach a capture-phase window keydown listener for Bluetooth/USB hardware wedge scanners.
 * Prevents the terminating Enter/Tab from accidentally re-clicking focused buttons, and
 * supports idle-flush for structured Commander QR & AAMVA tokens without a CR suffix.
 *
 * @returns {Function} cleanup disposer
 */
export function attachWindowHardwareWedge({
  onScan,
  onDuplicate,
  onKeystroke,
  shouldIgnoreTarget = isHardwareWedgeIgnoredTarget,
  maxInterKeyMs = DEFAULT_MAX_INTERKEY_MS,
  idleFlushMs = DEFAULT_IDLE_FLUSH_MS,
  duplicateWindowMs = DEFAULT_DUPLICATE_WINDOW_MS,
} = {}) {
  if (typeof window === 'undefined') return () => {};
  const detector = createHardwareWedgeDetector({
    onScan,
    onDuplicate,
    onKeystroke,
    maxInterKeyMs,
    idleFlushMs,
    duplicateWindowMs,
  });

  let badgeOverrideActive = false;
  let badgeOverrideLastTs = 0;

  const BADGE_PREFIXES = [...['STAFF-', 'DLR-', 'EMP-'], 'GUEST-DEALER.'];
  const isBadgePrefixCandidate = (buf) => {
    const clean = String(buf || '').replace(/^[?\]~]+/, '').toUpperCase();
    if (!clean) return true;
    return BADGE_PREFIXES.some((target) => (
      clean.length <= target.length ? target.startsWith(clean) : clean.startsWith(target)
    ));
  };

  const onKeyDown = (e) => {
    const now = Date.now();
    const ignored = typeof shouldIgnoreTarget === 'function' && shouldIgnoreTarget(e.target);
    if (ignored) {
      const allowBadge = Boolean(
        e.target &&
        typeof e.target.getAttribute === 'function' &&
        e.target.getAttribute('data-wedge-allow-badge') === 'true'
      );
      if (!allowBadge) {
        badgeOverrideActive = false;
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) {
        badgeOverrideActive = false;
        return;
      }
      const key = String(e.key || '');
      if (badgeOverrideActive && badgeOverrideLastTs > 0 && now - badgeOverrideLastTs > maxInterKeyMs * 2) {
        badgeOverrideActive = false;
        detector.reset();
      }
      if (!badgeOverrideActive) {
        // Only hijack a focused numeric PIN input when a hardware badge scan begins with
        // 'S' (STAFF-), 'D' (DLR-), 'E' (EMP-), or scanner prefix noise - never interfere with typed digits!
        if (MODIFIER_BRIDGE_KEYS.has(key)) {
          return;
        }
        if (
          key === 'S' || key === 's'
          || key === 'D' || key === 'd'
          || key === 'E' || key === 'e'
          || key === 'G' || key === 'g'
          || key === '?' || key === ']' || key === '~'
        ) {
          badgeOverrideActive = true;
          badgeOverrideLastTs = now;
          detector.reset();
          detector.handleKeyDown(e, now);
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      // Continue capturing an active STAFF-... burst inside a focused PIN input
      if (MODIFIER_BRIDGE_KEYS.has(key)) {
        badgeOverrideLastTs = now;
        detector.handleKeyDown(e, now);
        return;
      }
      const matched = detector.handleKeyDown(e, now);
      badgeOverrideLastTs = now;
      const curBuf = detector.getBuffer();
      if (matched) {
        badgeOverrideActive = false;
        markHardwareWedgeBurstUntil(now + 260);
        e.preventDefault();
        e.stopPropagation();
      } else if (curBuf.length > 0 && isBadgePrefixCandidate(curBuf)) {
        markHardwareWedgeBurstUntil(now + Math.max(maxInterKeyMs + 80, 260));
        e.preventDefault();
        e.stopPropagation();
      } else {
        badgeOverrideActive = false;
        detector.reset();
      }
      return;
    }

    badgeOverrideActive = false;
    const isSelectTarget = String(e.target?.tagName || '').toLowerCase() === 'select';
    const matched = detector.handleKeyDown(e, now);
    if (matched) {
      markHardwareWedgeBurstUntil(now + 260);
      e.preventDefault();
      e.stopPropagation();
    } else if (detector.getBuffer().length >= 2) {
      markHardwareWedgeBurstUntil(now + Math.max(maxInterKeyMs + 80, 260));
      if (isSelectTarget) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  };

  window.addEventListener('keydown', onKeyDown, true);
  return () => {
    detector.reset();
    window.removeEventListener('keydown', onKeyDown, true);
  };
}

export const DIRECT_SCANNER_PREF_KEY = 'commander_direct_serial_scanner_enabled';

/**
 * True when the browser supports Web Serial (Chromium/Electron desktop stations)
 * for optional zero-focus-dependency scanner capture alongside Bluetooth HID wedge.
 */
export function isDirectHardwareScannerSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.serial && typeof navigator.serial.requestPort === 'function');
}

const activeSerialRegistry = new Map();

function emitScannerHealth(detail) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(SCANNER_HEALTH_EVENT, {
      detail: { ...detail, at: Date.now(), activeSerialCount: activeSerialRegistry.size },
    }));
  } catch { /* ignore */ }
}

/**
 * Return metadata for all simultaneously connected Direct Web Serial scanners
 * (supports Dual-Scanner stations: e.g. fixed countertop 2D + handheld S740).
 */
export function getActiveDirectSerialScanners() {
  return Array.from(activeSerialRegistry.values()).map((entry) => ({
    scannerId: entry.scannerId,
    usbVendorId: entry.usbVendorId ?? null,
    usbProductId: entry.usbProductId ?? null,
    connectedAt: entry.connectedAt,
    lastScanAt: entry.lastScanAt,
    scanCount: entry.scanCount,
    status: entry.status,
  }));
}

async function openSerialScannerPort(port, { onScan, onStatus, onError, baudRate = 9600, scannerId = '' } = {}) {
  const info = typeof port.getInfo === 'function' ? (port.getInfo() || {}) : {};
  const resolvedScannerId = String(
    scannerId
    || (info.usbVendorId ? `serial-${info.usbVendorId}-${info.usbProductId || 0}-${activeSerialRegistry.size + 1}` : `serial-${activeSerialRegistry.size + 1}`)
  );
  if (!port.readable) {
    await port.open({ baudRate });
  }
  const regEntry = {
    scannerId: resolvedScannerId,
    port,
    usbVendorId: info.usbVendorId ?? null,
    usbProductId: info.usbProductId ?? null,
    connectedAt: Date.now(),
    lastScanAt: null,
    scanCount: 0,
    status: 'connected',
  };
  activeSerialRegistry.set(resolvedScannerId, regEntry);
  if (typeof window !== 'undefined') {
    try { window.localStorage?.setItem(DIRECT_SCANNER_PREF_KEY, 'true'); } catch { /* ignore */ }
  }
  if (typeof onStatus === 'function') onStatus('connected');
  emitScannerHealth({ scannerId: resolvedScannerId, source: 'direct_serial', status: 'connected' });

  let closed = false;
  let reader = null;
  let buffer = '';
  let aamvaBuffer = '';
  let aamvaTimer = null;

  const emitLine = (rawLine, { preserveNewlines = false } = {}) => {
    const cleaned = preserveNewlines
      ? String(rawLine || '').trim()
      : String(rawLine || '').replace(/[\r\n]+/g, '').trim();
    if (cleaned.length < DEFAULT_MIN_SCAN_LENGTH) return;
    const parsed = classifyHardwareScan(cleaned);
    if (!parsed || parsed.kind === 'unknown') return;
    regEntry.lastScanAt = Date.now();
    regEntry.scanCount += 1;
    const payload = {
      ...parsed,
      source: 'direct_serial',
      scannerId: resolvedScannerId,
      stats: { charCount: cleaned.length, avgInterKeyMs: 0, durationMs: 0, endedWithEnter: true },
    };
    if (typeof onScan === 'function') {
      onScan(payload);
    } else if (typeof window !== 'undefined') {
      document.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: payload, cancelable: true, bubbles: true })); // see CommanderPowerHost
    }
    emitScannerHealth({ scannerId: resolvedScannerId, source: 'direct_serial', status: 'active', lastScanAt: regEntry.lastScanAt });
  };

  const flushAamva = () => {
    if (aamvaTimer) {
      clearTimeout(aamvaTimer);
      aamvaTimer = null;
    }
    if (aamvaBuffer.trim()) {
      const payload = aamvaBuffer;
      aamvaBuffer = '';
      emitLine(payload, { preserveNewlines: true });
    }
  };

  const pump = async () => {
    try {
      const decoder = new TextDecoderStream();
      const readableClosed = port.readable.pipeTo(decoder.writable).catch(() => {});
      reader = decoder.readable.getReader();
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        buffer += value;
        if (aamvaBuffer || /ANSI\s*\d{6}|^@[\r\n]/i.test(buffer)) {
          aamvaBuffer += buffer;
          buffer = '';
          if (aamvaTimer) clearTimeout(aamvaTimer);
          aamvaTimer = setTimeout(flushAamva, DEFAULT_AAMVA_IDLE_FLUSH_MS);
          continue;
        }
        const parts = buffer.split(/[\r\n]+/);
        buffer = parts.pop() || '';
        for (const line of parts) emitLine(line);
      }
      flushAamva();
      if (buffer.trim()) emitLine(buffer);
      await readableClosed;
    } catch (err) {
      if (!closed && typeof onError === 'function') onError(err);
    } finally {
      if (aamvaTimer) clearTimeout(aamvaTimer);
      activeSerialRegistry.delete(resolvedScannerId);
      if (typeof onStatus === 'function') onStatus('disconnected');
      emitScannerHealth({ scannerId: resolvedScannerId, source: 'direct_serial', status: 'disconnected' });
    }
  };

  pump();

  return async ({ rememberDisabled = false } = {}) => {
    closed = true;
    activeSerialRegistry.delete(resolvedScannerId);
    if (rememberDisabled && typeof window !== 'undefined') {
      try { window.localStorage?.setItem(DIRECT_SCANNER_PREF_KEY, 'false'); } catch { /* ignore */ }
    }
    try { await reader?.cancel(); } catch { /* ignore */ }
    try { reader?.releaseLock?.(); } catch { /* ignore */ }
    try { await port.close(); } catch { /* ignore */ }
    if (typeof onStatus === 'function') onStatus('disconnected');
    emitScannerHealth({ scannerId: resolvedScannerId, source: 'direct_serial', status: 'disconnected' });
  };
}

/**
 * Optional Direct Serial Companion Mode (Chromium/Electron):
 * Reads newline-delimited barcode/QR payloads from a paired serial scanner port
 * and dispatches HARDWARE_SCAN_EVENT completely decoupled from keyboard focus,
 * even while staff are actively typing inside an input field.
 *
 * Returns an async disconnect() handle.
 */
export async function connectDirectSerialScanner({ onScan, onStatus, onError, baudRate = 9600, scannerId = '' } = {}) {
  if (!isDirectHardwareScannerSupported()) {
    throw new Error('Direct Serial Mode Requires Desktop Chrome, Edge, Or Commander Desktop App');
  }
  const port = await navigator.serial.requestPort();
  return openSerialScannerPort(port, { onScan, onStatus, onError, baudRate, scannerId });
}

/**
 * Silently auto-reconnects ALL previously granted Web Serial scanner ports
 * (Dual-Scanner support: countertop 2D + handheld S740 simultaneously).
 * Returns an async disconnectAll() handle if >= 1 port opened, or null otherwise.
 */
export async function autoReconnectDirectSerialScanner({
  onScan,
  onStatus,
  onError,
  baudRate = 9600,
  force = false,
  maxPorts = 2,
} = {}) {
  if (typeof navigator === 'undefined' || !navigator.serial || typeof navigator.serial.getPorts !== 'function') {
    return null;
  }
  if (!force && typeof window !== 'undefined') {
    try {
      const pref = window.localStorage?.getItem(DIRECT_SCANNER_PREF_KEY);
      if (pref === 'false') return null;
    } catch { /* ignore */ }
  }
  try {
    const ports = await navigator.serial.getPorts();
    if (!Array.isArray(ports) || ports.length === 0) return null;
    const candidates = ports.filter((p) => p && !p.readable).slice(0, Math.max(1, maxPorts));
    if (candidates.length === 0) return null;
    const disconnects = [];
    for (let i = 0; i < candidates.length; i += 1) {
      try {
        const disconnect = await openSerialScannerPort(candidates[i], {
          onScan,
          onStatus,
          onError,
          baudRate,
          scannerId: `serial-auto-${i + 1}`,
        });
        disconnects.push(disconnect);
      } catch (err) {
        if (typeof onError === 'function') onError(err);
      }
    }
    if (disconnects.length === 0) return null;
    return async (opts = {}) => {
      await Promise.all(disconnects.map((fn) => fn(opts).catch(() => {})));
    };
  } catch (err) {
    if (typeof onError === 'function') onError(err);
    return null;
  }
}

const HID_USAGE_MAP = Object.freeze({
  0x04: ['a', 'A'], 0x05: ['b', 'B'], 0x06: ['c', 'C'], 0x07: ['d', 'D'],
  0x08: ['e', 'E'], 0x09: ['f', 'F'], 0x0a: ['g', 'G'], 0x0b: ['h', 'H'],
  0x0c: ['i', 'I'], 0x0d: ['j', 'J'], 0x0e: ['k', 'K'], 0x0f: ['l', 'L'],
  0x10: ['m', 'M'], 0x11: ['n', 'N'], 0x12: ['o', 'O'], 0x13: ['p', 'P'],
  0x14: ['q', 'Q'], 0x15: ['r', 'R'], 0x16: ['s', 'S'], 0x17: ['t', 'T'],
  0x18: ['u', 'U'], 0x19: ['v', 'V'], 0x1a: ['w', 'W'], 0x1b: ['x', 'X'],
  0x1c: ['y', 'Y'], 0x1d: ['z', 'Z'],
  0x1e: ['1', '!'], 0x1f: ['2', '@'], 0x20: ['3', '#'], 0x21: ['4', '$'],
  0x22: ['5', '%'], 0x23: ['6', '^'], 0x24: ['7', '&'], 0x25: ['8', '*'],
  0x26: ['9', '('], 0x27: ['0', ')'],
  0x2d: ['-', '_'], 0x2e: ['=', '+'], 0x2f: ['[', '{'], 0x30: [']', '}'],
  0x31: ['\\', '|'], 0x33: [';', ':'], 0x34: ["'", '"'], 0x36: [',', '<'],
  0x37: ['.', '>'], 0x38: ['/', '?'], 0x2c: [' ', ' '],
});

/**
 * Decodes a WebHID `inputreport` byte payload (`DataView`, `Uint8Array`, or `ArrayBuffer`)
 * into `{ text, terminated }` supporting both raw ASCII POS scanner reports and
 * 8-byte USB HID boot-keyboard usage reports.
 */
export function decodeHidScannerBytes(dataSource) {
  if (!dataSource) return { text: '', terminated: false };
  let bytes;
  if (dataSource instanceof DataView) {
    bytes = new Uint8Array(dataSource.buffer, dataSource.byteOffset, dataSource.byteLength);
  } else if (dataSource instanceof Uint8Array) {
    bytes = dataSource;
  } else if (dataSource instanceof ArrayBuffer) {
    bytes = new Uint8Array(dataSource);
  } else if (ArrayBuffer.isView(dataSource)) {
    bytes = new Uint8Array(dataSource.buffer, dataSource.byteOffset, dataSource.byteLength);
  } else {
    return { text: '', terminated: false };
  }
  if (bytes.length === 0) return { text: '', terminated: false };

  // Detect 8-byte HID boot-keyboard report `[modifier, 0x00, key0..key5]`
  const isBootKeyboardReport =
    bytes.length === 8
    && bytes[1] === 0x00
    && (bytes[0] & ~0xff) === 0
    && bytes.subarray(2).every((b) => b === 0 || b === 0x28 || Boolean(HID_USAGE_MAP[b]));
  if (isBootKeyboardReport) {
    const shifted = Boolean(bytes[0] & 0x22);
    let out = '';
    let terminated = false;
    for (let i = 2; i < 8; i += 1) {
      const usage = bytes[i];
      if (usage === 0) continue;
      if (usage === 0x28) {
        terminated = true;
        break;
      }
      const pair = HID_USAGE_MAP[usage];
      if (pair) out += shifted ? pair[1] : pair[0];
    }
    return { text: out, terminated };
  }

  // Raw ASCII / POS HID Barcode & NFC Reader report
  let text = '';
  let terminated = false;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0x00) continue;
    if (b === 0x0d || b === 0x0a) {
      terminated = true;
      continue;
    }
    if (b >= 0x20 && b <= 0x7e) {
      text += String.fromCharCode(b);
    }
  }
  return { text, terminated };
}

/**
 * Direct Zero-Focus-Loss WebSerial / WebHID Hardware Scanner Stream (P3-13).
 *
 * Connects directly to a USB/Bluetooth Serial (`mode: 'serial'`) or USB/POS HID
 * (`mode: 'hid'`) barcode/QR/NFC scanner so scans fire `onScan(payload)` without
 * requiring or stealing DOM input focus.
 */
export async function connectDirectHardwareScanner({
  mode = 'serial',
  onScan,
  onStatus,
  onError,
  baudRate = 9600,
  filters,
  navigatorObj,
  scannerId = '',
} = {}) {
  const nav = navigatorObj || (typeof navigator !== 'undefined' ? navigator : null);
  const normalizedMode = String(mode || 'serial').trim().toLowerCase();

  const deliverDirectScan = (rawLine, source, resolvedScannerId) => {
    const cleaned = String(rawLine || '').replace(/[\r\n]+/g, '').trim();
    if (!cleaned) return;
    const classified = classifyHardwareScan(cleaned);
    const base = classified && classified.kind !== 'unknown'
      ? classified
      : { kind: 'raw_scan', raw: cleaned, code: cleaned, lookupQuery: cleaned };
    const payload = {
      ...base,
      code: base.code || base.raw || cleaned,
      source,
      scannerId: resolvedScannerId,
      stats: { charCount: cleaned.length, avgInterKeyMs: 0, durationMs: 0, endedWithEnter: true },
    };
    if (typeof onScan === 'function') {
      onScan(payload);
    } else if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent(HARDWARE_SCAN_EVENT, { detail: payload, cancelable: true, bubbles: true }));
    }
  };

  if (normalizedMode === 'hid') {
    if (!nav?.hid || typeof nav.hid.requestDevice !== 'function') {
      throw new Error('Direct WebHID Scanner Mode Requires A Browser With WebHID Support');
    }
    const selected = await nav.hid.requestDevice({ filters: Array.isArray(filters) ? filters : [] });
    const device = Array.isArray(selected) ? selected[0] : selected;
    if (!device) {
      throw new Error('No WebHID Scanner Device Selected');
    }
    if (!device.opened && typeof device.open === 'function') {
      await device.open();
    }
    const resolvedId = String(scannerId || device.productName || 'hid-scanner-1');
    if (typeof onStatus === 'function') onStatus('connected');

    let hidBuffer = '';
    let flushTimer = null;
    const clearHidTimer = () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };
    const flushHidBuffer = () => {
      clearHidTimer();
      const pending = hidBuffer.trim();
      hidBuffer = '';
      if (pending) {
        deliverDirectScan(pending, 'direct_hid', resolvedId);
      }
    };

    const handleInputReport = (event) => {
      try {
        const { text, terminated } = decodeHidScannerBytes(event?.data);
        if (text) hidBuffer += text;
        if (terminated) {
          flushHidBuffer();
        } else if (hidBuffer.length >= DEFAULT_MIN_SCAN_LENGTH) {
          clearHidTimer();
          flushTimer = setTimeout(flushHidBuffer, 60);
        }
      } catch (err) {
        if (typeof onError === 'function') onError(err);
      }
    };

    device.addEventListener('inputreport', handleInputReport);

    let disconnected = false;
    const disconnect = async () => {
      if (disconnected) return;
      disconnected = true;
      clearHidTimer();
      hidBuffer = '';
      try { device.removeEventListener('inputreport', handleInputReport); } catch { /* ignore */ }
      try {
        if (device.opened !== false && typeof device.close === 'function') {
          await device.close();
        }
      } catch { /* ignore */ }
      if (typeof onStatus === 'function') onStatus('disconnected');
    };

    return { mode: 'hid', scannerId: resolvedId, device, disconnect };
  }

  if (!nav?.serial || typeof nav.serial.requestPort !== 'function') {
    throw new Error('Direct WebSerial Scanner Mode Requires A Browser With WebSerial Support');
  }
  const port = await nav.serial.requestPort(Array.isArray(filters) ? { filters } : undefined);
  if (!port) {
    throw new Error('No WebSerial Scanner Port Selected');
  }
  if (!port.readable && typeof port.open === 'function') {
    await port.open({ baudRate });
  }
  const resolvedId = String(scannerId || 'serial-scanner-1');
  if (typeof onStatus === 'function') onStatus('connected');

  let closed = false;
  let serialBuffer = '';
  const textDecoder = new TextDecoder('utf-8');
  const reader = port.readable && typeof port.readable.getReader === 'function'
    ? port.readable.getReader()
    : null;

  const pumpPromise = (async () => {
    if (!reader) return;
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value == null) continue;
        const chunkText = typeof value === 'string'
          ? value
          : textDecoder.decode(value, { stream: true });
        if (!chunkText) continue;
        serialBuffer += chunkText;
        const lines = serialBuffer.split(/[\r\n]+/);
        serialBuffer = lines.pop() || '';
        for (const line of lines) {
          if (line.trim()) deliverDirectScan(line, 'direct_serial', resolvedId);
        }
      }
      const tail = serialBuffer + textDecoder.decode();
      serialBuffer = '';
      if (!closed && tail.trim()) {
        deliverDirectScan(tail, 'direct_serial', resolvedId);
      }
    } catch (err) {
      if (!closed && typeof onError === 'function') onError(err);
    }
  })();

  const disconnect = async () => {
    if (closed) return;
    closed = true;
    serialBuffer = '';
    try { await reader?.cancel?.(); } catch { /* ignore */ }
    try { reader?.releaseLock?.(); } catch { /* ignore */ }
    try { await pumpPromise; } catch { /* ignore */ }
    try { await port.close?.(); } catch { /* ignore */ }
    if (typeof onStatus === 'function') onStatus('disconnected');
  };

  return { mode: 'serial', scannerId: resolvedId, port, disconnect };
}

export default {
  HARDWARE_SCAN_EVENT,
  SCANNER_HEALTH_EVENT,
  DIRECT_SCANNER_PREF_KEY,
  DEFAULT_MAX_INTERKEY_MS,
  DEFAULT_MIN_SCAN_LENGTH,
  DEFAULT_MAX_SCAN_LENGTH,
  DEFAULT_IDLE_FLUSH_MS,
  DEFAULT_AAMVA_IDLE_FLUSH_MS,
  DEFAULT_DUPLICATE_WINDOW_MS,
  isMemberCardScan,
  isStaffBadgeScan,
  isBagTagScan,
  buildSeatTransferToken,
  parseSeatTransferToken,
  isSeatTransferScan,
  parseSeatPlaqueScan,
  isSeatPlaqueScan,
  extractCustodyTicketToken,
  isCustodyTicketScan,
  extractSeatReadyPassToken,
  isSeatReadyPassScan,
  isDriverLicenseScan,
  extractReceiptVerifyToken,
  isReceiptVerifyScan,
  extractSatelliteVoucherToken,
  isSatelliteVoucherScan,
  extractBountyEnvelopeToken,
  isBountyEnvelopeScan,
  extractWorldHubProfileRef,
  isWorldHubProfileScan,
  isHardwareWedgeBurstActive,
  resetHardwareWedgeBurstStateForTests,
  normalizeHardwareToken,
  classifyHardwareScan,
  createHardwareWedgeDetector,
  isEditableElement,
  isHardwareWedgeIgnoredTarget,
  attachWindowHardwareWedge,
  isDirectHardwareScannerSupported,
  getActiveDirectSerialScanners,
  connectDirectSerialScanner,
  autoReconnectDirectSerialScanner,
  decodeHidScannerBytes,
  connectDirectHardwareScanner,
};
