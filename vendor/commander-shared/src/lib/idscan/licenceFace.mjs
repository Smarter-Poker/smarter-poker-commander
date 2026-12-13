/**
 * READING THE FRONT OF THE CARD, WHEN THE BARCODE WILL NOT SCAN.
 *
 * pdf417.mjs reads the barcode on the back, which is the right answer when it
 * works: the payload is exact and AAMVA-encoded. It stops working on a worn
 * card, and a worn card is the normal case at a poker room desk. A licence
 * lives in a wallet for eight years; the laminate scuffs, the barcode is the
 * first thing to go, and the member is standing there.
 *
 * There was no fallback. The desk typed everything.
 *
 * THE FRONT IS ALSO A STANDARD. AAMVA numbers the fields printed on the face
 * of every compliant US licence, and they are the same numbers in every state:
 *
 *   1   family name              4a  issue date
 *   2   given names              4b  expiry date
 *   3   date of birth            4d  licence number
 *   8   address                  15  sex
 *
 * So this is a grammar, not a guess. It reads those labels, and the spelled
 * out ones next to them (DOB, EXP, ISS, DLN) because plenty of cards print
 * both, and returns the SAME field shape parseAamva returns so everything
 * downstream is unchanged.
 *
 * WHAT IT WILL NOT DO. It never invents a field. A value it cannot read is
 * absent, not blank and not a guess, because a wrong date of birth on an ID
 * check is worse in every direction than an empty box the desk fills in. It
 * reports its own confidence so the caller can decide whether to show the
 * fields as read or as suggestions.
 */

/** Two-letter codes, and the state/province/territory names printed across the top of a card. */
const STATE_NAMES = {
    ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA',
    COLORADO: 'CO', CONNECTICUT: 'CT', DELAWARE: 'DE', FLORIDA: 'FL', GEORGIA: 'GA',
    HAWAII: 'HI', IDAHO: 'ID', ILLINOIS: 'IL', INDIANA: 'IN', IOWA: 'IA',
    KANSAS: 'KS', KENTUCKY: 'KY', LOUISIANA: 'LA', MAINE: 'ME', MARYLAND: 'MD',
    MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN', MISSISSIPPI: 'MS', MISSOURI: 'MO',
    MONTANA: 'MT', NEBRASKA: 'NE', NEVADA: 'NV', 'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ',
    'NEW MEXICO': 'NM', 'NEW YORK': 'NY', 'NORTH CAROLINA': 'NC', 'NORTH DAKOTA': 'ND', OHIO: 'OH',
    OKLAHOMA: 'OK', OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI', 'SOUTH CAROLINA': 'SC',
    'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX', UTAH: 'UT', VERMONT: 'VT',
    VIRGINIA: 'VA', WASHINGTON: 'WA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI', WYOMING: 'WY',
    'DISTRICT OF COLUMBIA': 'DC',
    'PUERTO RICO': 'PR', 'US VIRGIN ISLANDS': 'VI', 'VIRGIN ISLANDS': 'VI',
    GUAM: 'GU', 'AMERICAN SAMOA': 'AS', 'NORTHERN MARIANA ISLANDS': 'MP',
    ALBERTA: 'AB', 'BRITISH COLUMBIA': 'BC', MANITOBA: 'MB', 'NEW BRUNSWICK': 'NB',
    'NEWFOUNDLAND AND LABRADOR': 'NL', NEWFOUNDLAND: 'NL', 'NOVA SCOTIA': 'NS',
    'NORTHWEST TERRITORIES': 'NT', NUNAVUT: 'NU', ONTARIO: 'ON',
    'PRINCE EDWARD ISLAND': 'PE', QUEBEC: 'QC', 'QUÉBEC': 'QC',
    SASKATCHEWAN: 'SK', YUKON: 'YT',
};

const STATE_CODES = new Set(Object.values(STATE_NAMES));

/** Trimmed, non-empty lines, original characters kept. */
export function toLines(text) {
    return String(text || '')
        .split(/\r?\n/)
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

/**
 * A date printed on a card, as ISO, or null.
 *
 * US cards print MM/DD/YYYY. A two-digit year is refused outright rather than
 * guessed: on a licence the same two digits could be a birth year or an expiry
 * year a century apart, and being wrong about either is worse than being
 * absent.
 */
export function faceDate(value) {
    const text = String(value || '');
    const m = text.match(/\b(\d{1,2})\s*[/\-.]\s*(\d\s?\d|\d)\s*[/\-.]\s*(\d{4})\b/);
    if (!m) return null;
    const month = Number(m[1]);
    const day = Number(m[2].replace(/\s+/g, ''));
    const year = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    if (year < 1900 || year > 2100) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * The text following a label on the line that carries it.
 *
 * Pure-digit AAMVA labels (1, 2, 3, 8) are anchored to the start of a line
 * (allowing leading non-alphanumeric OCR border specks from the portrait edge)
 * so digits inside addresses or licence numbers never false-match. Alphanumeric
 * labels (4a, 4b, 4d, DOB, EXP, DLN) match at any word boundary so side-by-side
 * layouts like "4b EXP: 08/15/2029  4a ISS: 08/15/2021" both read cleanly.
 */
function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function valueFor(lines, labels, accept = null) {
    for (const label of labels) {
        const pureNumeric = /^\d+$/.test(label);
        const escaped = escapeRegex(label);
        const trailingBoundary = /\w$/.test(label) ? '\\b' : '';
        const pattern = pureNumeric
            ? new RegExp(`^[\\s|~_\\-—–•·.,;:«»"'\\\\/\\[\\](){}=+*$<>°§]*${escaped}\\b[\\s:.#]*(.*)$`, 'i')
            : new RegExp(`\\b${escaped}${trailingBoundary}[\\s:.#]*(.*)$`, 'i');
        for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(pattern);
            if (!m) continue;
            const value = m[1].trim();
            if (value) {
                if (!accept || accept(value, i, false)) return { value, line: i };
                continue;
            }
            // Some layouts print the label and its value on separate lines.
            if (i + 1 < lines.length) {
                const nextVal = lines[i + 1].trim();
                if (!accept || accept(nextVal, i + 1, true)) return { value: nextVal, line: i + 1 };
            }
        }
    }
    return null;
}

function dateFor(lines, labels) {
    for (const label of labels) {
        const found = valueFor(lines, [label], (val, lineIdx) => Boolean(faceDate(val) || faceDate(lines[lineIdx + 1])));
        if (!found) continue;
        const onLine = faceDate(found.value);
        if (onLine) return onLine;
        // "4b EXP" with the date wrapped onto the next line.
        const next = lines[found.line + 1];
        const wrapped = faceDate(next);
        if (wrapped) return wrapped;
    }
    return null;
}

/** "SMITH" -> "Smith", "MARY-JANE" -> "Mary-Jane", "O'BRIEN" -> "O'Brien". */
function titleCaseName(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/(^|[\s'-])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase())
        .trim();
}

/** Letters, spaces, hyphens and apostrophes only: a name, not a label. */
function cleanName(value) {
    const name = String(value || '').replace(/[^A-Za-z' -]/g, ' ').replace(/\s+/g, ' ').trim();
    return name.length >= 2 ? name : '';
}

export function findState(lines) {
    const upper = lines.map((l) => l.toUpperCase());
    for (const [name, code] of Object.entries(STATE_NAMES)) {
        const re = new RegExp(`\\b${name}\\b`);
        if (upper.some((l) => re.test(l))) return code;
    }
    for (const line of upper) {
        const withZip = line.match(/,?\s*\b([A-Z]{2})\s+(?:\d{5}(?:-\d{4})?|[A-Z]\d[A-Z]\s?\d[A-Z]\d)\b/);
        if (withZip && STATE_CODES.has(withZip[1])) return withZip[1];
    }
    return null;
}

const ID_DATE_STRIP_RE = /\b\d{1,2}\s*[/\-.]\s*(?:\d\s?\d|\d)\s*[/\-.]\s*\d{4}\b/g;
const ID_TRAILING_MARKER_RE = /(?:^|\s)(?:4[ab](?=[\s:.#]|$|EXP\b|ISS\b)|3(?=[\s:.#]|$)|(?:EXP|ISS|DOB|D0B|OOB|CLASS|SEX|HGT|WGT|EYES|END|RESTR?)(?=[\s:.#]|$)).*$/i;
const ILLINOIS_DL_RE = /\b([A-Z]\d{3}[\s-]+\d{4}[\s-]+\d{4})(?![A-Z0-9-])/i;
const GLUED_4D_RE = /(?:^|[\s|~_\-—–•·.,;:«»"'\\/[\](){}=+*$<>°§])4d(?=[A-Z0-9])(.*)$/i;

function stripIdNoise(raw) {
    return String(raw || '')
        .replace(ID_TRAILING_MARKER_RE, ' ')
        .replace(ID_DATE_STRIP_RE, ' ');
}

function extractIdToken(raw) {
    const cleaned = stripIdNoise(raw);
    const illinois = cleaned.match(ILLINOIS_DL_RE);
    if (illinois) {
        return illinois[1].toUpperCase().replace(/[\s-]+/g, '-');
    }
    // Five characters minimum. No US licence number is four, and every
    // shorter match is a fragment of something else. Iterate all tokens so a
    // leading word like "LICENSE" in "DL LICENSE 12345678" is skipped instead
    // of aborting the match.
    for (const m of cleaned.matchAll(/\b([A-Z0-9][A-Z0-9-]{4,19})\b/gi)) {
        const candidate = m[1].toUpperCase().replace(/-+$/g, '');
        if (candidate.length < 5) continue;
        if (!/\d/.test(candidate)) continue;
        if (/^(?:19|20)\d{2}$/.test(candidate)) continue;
        if (/^\d{5}(?:-\d{4})?$/.test(candidate)) continue;
        if (/^\d{3}-\d{3}-\d{4}$/.test(candidate) || /^\d{3}-\d{4}$/.test(candidate)) continue;
        if (/^\d{1,2}-\d{1,2}-\d{2,4}$/.test(candidate) || /^\d{4}-\d{1,2}-\d{1,2}$/.test(candidate)) continue;
        return candidate;
    }
    return '';
}

/**
 * The licence number.
 *
 * Reads off AAMVA and state labels (tolerating multi-line wraps like
 * "4d DLN\nB212-1234-5678", inline trailing fields/dates on the same line,
 * missing whitespace after "4d", and OCR lookalikes like "40"), plus a strict
 * Illinois/Midwest LNNN-NNNN-NNNN standalone fallback when red-ink OCR drops
 * the label completely. Arbitrary bare alphanumeric runs (discriminators,
 * audit numbers, ZIPs, dates, phone numbers) are never accepted.
 */
export function findIdNumber(lines) {
    const acceptIdCandidate = (val, lineIdx, isNextLine = false) => {
        if (extractIdToken(val)) return true;
        if (isNextLine) return false;
        if (/\d/.test(stripIdNoise(val))) return false;
        return lineIdx + 1 < lines.length && Boolean(extractIdToken(lines[lineIdx + 1]));
    };

    const primaryLabels = [
        '4d', 'DLN', 'DL NO', 'DL#', 'DL', 'OLN',
        'LIC NO', 'LICENSE NO', 'LICENCE NO', 'ID NO', 'ID#',
    ];
    const found = valueFor(lines, primaryLabels, acceptIdCandidate);
    if (found) {
        const onLine = extractIdToken(found.value);
        if (onLine) return onLine;
        const wrapped = extractIdToken(lines[found.line + 1]);
        if (wrapped) return wrapped;
    }

    // Tolerate missing whitespace right after 4d (e.g. "4dB123-4567-8901").
    for (const line of lines) {
        const m = line.match(GLUED_4D_RE);
        if (!m) continue;
        const glued = extractIdToken(m[1]);
        if (glued) return glued;
    }

    // OCR lookalike "40" for "4d" at line start.
    const foundLookalike = valueFor(lines, ['40'], acceptIdCandidate);
    if (foundLookalike) {
        const onLine = extractIdToken(foundLookalike.value);
        if (onLine) return onLine;
        const wrapped = extractIdToken(lines[foundLookalike.line + 1]);
        if (wrapped) return wrapped;
    }

    // Standalone Illinois / Midwest LNNN-NNNN-NNNN (or spaced) fallback when
    // red-ink OCR drops the "4d DLN" label completely.
    for (const line of lines) {
        const stripped = stripIdNoise(line);
        const standalone = stripped.match(ILLINOIS_DL_RE);
        if (standalone) {
            return standalone[1].toUpperCase().replace(/[\s-]+/g, '-');
        }
    }

    return '';
}

const NON_NAME_LINE_RE = /\b(?:4[ABD]|DOB|EXP|ISS|DLN|SEX|HGT|WGT|CLASS|END|RESTR?|DRIVER'?S?\s+LICEN[CS]E|IDENTIFICATION\s+CARD)\b/i;

function isPlausibleNameValue(value) {
    if (!value || NON_NAME_LINE_RE.test(value) || faceDate(value)) return false;
    const cleaned = cleanName(value);
    if (!cleaned) return false;
    const firstTok = cleaned.split(' ')[0] || '';
    return firstTok.length >= 2;
}

function findNames(lines) {
    let last = cleanName(valueFor(lines, ['1', 'LN', 'FAMILY NAME', 'LAST NAME', 'SURNAME'], isPlausibleNameValue)?.value);
    let first = cleanName(valueFor(lines, ['2', 'FN', 'GIVEN NAMES', 'FIRST NAME'], isPlausibleNameValue)?.value);
    let middle = '';

    // "2 MARY JANE" is a first name and a middle name in one field, which is
    // how the standard defines it.
    if (first.includes(' ')) {
        const parts = first.split(' ');
        first = parts[0];
        middle = parts.slice(1).join(' ');
    }
    if (!middle) middle = cleanName(valueFor(lines, ['MI', 'MIDDLE NAME'], isPlausibleNameValue)?.value);
    return { first, middle, last };
}

function cleanAddressLine(value) {
    const cleaned = String(value || '')
        .replace(/[^A-Za-z0-9#'.,/\- ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned.length >= 4 && /\d/.test(cleaned) && /[A-Za-z]{2,}/.test(cleaned) ? cleaned : '';
}

function findAddress(lines) {
    const streetRaw = valueFor(lines, ['8', 'ADDR', 'ADDRESS'])?.value || '';
    const street = cleanAddressLine(streetRaw);
    let city = '';
    let state = '';
    let zip = '';

    for (const line of lines) {
        const upper = line.toUpperCase();
        const m = upper.match(/(?:^|[^A-Z])([A-Z][A-Z .'-]{1,26}),?\s+([A-Z]{2})\s+(\d{5}(?:-\d{4})?|[A-Z]\d[A-Z]\s?\d[A-Z]\d)\b/);
        if (m && STATE_CODES.has(m[2])) {
            const rawCity = m[1].replace(/^[\s.,'-]+|[\s.,'-]+$/g, '').replace(/\s+/g, ' ');
            if (rawCity.length >= 2) {
                city = rawCity;
                state = m[2];
                zip = m[3].replace(/\s+/g, ' ');
                break;
            }
        }
    }

    return { street, city, state, zip };
}

/**
 * Confidence, 0-100, from what was actually found.
 *
 * The identity fields carry the weight, because a read that produced an
 * address and nothing else is not an identification.
 */
function scoreConfidence(fields) {
    let c = 0;
    if (fields.last_name) c += 22;
    if (fields.first_name) c += 22;
    if (fields.date_of_birth) c += 26;
    if (fields.id_number) c += 18;
    if (fields.id_expiry) c += 8;
    if (fields.id_state) c += 4;
    return Math.min(100, c);
}

/**
 * Read the printed face of a licence or state ID.
 *
 * @param {string} text what the on-device OCR engine produced
 * @returns {{ok: boolean, fields: object, meta: object, confidence: number, reason?: string}}
 *          `fields` is the same shape parseAamva returns, so a caller can
 *          apply either without knowing which one read the card.
 */
export function parseLicenceFace(text) {
    const lines = toLines(text);
    if (lines.length === 0) {
        return { ok: false, fields: {}, meta: { source: 'face' }, confidence: 0, reason: 'empty' };
    }

    const { first, middle, last } = findNames(lines);
    const dateOfBirth = dateFor(lines, ['3', 'DOB', 'D0B', 'OOB', 'DATE OF BIRTH', 'BIRTH']);
    const expiry = dateFor(lines, ['4b', 'EXP', 'EXPIRES', 'EXPIRATION']);
    const issued = dateFor(lines, ['4a', 'ISS', 'ISSUED', 'ISSUE DATE']);
    const idNumber = findIdNumber(lines);
    const addr = findAddress(lines);
    const state = findState(lines) || addr.state;

    const upper = lines.map((l) => l.toUpperCase()).join(' ');
    const isIdCard = /\bIDENTIFICATION CARD\b/.test(upper) && !/\bDRIVER'?S? LICENSE\b/.test(upper);

    const fields = {
        first_name: titleCaseName(first),
        last_name: titleCaseName(last),
        middle_name: titleCaseName(middle),
        date_of_birth: dateOfBirth,
        id_number: idNumber,
        id_state: state || '',
        id_expiry: expiry,
        id_type: isIdCard ? 'state_id' : 'drivers_license',
        address_street: titleCaseName(addr.street),
        address_city: titleCaseName(addr.city),
        address_state: addr.state || '',
        address_zip: addr.zip || '',
    };

    // Same rule parseAamva follows: an empty key is dropped, so applying a
    // read can never blank something a member of staff has already typed.
    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) delete fields[key];
    }

    const confidence = scoreConfidence(fields);
    // Two identity fields at minimum. A card that yielded only an expiry date
    // has not been read, and saying so is the point.
    const ok = Boolean(fields.date_of_birth && (fields.last_name || fields.id_number));

    return {
        ok,
        fields,
        meta: { source: 'face', issueDate: issued, state },
        confidence,
        ...(ok ? {} : { reason: 'not-enough-identity' }),
    };
}

/** Does this text look like the face of an ID at all? */
export function looksLikeLicenceFace(text) {
    const lines = toLines(text);
    if (lines.length < 2) return false;
    const upper = lines.join(' ').toUpperCase();
    if (/\bDRIVER'?S? LICENSE\b|\bIDENTIFICATION CARD\b|\bDRIVER LICENSE\b/.test(upper)) return true;
    // Or the AAMVA face labels, which no other document prints together.
    const labels = [/\bDOB\b/, /\bEXP\b/, /\bDLN\b/, /^\s*4d\b/m, /^\s*4b\b/m];
    return labels.filter((re) => re.test(upper)).length >= 2;
}

export default { parseLicenceFace, looksLikeLicenceFace, faceDate, findState, findIdNumber, toLines };

// ---------------------------------------------------------------------------
// THE SEAM. THIS PACKAGE STAYS DEPENDENCY FREE.
// ---------------------------------------------------------------------------

/**
 * An OCR engine is megabytes. pdf417.mjs already solved this problem: the
 * decoder is REGISTERED by the consumer, so the shared package carries no
 * dependency and the download is paid only by an app that needs it, at the
 * moment it first tries. The same seam, for the same reason.
 *
 * @type {null | ((source:*) => Promise<{text:string, confidence?:number}>)}
 */
let faceReader = null;
let faceLoader = null;
let faceLoading = null;

/**
 * Register something that turns an image into text.
 *
 * @param {Function} fn        read(source) -> {text, confidence?}
 * @param {object}   [options]
 * @param {boolean}  [options.lazy] when true, `fn` is a LOADER called once on
 *                   the first attempt and expected to resolve to the reader.
 */
export function registerFaceReader(fn, options = {}) {
    if (typeof fn !== 'function') { faceReader = null; faceLoader = null; faceLoading = null; return; }
    if (options.lazy) { faceLoader = fn; faceReader = null; faceLoading = null; return; }
    faceReader = fn;
    faceLoader = null;
    faceLoading = null;
}

/** Is there anything to read WITH? Registered counts, loaded or not. */
export function hasFaceReader() {
    return Boolean(faceReader || faceLoader);
}

/** Test seam: forget any registration. */
export function resetFaceReaderForTests() {
    faceReader = null;
    faceLoader = null;
    faceLoading = null;
}

async function readerOrNull() {
    if (faceReader) return faceReader;
    if (!faceLoader) return null;
    if (!faceLoading) {
        faceLoading = Promise.resolve()
            .then(() => faceLoader())
            .then((loaded) => {
                faceReader = typeof loaded === 'function' ? loaded : null;
                return faceReader;
            })
            .catch(() => {
                // A failed load must not poison every later attempt: the next
                // card gets a fresh try.
                faceLoading = null;
                return null;
            });
    }
    return faceLoading;
}

/**
 * Read the printed face of a card from an IMAGE.
 *
 * This is what the capture flow calls when the barcode would not scan.
 *
 * @param {*} source anything the registered reader accepts (a canvas, a blob)
 * @returns {Promise<{ok:boolean, fields:object, meta:object, confidence:number, reason?:string}>}
 */
export async function readLicenceFace(source, options = undefined) {
    const empty = { ok: false, fields: {}, meta: { source: 'face' }, confidence: 0 };
    if (!source) return { ...empty, reason: 'no-image' };

    const read = await readerOrNull();
    // No engine registered is not a failure to read; it is nothing to read
    // with, and the difference decides whether anybody should be paged.
    if (!read) return { ...empty, reason: 'no-reader' };

    let text = '';
    let engineConfidence = null;
    try {
        const out = options !== undefined ? await read(source, options) : await read(source);
        text = String((out && out.text) || '');
        engineConfidence = Number.isFinite(out && out.confidence) ? out.confidence : null;
    } catch (err) {
        return { ...empty, reason: 'reader-failed', error: err };
    }

    if (!text.trim()) return { ...empty, reason: 'no-text' };

    const parsed = parseLicenceFace(text);
    return { ...parsed, meta: { ...parsed.meta, engineConfidence } };
}
