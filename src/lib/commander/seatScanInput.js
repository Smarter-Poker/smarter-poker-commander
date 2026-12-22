/**
 * What a "scan a player into this seat" window accepts, in one place, for the
 * three table screens (table-tablets, tablet/[n], dealer/[n]).
 *
 * The server decides what a code is. The window's job is to hand every code
 * over unchanged and to show what came back, so a scan is never dropped
 * without a word (owner report 2026-12-22: the + on an open seat "silently
 * fails").
 */
import { classifyHardwareScan } from './hardwareWedge';
import { parseCardPayload } from './nfcReader';

export const TOURNAMENT_SCAN_HINT = 'Scan The Player Card Or The QR Code On The Tournament Receipt';
export const CASH_SCAN_HINT = 'Scan The Player Card';

const TICKET_RE = /^TKT-V1\./i;
const AUTO_SUBMIT_KINDS = new Set(['member_card', 'staff_badge', 'seat_transfer']);

/** The signed code printed on a tournament receipt. Never parse or re-case it. */
export function isTournamentReceiptCode(raw) {
  return TICKET_RE.test(String(raw || '').trim());
}

/** The code to send for typed, camera or NFC text. */
export function seatScanCode(raw) {
  const text = String(raw || '').trim();
  if (isTournamentReceiptCode(text)) return text;
  return parseCardPayload(text) || text;
}

/**
 * The code to send for a hardware-scanner event while a scan window is open.
 * `{ code }` to submit, `{ refusal }` to show, or null for scanner noise.
 */
export function hardwareSeatScan(parsed) {
  if (!parsed || parsed.kind === 'unknown' || parsed.kind === 'scanner_command') return null;
  if (parsed.kind === 'aamva_id' || parsed.kind === 'magstripe') {
    return { refusal: 'That Is An ID Barcode. Scan The QR Code Instead.' };
  }
  const raw = String(parsed.raw || '').trim();
  const code = isTournamentReceiptCode(raw) ? raw : String(parsed.code || raw).trim();
  return code ? { code } : null;
}

/** The code to submit without Enter, for scanners that do not send one. */
export function autoSubmitSeatCode(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  if (isTournamentReceiptCode(trimmed)) return trimmed;
  const parsed = classifyHardwareScan(trimmed);
  return AUTO_SUBMIT_KINDS.has(parsed.kind) ? String(parsed.code || '') : '';
}

/**
 * Put the cursor in the code field with any old text selected, so the next
 * scan replaces it. Skipped on touch-only tablets: focusing there raises the
 * on-screen keyboard over the camera, and a paired scanner is heard by the
 * window without focus.
 */
export function focusScanField(input) {
  if (!input || typeof input.focus !== 'function') return;
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)')?.matches) return;
  } catch { /* no media query support: focus */ }
  input.focus();
  input.select?.();
}

/** A retry that ends the same way must still say it ran. */
export function cameraFailureText(message, isRetry) {
  return isRetry ? `Checked Again. ${message}` : message;
}
