/**
 * Lobby Pre-Fill Pre-Signed Waiver (shared, browser-safe helpers).
 *
 * A player waiting in line can sign the Club Rules & Waiver on their own phone
 * at /commander/prefill. The signature (a small PNG data URL), the waiver
 * version they saw and the server time they signed are kept on the 15-minute
 * single-use `commander_member_prefills` row and deleted with it.
 *
 * When the desk loads the code in Add Member, the signature comes back only to
 * authenticated staff of that club and is treated exactly like a signature
 * drawn on the desk pad or the counter iPad: it is uploaded through
 * /api/members/[id]/id-images after enrollment, with the same audit trail.
 *
 * Server-side byte validation lives in prefillWaiverServer.js.
 */

/** Same cap the counter iPad uses for its signature (deskDisplayMirror MAX_SIGNATURE_DATA_URL). */
export const PREFILL_WAIVER_MAX_DATA_URL = 150000;

/** Shown when the club has written neither waiver text nor house rules (same text as Add Member). */
export const DEFAULT_WAIVER_SUMMARY = 'By Signing Below, The Member Confirms They Meet The Club Minimum Age Requirement, Agrees To Follow All Posted House Rules And Floor Rulings, And Consents To Private Club ID Verification For Membership Compliance.';

export const PREFILL_PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * The waiver text a club shows: its own waiver text, else its house rules,
 * else the default summary. The same order Add Member and the counter iPad use.
 */
export function resolveWaiverText(idSecurity, houseRules) {
  const own = typeof idSecurity?.waiver_text === 'string' ? idSecurity.waiver_text.trim() : '';
  if (own) return own;
  const rules = typeof houseRules === 'string' ? houseRules.trim() : '';
  if (rules) return rules;
  return DEFAULT_WAIVER_SUMMARY;
}

function nameTokens(raw) {
  return String(raw || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019.`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Is the member being added the person who signed? The name typed on the phone
 * must have the same first name and the same whole last name. A middle name or
 * initial may be missing on one side (an ID scan reads "TAYLOR ANN"), but two
 * different ones are two people. Anything unsure is a no: the player just signs
 * again at the desk.
 */
export function prefillSignerMatches(signerName, firstName, lastName) {
  const signer = nameTokens(signerName);
  const first = nameTokens(firstName);
  const last = nameTokens(lastName);
  if (!first.length || !last.length || signer.length <= last.length) return false;
  if (signer.slice(-last.length).join(' ') !== last.join(' ')) return false;
  const signerFirst = signer.slice(0, -last.length);
  if (signerFirst[0] !== first[0]) return false;
  const a = signerFirst.slice(1);
  const b = first.slice(1);
  if (!a.length || !b.length) return true;
  const sameMiddle = (x, y) => x === y || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y));
  return a.length === b.length && a.every((token, i) => sameMiddle(token, b[i]));
}

/** Cheap shape check (no decoding) shared by the phone page and the desk. */
export function isPrefillSignatureShapeOk(dataUrl) {
  return typeof dataUrl === 'string'
    && dataUrl.length > 0
    && dataUrl.length <= PREFILL_WAIVER_MAX_DATA_URL
    && PREFILL_PNG_DATA_URL_RE.test(dataUrl);
}

/**
 * Turn the `waiver` block the staff pre-fill lookup returns into what Add
 * Member keeps in memory for the signature ({ data, contentType }), or null.
 * Returns null unless the player's signed version is the club's current one,
 * so a stale signature can never be carried into an enrollment.
 */
export function prefillWaiverToDeskPayload(waiver, currentVersion) {
  if (!waiver || typeof waiver !== 'object') return null;
  if (waiver.status !== 'signed') return null;
  const signed = String(waiver.version || '').trim();
  const current = String(currentVersion || 'v1').trim() || 'v1';
  if (!signed || signed !== current) return null;
  if (!isPrefillSignatureShapeOk(waiver.signature)) return null;
  return { data: waiver.signature, contentType: 'image/png' };
}
