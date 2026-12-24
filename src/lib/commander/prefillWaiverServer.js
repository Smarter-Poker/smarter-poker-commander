/**
 * Server-side checks for a lobby pre-fill waiver signature (public endpoint).
 *
 * The pre-fill page is public and unauthenticated, so the signature is held to
 * a stricter rule than the desk upload route: PNG only, at most
 * PREFILL_WAIVER_MAX_DATA_URL characters (the counter iPad's cap), real PNG
 * bytes with a sane image size.
 */
import {
  PREFILL_WAIVER_MAX_DATA_URL,
  PREFILL_PNG_DATA_URL_RE,
  resolveWaiverText,
} from './prefillWaiver';
import { normalizeIdSecurityConfig } from './idSecurityConfig';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const PREFILL_SIGNATURE_MIN_DIM = 40;
export const PREFILL_SIGNATURE_MAX_DIM = 4096;

function fail(code, error) {
  return { ok: false, code, error };
}

/** Validate a player's signature data URL. Returns { ok, value, width, height } or { ok: false, code, error }. */
export function validatePrefillSignature(raw) {
  if (typeof raw !== 'string' || !raw) {
    return fail('WAIVER_SIGNATURE_REQUIRED', 'Your Signature Is Required To Pre-Sign The Waiver');
  }
  if (raw.length > PREFILL_WAIVER_MAX_DATA_URL) {
    return fail('WAIVER_SIGNATURE_TOO_LARGE', 'Signature Image Is Too Large. Clear It And Sign Again.');
  }
  if (!PREFILL_PNG_DATA_URL_RE.test(raw)) {
    return fail('WAIVER_SIGNATURE_INVALID', 'Signature Must Be A PNG Image');
  }
  const body = raw.slice(raw.indexOf(',') + 1);
  if (body.length % 4 === 1) {
    return fail('WAIVER_SIGNATURE_INVALID', 'Signature Image Data Is Invalid');
  }
  let buf;
  try {
    buf = Buffer.from(body, 'base64');
  } catch {
    return fail('WAIVER_SIGNATURE_INVALID', 'Signature Image Data Is Invalid');
  }
  // 8-byte signature + IHDR chunk (length 13, type "IHDR", width, height).
  if (buf.length < 33 || !PNG_MAGIC.every((b, i) => buf[i] === b)) {
    return fail('WAIVER_SIGNATURE_INVALID', 'Signature Image Contents Are Not A PNG');
  }
  if (buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') {
    return fail('WAIVER_SIGNATURE_INVALID', 'Signature Image Contents Are Not A PNG');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (
    width < PREFILL_SIGNATURE_MIN_DIM || height < PREFILL_SIGNATURE_MIN_DIM
    || width > PREFILL_SIGNATURE_MAX_DIM || height > PREFILL_SIGNATURE_MAX_DIM
  ) {
    return fail('WAIVER_SIGNATURE_INVALID', 'Signature Image Size Is Not Allowed');
  }
  return { ok: true, value: raw, width, height };
}

/** The club's current waiver as the public page shows it: { required, version, text }. */
export function publicWaiverFromSettings(settingsRow) {
  const idSecurity = normalizeIdSecurityConfig(settingsRow?.desk_customization?.id_security);
  return {
    required: idSecurity.require_waiver_on_enroll !== false,
    version: idSecurity.waiver_version || 'v1',
    text: resolveWaiverText(idSecurity, settingsRow?.house_rules),
    ownText: idSecurity.waiver_text,
  };
}

/**
 * What the desk gets back for a consumed pre-fill row (staff-authenticated only).
 * - no pre-signed waiver on the row  -> null
 * - club no longer requires a waiver -> { status: 'not_required' } (signature dropped)
 * - version changed since signing    -> { status: 'stale', ... } (signature dropped)
 * - signature unreadable           -> { status: 'unverified', ... } (signature dropped)
 * - otherwise                        -> { status: 'signed', version, signed_at, signature }
 */
export function deskWaiverFromPrefillRow(row, settingsRow) {
  if (!row || row.waiver_accepted !== true || !row.waiver_signature_data) return null;
  if (!row.waiver_version || !row.waiver_signed_at || !row.waiver_signer_name) return null;
  const current = publicWaiverFromSettings(settingsRow);
  const base = {
    version: String(row.waiver_version),
    signer_name: String(row.waiver_signer_name),
    signed_at: row.waiver_signed_at,
    current_version: current.version,
    current_text: current.ownText,
  };
  if (!current.required) return { status: 'not_required', ...base };
  if (base.version !== current.version) return { status: 'stale', ...base };
  const check = validatePrefillSignature(row.waiver_signature_data);
  if (!check.ok) return { status: 'unverified', ...base };
  return { status: 'signed', ...base, signature: check.value };
}
