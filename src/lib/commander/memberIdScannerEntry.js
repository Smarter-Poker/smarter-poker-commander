/**
 * Member ID entry without a camera (2026-12-22).
 *
 * WHY THIS EXISTS. On a member's page, "Scan / Update ID" opened the shared
 * camera capture and nothing else. On a desk computer with no camera (a Mac
 * Studio with a USB ID scanner) that capture can only say "No Camera Found":
 *   - it told staff to "Use The ID Scanner Field", and the member page had no
 *     such field;
 *   - "Try Again" asked for the same missing camera and drew the same message,
 *     so it looked dead;
 *   - "Enter By Hand" only closed the window, and the member page had no form
 *     behind it.
 * The helpers here decide which window opens, read what a plugged-in scanner
 * types, and build the save for details typed by hand. They are pure so the
 * unit tests can pin each of those three causes.
 */
import { parseAamva, looksLikeAamva } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';
import { normalizeMemberIdType } from './memberIdTypes';
import { computeAgeYears, isIsoDateInPast } from './idSecurityConfig';

export const MEMBER_ID_TYPE_OPTIONS = [
  { value: 'drivers_license', label: "Driver's License" },
  { value: 'state_id', label: 'State ID' },
  { value: 'passport', label: 'Passport' },
  { value: 'id_card', label: 'Passport Card / Travel ID' },
  { value: 'military_id', label: 'Military ID' },
  { value: 'tribal_id', label: 'Tribal ID' },
];

/** A scanner types a whole licence in one burst; this is how long a pause ends it. */
export const SCANNER_BURST_SETTLE_MS = 180;

/**
 * How many cameras (video inputs) this computer has right now.
 * Returns a number, or null when the browser cannot say (old browser, insecure
 * page, enumeration refused). null means "unknown": the caller must still let
 * the camera capture try, never treat unknown as "none".
 */
export async function countVideoInputs(mediaDevices) {
  const md = mediaDevices === undefined
    ? (typeof navigator !== 'undefined' ? navigator.mediaDevices : null)
    : mediaDevices;
  if (!md || typeof md.enumerateDevices !== 'function') return null;
  try {
    const devices = await md.enumerateDevices();
    if (!Array.isArray(devices)) return null;
    return devices.filter((d) => d && d.kind === 'videoinput').length;
  } catch (_err) {
    return null;
  }
}

/** Can this browser open a camera at all (secure page, getUserMedia present)? */
export function cameraCaptureSupported(mediaDevices) {
  const md = mediaDevices === undefined
    ? (typeof navigator !== 'undefined' ? navigator.mediaDevices : null)
    : mediaDevices;
  return Boolean(md && typeof md.getUserMedia === 'function');
}

/**
 * Which window "Scan / Update ID" opens.
 *   'scanner' - the browser is certain there is no camera, or cannot open one
 *               at all: go straight to the plugged-in scanner / by-hand window
 *               instead of a camera capture that can only report a failure.
 *   'camera'  - at least one camera, or a browser that can open one but will
 *               not say how many there are until it is asked.
 */
export function chooseIdEntryMode(videoInputCount, { captureSupported = true } = {}) {
  if (!captureSupported) return 'scanner';
  return videoInputCount === 0 ? 'scanner' : 'camera';
}

const cleanText = (val) => (typeof val === 'string' ? val.trim() : '');
const cleanDate = (val) => {
  const s = cleanText(val).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
};

/** The member-record fields (and the name, for a message) in one scanned ID. */
export function normalizeScannedIdFields(source) {
  const f = source && typeof source === 'object' ? source : {};
  const fields = {};
  const idType = normalizeMemberIdType(cleanText(f.id_type));
  if (idType) fields.id_type = idType;
  const idNumber = cleanText(f.id_number);
  if (idNumber) fields.id_number = idNumber;
  const idState = cleanText(f.id_state).toUpperCase().slice(0, 2);
  if (idState) fields.id_state = idState;
  const idExpiry = cleanDate(f.id_expiry);
  if (idExpiry) fields.id_expiry = idExpiry;
  const dob = cleanDate(f.date_of_birth);
  if (dob) fields.date_of_birth = dob;
  const name = `${cleanText(f.first_name)} ${cleanText(f.last_name)}`.trim();
  return { fields, name };
}

/**
 * Read what a plugged-in ID scanner typed (the licence's PDF417 / magnetic
 * stripe text). Always answers with something the window can show:
 *   { ok: true, fields }                 - details to put in the form
 *   { ok: false, error: 'Readable Text' } - why it was not used
 */
export function readIdScannerPayload(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) {
    return { ok: false, error: 'Nothing Was Received From The ID Scanner. Scan The Barcode On The Back Of The ID.' };
  }
  if (!looksLikeAamva(text)) {
    return { ok: false, error: 'That Scan Was Not An ID Barcode. Scan The Barcode On The Back Of The ID.' };
  }
  const record = parseAamva(text);
  if (!record || !record.ok) {
    return { ok: false, error: 'That Scan Could Not Be Read As An ID. Scan It Again Or Enter The Details By Hand.' };
  }
  const { fields, name } = normalizeScannedIdFields(record.fields);
  if (Object.keys(fields).length === 0) {
    return { ok: false, error: 'That ID Had No Readable Details. Enter The Details By Hand.' };
  }
  return { ok: true, fields, name };
}

/**
 * What is wrong with this ID, as soon as it is read or typed.
 *
 * These are Add Member's rules (pages/api/members/enroll.js), not new ones: a
 * player under the club's minimum age (Settings, 18 or 21) is refused, and an
 * expired ID is refused. Add Member lets an owner or supervisor PIN override
 * the expiry; this window has no override, so here it blocks.
 */
export function checkIdDetails({ id_expiry, date_of_birth } = {}, { minimumAge, todayKey } = {}) {
  const day = todayKey ? [todayKey] : [];
  const problems = [];
  const expiry = cleanDate(id_expiry);
  if (expiry && isIsoDateInPast(expiry, ...day)) {
    problems.push({ code: 'ID_EXPIRED', text: 'This ID Has Expired. An Expired ID Cannot Be Saved.' });
  }
  const dob = cleanDate(date_of_birth);
  const age = dob ? computeAgeYears(dob, ...day) : null;
  // A date in the future is a typing slip, refused with its own words on save.
  if (minimumAge && age !== null && age >= 0 && age < minimumAge) {
    problems.push({
      code: 'UNDER_MINIMUM_AGE',
      text: `This Player Is ${age}. Players Must Be At Least ${minimumAge} At This Club.`,
    });
  }
  return problems;
}

/**
 * Turn the by-hand form into the save for the member record.
 * Only filled-in boxes are sent, so saving never blanks what is already on
 * file. Answers { ok: true, patch } or { ok: false, error }.
 */
export function buildMemberIdDetailsPatch(form, { today = new Date(), minimumAge = null } = {}) {
  const src = form && typeof form === 'object' ? form : {};
  const patch = {};

  const idType = cleanText(src.id_type);
  if (idType) {
    const normalized = normalizeMemberIdType(idType);
    if (!normalized) return { ok: false, error: 'Choose A Valid ID Type.' };
    patch.id_type = normalized;
  }

  const idNumber = cleanText(src.id_number);
  if (idNumber) {
    if (idNumber.length > 64) return { ok: false, error: 'ID Number Is Too Long.' };
    patch.id_number = idNumber;
  }

  const idState = cleanText(src.id_state).toUpperCase();
  if (idState) {
    if (!/^[A-Z]{2,3}$/.test(idState)) return { ok: false, error: 'State Must Be A 2 Letter Code, Such As IL.' };
    patch.id_state = idState;
  }

  const todayKey = today instanceof Date && !Number.isNaN(today.getTime())
    ? `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    : '';

  const rawExpiry = cleanText(src.id_expiry);
  if (rawExpiry) {
    const expiry = cleanDate(rawExpiry);
    if (!expiry) return { ok: false, error: 'Enter The Expiry Date As Month, Day And Year.' };
    if (todayKey && expiry < todayKey) return { ok: false, error: 'This ID Has Expired. An Expired ID Cannot Be Saved.' };
    patch.id_expiry = expiry;
  }

  const rawDob = cleanText(src.date_of_birth);
  if (rawDob) {
    const dob = cleanDate(rawDob);
    if (!dob) return { ok: false, error: 'Enter The Date Of Birth As Month, Day And Year.' };
    if (todayKey && dob >= todayKey) return { ok: false, error: 'Date Of Birth Must Be In The Past.' };
    const tooYoung = checkIdDetails({ date_of_birth: dob }, { minimumAge, todayKey: todayKey || undefined })
      .find((problem) => problem.code === 'UNDER_MINIMUM_AGE');
    if (tooYoung) return { ok: false, error: tooYoung.text };
    patch.date_of_birth = dob;
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: 'Scan The ID Or Fill In At Least One Detail Before Saving.' };
  }
  return { ok: true, patch };
}
