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

import { parseMrz, looksLikeMrz } from './mrz.mjs';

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
const STATE_NAME_ENTRIES = Object.entries(STATE_NAMES).sort((a, b) => b[0].length - a[0].length);
const NON_HEADER_STATE_LINE_RE = /^(?:[\s|~_\-—–•·.,;:«»"'\\/[\](){}=+*$<>°§]*(?:[1238]|4[ABD]|15)\b|(?:LN|FN|MI|DOB|D0B|OOB|EXP|ISS|DLN?|OLN|ADDR|ADDRESS|SURNAME|FIRST\s+NAME|LAST\s+NAME|GIVEN\s+NAMES|FAMILY\s+NAME)\b|\d+\s+)/i;
const STREET_ADDRESS_LINE_RE = /\b(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|BLVD|BOULEVARD|CT|COURT|LN|LANE|HWY|HIGHWAY|PL|PLACE|WAY|PKWY|PARKWAY|TER|TERRACE|CIR|CIRCLE|TRL|TRAIL|LOOP|SQ|SQUARE|EXPY|FWY|RTE|ROUTE|APT|STE|SUITE|UNIT|BLDG|FLR)\b|\b\d+(?:ST|ND|RD|TH)\b/i;
const CITY_STATE_ZIP_RE = /\b([A-Z]{2,}),?\s+\b([A-Z]{2})\s+(?:\d{5}(?:-\d{4})?|[A-Z]\d[A-Z]\s?\d[A-Z]\d)\b/;
const NON_CITY_WORDS_BEFORE_STATE = new Set([
    'DRIVER', 'DRIVERS', 'LICENSE', 'LICENCE', 'CARD', 'STATE', 'REAL', 'PHOTO',
    'FEDERAL', 'OFFICIAL', 'VALID', 'NUMBER', 'NO', 'DL', 'DLN', 'ID', 'OLN',
]);

/** Trimmed, non-empty lines, original characters kept. */
export function toLines(text) {
    return String(text || '')
        .split(/\r?\n/)
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

const MONTH_ABBR = Object.freeze({
    JAN: 1, JANUARY: 1,
    FEB: 2, FEBRUARY: 2,
    MAR: 3, MARCH: 3,
    APR: 4, APRIL: 4,
    MAY: 5,
    JUN: 6, JUNE: 6,
    JUL: 7, JULY: 7,
    AUG: 8, AUGUST: 8,
    SEP: 9, SEPT: 9, SEPTEMBER: 9,
    OCT: 10, OCTOBER: 10,
    NOV: 11, NOVEMBER: 11,
    DEC: 12, DECEMBER: 12,
});

const MILITARY_ID_HEADER_RE = /\b(?:UNIFORMED\s+SERVICES|DEPARTMENT\s+OF\s+DEFENSE|USID|GENEVA\s+CONVENTIONS|DOD\s+ID(?:\s+NUMBER)?|EDIPI)\b/i;

function formatValidatedIsoDate(year, month, day) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
    if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
        dt.getUTCFullYear() !== year
        || dt.getUTCMonth() !== month - 1
        || dt.getUTCDate() !== day
    ) {
        return null;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * A date printed on a card, as ISO, or null.
 *
 * Supports US `MM/DD/YYYY` (tolerating a space inside OCR day digits),
 * ISO / year-first `YYYY-MM-DD` / `YYYY/MM/DD` / `YYYY.MM.DD`,
 * international & DoD month-name forms (`DD MMM YYYY`, `MMM DD YYYY`,
 * `YYYY MMM DD`, and compact `YYYYMMMDD` such as `2028JAN15`), plus
 * unambiguous `DD/MM/YYYY` when the first token is `13..31` and the second
 * is `1..12`.
 *
 * A two-digit year is refused outright rather than guessed: on a licence the
 * same two digits could be a birth year or an expiry year a century apart,
 * and being wrong about either is worse than being absent.
 */
export function faceDate(value) {
    const text = String(value || '');
    if (!text.trim()) return null;

    // 1. ISO / year-first numeric: YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD
    const isoNum = text.match(/\b((?:19|20|21)\d{2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{1,2})\b/);
    if (isoNum) {
        const parsed = formatValidatedIsoDate(Number(isoNum[1]), Number(isoNum[2]), Number(isoNum[3]));
        if (parsed) return parsed;
    }

    // 2. Compact DoD / military / Canadian YYYYMMMDD (e.g. 2028JAN15)
    const compactYmd = text.match(/\b((?:19|20|21)\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{1,2})\b/i);
    if (compactYmd) {
        const month = MONTH_ABBR[compactYmd[2].toUpperCase()];
        const parsed = formatValidatedIsoDate(Number(compactYmd[1]), month, Number(compactYmd[3]));
        if (parsed) return parsed;
    }

    // 3. Year-first named month: YYYY MMM DD (e.g. 2028 JAN 15)
    const namedYmd = text.match(/\b((?:19|20|21)\d{2})[\s/\-.]+([A-Z]{3,9})[\s/\-.]+(\d{1,2})\b/i);
    if (namedYmd) {
        const month = MONTH_ABBR[namedYmd[2].toUpperCase()];
        if (month) {
            const parsed = formatValidatedIsoDate(Number(namedYmd[1]), month, Number(namedYmd[3]));
            if (parsed) return parsed;
        }
    }

    // 4. Day-first named month: DD MMM YYYY (e.g. 15 JAN 2028)
    const namedDmy = text.match(/\b(\d{1,2})[\s/\-.]+([A-Z]{3,9})[\s/\-.,]+((?:19|20|21)\d{2})\b/i);
    if (namedDmy) {
        const month = MONTH_ABBR[namedDmy[2].toUpperCase()];
        if (month) {
            const parsed = formatValidatedIsoDate(Number(namedDmy[3]), month, Number(namedDmy[1]));
            if (parsed) return parsed;
        }
    }

    // 5. Month-first named month: MMM DD YYYY (e.g. JAN 15 2028 or JAN 15, 2028)
    const namedMdy = text.match(/\b([A-Z]{3,9})[\s/\-.]+(\d{1,2})[\s/\-.,]+((?:19|20|21)\d{2})\b/i);
    if (namedMdy) {
        const month = MONTH_ABBR[namedMdy[1].toUpperCase()];
        if (month) {
            const parsed = formatValidatedIsoDate(Number(namedMdy[3]), month, Number(namedMdy[2]));
            if (parsed) return parsed;
        }
    }

    // 6. Numeric MM/DD/YYYY (US standard) or unambiguous DD/MM/YYYY (first in 13..31, second in 1..12)
    const m = text.match(/\b(\d{1,2})\s*[/\-.]\s*(\d\s?\d|\d)\s*[/\-.]\s*(\d{4})\b/);
    if (!m) return null;
    const first = Number(m[1]);
    const second = Number(m[2].replace(/\s+/g, ''));
    const year = Number(m[3]);
    if (first >= 1 && first <= 12 && second >= 1 && second <= 31) {
        return formatValidatedIsoDate(year, first, second);
    }
    if (first >= 13 && first <= 31 && second >= 1 && second <= 12) {
        return formatValidatedIsoDate(year, second, first);
    }
    return null;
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
                if (!accept || accept(value, i, false)) return { value, line: i, isNextLine: false };
                continue;
            }
            // Some layouts print the label and its value on separate lines.
            if (i + 1 < lines.length) {
                const nextVal = lines[i + 1].trim();
                if (!accept || accept(nextVal, i, true)) return { value: nextVal, line: i + 1, isNextLine: true };
            }
        }
    }
    return null;
}

const DATE_LABEL_GROUPS = [
    { key: 'dob', labels: ['3', 'DOB', 'D0B', 'OOB', 'DATE OF BIRTH', 'BIRTH'] },
    { key: 'exp', labels: ['4B', 'EXP', 'EXPIRES', 'EXPIRATION'] },
    { key: 'iss', labels: ['4A', 'ISS', 'ISSUED', 'ISSUE DATE'] },
];

const ALWAYS_OTHER_DATE_BOUNDARY_PARTS = [
    '4d(?=[\\s:.#]|$|DLN?\\b|ID\\b)',
    '(?:DLN|DL#|ID#|OLN|SEX|HGT|WGT|EYES|HAIR|CLASS|END|RESTR?)(?=[\\s:.#]|$)',
];

function buildDateTruncator(labels) {
    const own = new Set(labels.map((l) => String(l).toUpperCase()));
    const parts = [...ALWAYS_OTHER_DATE_BOUNDARY_PARTS];
    const hasDob = DATE_LABEL_GROUPS[0].labels.some((l) => own.has(l));
    const hasExp = DATE_LABEL_GROUPS[1].labels.some((l) => own.has(l));
    const hasIss = DATE_LABEL_GROUPS[2].labels.some((l) => own.has(l));

    if (!hasDob) {
        parts.push(
            '3(?=\\s+(?:DOB|D0B|OOB|DATE\\s+OF\\s+BIRTH|BIRTH|\\d{1,2}\\s*[/\\-.]\\s*\\d)|:)',
            '(?:DOB|D0B|OOB|DATE\\s+OF\\s+BIRTH|BIRTH)(?=[\\s:.#]|$)',
        );
    }
    if (!hasExp) {
        parts.push(
            '4b(?=[\\s:.#]|$|EXP\\b|EXPIRES\\b|EXPIRATION\\b)',
            '(?:EXPIRES|EXPIRATION|EXP)(?=[\\s:.#]|$)',
        );
    }
    if (!hasIss) {
        parts.push(
            '4a(?=[\\s:.#]|$|ISS\\b|ISSUED\\b|ISSUE\\b)',
            '(?:ISSUE\\s+DATE|ISSUED|ISS)(?=[\\s:.#]|$)',
        );
    }
    const boundaryRe = new RegExp(`(?:^|\\s)(?:${parts.join('|')})`, 'i');
    return (raw) => {
        const str = String(raw || '');
        const match = boundaryRe.exec(str);
        if (!match) return { text: str, truncated: false };
        return { text: str.slice(0, match.index).trim(), truncated: true };
    };
}

function dateFor(lines, labels) {
    // Recognize a number/letter field label joined to its printed value.
    // Keep explicit labels so expiry never steals an issue or birth date.
    lines = lines.map((line) => line.replace(/\b(4[ab])(?=(?:EXP(?:IRES|IRATION)?|ISS(?:UED)?|\d{1,2}\s*[/.-]\s*\d))/gi, '$1 '));
    const truncate = buildDateTruncator(labels);
    for (const label of labels) {
        const found = valueFor(lines, [label], (val, lineIdx, isNextLine) => {
            const { text, truncated } = truncate(val);
            if (faceDate(text)) return true;
            // When the label sat alone on lineIdx, valueFor already stepped onto
            // lines[lineIdx + 1] (isNextLine === true); never skip ahead to lineIdx + 2.
            if (isNextLine || truncated) return false;
            const nextLine = lines[lineIdx + 1];
            if (!nextLine) return false;
            return Boolean(faceDate(truncate(nextLine).text));
        });
        if (!found) continue;
        const onLine = faceDate(truncate(found.value).text);
        if (onLine) return onLine;
        // "4b EXP" with the date wrapped onto the next line.
        if (!found.isNextLine) {
            const next = lines[found.line + 1];
            const wrapped = next ? faceDate(truncate(next).text) : null;
            if (wrapped) return wrapped;
        }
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
    // Prefer the city/state/ZIP address line so street names ("123 CALIFORNIA AVE")
    // and person names ("VIRGINIA", "WASHINGTON") never hijack the issuing state.
    for (const line of upper) {
        const m = line.match(CITY_STATE_ZIP_RE);
        if (m && STATE_CODES.has(m[2]) && !NON_CITY_WORDS_BEFORE_STATE.has(m[1])) {
            return m[2];
        }
    }
    // Fallback to full state/province names printed in the top card header only.
    const headerLines = upper.slice(0, 4);
    for (const line of headerLines) {
        if (NON_HEADER_STATE_LINE_RE.test(line)) continue;
        for (const [name, code] of STATE_NAME_ENTRIES) {
            const re = new RegExp(`\\b${name}\\b`);
            if (re.test(line)) return code;
        }
    }
    // Last-resort bare "ST 12345" line (excluding "ID 12345" licence-number lookalikes).
    for (const line of upper) {
        const withZip = line.match(/,?\s*\b([A-Z]{2})\s+(?:\d{5}(?:-\d{4})?|[A-Z]\d[A-Z]\s?\d[A-Z]\d)\b/);
        if (withZip && STATE_CODES.has(withZip[1]) && !(withZip[1] === 'ID' && /^\s*ID\b/.test(line))) {
            return withZip[1];
        }
    }
    return null;
}

const ID_DATE_STRIP_RE = /\b(?:\d{1,2}\s*[/\-.]\s*(?:\d\s?\d|\d)\s*[/\-.]\s*\d{4}|(?:19|20|21)\d{2}\s*[/\-.]\s*\d{1,2}\s*[/\-.]\s*\d{1,2}|(?:19|20|21)\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{1,2}|(?:19|20|21)\d{2}[\s/\-.]+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[\s/\-.]+\d{1,2}|\d{1,2}[\s/\-.]+(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[\s/\-.,]+(?:19|20|21)\d{2}|(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[\s/\-.]+\d{1,2}[\s/\-.,]+(?:19|20|21)\d{2})\b/gi;
const ID_TRAILING_MARKER_RE = /(?:^|\s)(?:4[ab](?=[\s:.#]|$|EXP\b|ISS\b)|3(?=[\s:.#]|$)|15(?=\s+SEX\b)|9(?=\s+(?:CLASS|END)\b)|12(?=\s+RESTR?\b)|(?:EXP|ISS|DOB|D0B|OOB|CLASS|SEX|HGT|WGT|EYES|END|RESTR?)(?=[\s:.#]|$)).*$/i;
const ILLINOIS_DL_RE = /\b([A-Z]\d{3}[\s-]+\d{4}[\s-]+\d{4})(?![\s-]?\d|[A-Z0-9-])/i;
const SPACED_ALPHA_DL_RE = /\b([A-Z]\d{2,4}(?:[\s-]+\d{1,5}){2,4})(?![A-Z0-9-])/i;
const SPACED_NUM_DL_RE = /\b(\d{2,4}(?:\s+\d{2,4}){1,3})(?![A-Z0-9-])/g;
const GLUED_4D_RE = /(?:^|[\s|~_\-—–•·.,;:«»"'\\/[\](){}=+*$<>°§])4d(?=[A-Z0-9])(.*)$/i;
const ID_LABEL_ONLY_RE = /^(?:(?:4d|DLN?|ID|OLN|LIC(?:EN[CS]E)?|DRIVER'?S?|NO|NUM(?:BER)?)\b[\s:.#\-/]*)+$/i;
const BARE_ID_LABEL_RE = /(?:^|[\s|~_\-—–•·.;:«»"'\\/[\](){}=+*$<>°§])ID\b[\s:.#]*(.*)$/i;
const BARE_ID_DISALLOWED_PREFIX_RE = /(?:STATE|REAL|PHOTO|FEDERAL|OFFICIAL|VALID|DRIVER'?S?|NON-?DRIVER|CARD|,)\s+ID\b/i;

function stripIdNoise(raw) {
    return String(raw || '')
        .replace(ID_TRAILING_MARKER_RE, ' ')
        .replace(ID_DATE_STRIP_RE, ' ');
}

function isDisallowedSpacedNumeric(rawGroup) {
    const normalized = rawGroup.trim().replace(/\s+/g, ' ');
    // Phone numbers: 555 123 4567 or 555 1234
    if (/^\d{3} \d{3} \d{4}$/.test(normalized) || /^\d{3} \d{4}$/.test(normalized)) return true;
    // Dates printed with spaces: MM DD YYYY or YYYY MM DD
    if (/^(?:0?[1-9]|1[0-2]) (?:0?[1-9]|[12]\d|3[01]) (?:19|20)\d{2}$/.test(normalized)) return true;
    if (/^(?:19|20)\d{2} (?:0?[1-9]|1[0-2]) (?:0?[1-9]|[12]\d|3[01])$/.test(normalized)) return true;
    // ZIP+4: 60601 1234
    if (/^\d{5} \d{4}$/.test(normalized)) return true;
    return false;
}

function extractIdToken(raw) {
    const cleaned = stripIdNoise(raw);
    const spacedAlpha = cleaned.match(SPACED_ALPHA_DL_RE);
    if (spacedAlpha) {
        const normalized = spacedAlpha[1].toUpperCase().replace(/[\s-]+/g, '-');
        const alnumLen = normalized.replace(/-/g, '').length;
        if (alnumLen >= 8 && alnumLen <= 20) return normalized;
    }
    const illinois = cleaned.match(ILLINOIS_DL_RE);
    if (illinois) {
        return illinois[1].toUpperCase().replace(/[\s-]+/g, '-');
    }
    for (const m of cleaned.matchAll(SPACED_NUM_DL_RE)) {
        const rawGroup = m[1];
        if (isDisallowedSpacedNumeric(rawGroup)) continue;
        const compact = rawGroup.replace(/\s+/g, '');
        if (compact.length >= 7 && compact.length <= 15) return compact;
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
        if (/^\d{1,4}(?:ST|ND|RD|TH)$/.test(candidate)) continue;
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
 * missing whitespace after "4d", spaced multi-group NY/PA/FL/WI numbers,
 * and OCR lookalikes like "40"), plus a strict Illinois/Midwest
 * LNNN-NNNN-NNNN standalone fallback when red-ink OCR drops the label
 * completely. Arbitrary bare alphanumeric runs (discriminators, audit numbers,
 * ZIPs, dates, phone numbers, street addresses, or DL CLASS/RESTR lines) are
 * never accepted.
 */
function extractDodIdToken(raw) {
    const cleaned = stripIdNoise(raw);
    const direct = cleaned.match(/\b(\d{10})\b/);
    if (direct) return direct[1];
    const grouped = cleaned.match(/\b(\d{3,4}[\s-]+\d{3,4}[\s-]+\d{2,4})\b/);
    if (grouped) {
        const digits = grouped[1].replace(/\D/g, '');
        if (digits.length === 10) return digits;
    }
    return '';
}

export function findIdNumber(lines) {
    // Dedicated 10-digit DoD ID / EDIPI extraction for US Military CAC / USID cards.
    const dodLabels = ['DOD ID NUMBER', 'DOD ID NO', 'DOD ID#', 'DOD ID', 'DODID', 'EDIPI'];
    const dodFound = valueFor(lines, dodLabels, (val) => Boolean(extractDodIdToken(val)));
    if (dodFound) {
        const dodNum = extractDodIdToken(dodFound.value);
        if (dodNum) return dodNum;
    }

    const acceptIdCandidate = (val, lineIdx, isNextLine = false) => {
        if (extractIdToken(val)) return true;
        if (isNextLine) return false;
        // Only fall through to the next line when the remaining text on this
        // line is strictly a continuation of the ID label (e.g. "4d DLN"),
        // never a different sub-field like "DL CLASS D" or "DL RESTR: NONE".
        if (!ID_LABEL_ONLY_RE.test(String(val || '').trim())) return false;
        const nextLine = lines[lineIdx + 1];
        if (!nextLine || STREET_ADDRESS_LINE_RE.test(nextLine)) return false;
        return Boolean(extractIdToken(nextLine));
    };

    const primaryLabels = [
        '4d', 'DLN', 'DL NO', 'DL#', 'DL', 'OLN',
        'LIC NO', 'LICENSE NO', 'LICENCE NO', 'ID NO', 'ID#',
    ];
    const found = valueFor(lines, primaryLabels, acceptIdCandidate);
    if (found) {
        const onLine = extractIdToken(found.value);
        if (onLine) return onLine;
        if (!found.isNextLine) {
            const wrapped = extractIdToken(lines[found.line + 1]);
            if (wrapped) return wrapped;
        }
    }

    // Tolerate missing whitespace right after 4d (e.g. "4dB123-4567-8901").
    for (const line of lines) {
        const m = line.match(GLUED_4D_RE);
        if (!m) continue;
        const glued = extractIdToken(m[1]);
        if (glued) return glued;
    }

    // Careful "ID" label support (e.g. New York "ID 123 456 789"), refusing
    // headings like "STATE ID", "REAL ID", "ID CARD", and "BOISE, ID 83702".
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (BARE_ID_DISALLOWED_PREFIX_RE.test(line)) continue;
        const m = line.match(BARE_ID_LABEL_RE);
        if (!m) continue;
        const rest = m[1].trim();
        if (rest) {
            if (/^(?:CARD|TYPE|ONLY|CLASS|RESTR?)\b/i.test(rest)) continue;
            const onLine = extractIdToken(rest);
            if (onLine) return onLine;
            continue;
        }
        if (i + 1 < lines.length) {
            const nextLine = lines[i + 1];
            if (!STREET_ADDRESS_LINE_RE.test(nextLine)) {
                const wrapped = extractIdToken(nextLine);
                if (wrapped) return wrapped;
            }
        }
    }

    // OCR lookalike "40" for "4d" at line start — reject street addresses
    // (e.g. "40 W 123RD ST", "40 OAK AVE") before extracting any token.
    const acceptLookalike40 = (val, lineIdx, isNextLine = false) => {
        const sourceLine = lines[lineIdx] || '';
        if (STREET_ADDRESS_LINE_RE.test(sourceLine) || STREET_ADDRESS_LINE_RE.test(val)) return false;
        return acceptIdCandidate(val, lineIdx, isNextLine);
    };
    const foundLookalike = valueFor(lines, ['40'], acceptLookalike40);
    if (foundLookalike) {
        const onLine = extractIdToken(foundLookalike.value);
        if (onLine) return onLine;
        if (!foundLookalike.isNextLine) {
            const wrapped = extractIdToken(lines[foundLookalike.line + 1]);
            if (wrapped) return wrapped;
        }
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
    // OCR may glue the printed numbered labels to their values or combine
    // both name rows. Split only an explicitly numbered name line; do not
    // turn arbitrary unlabelled text or an address into an identity.
    lines = lines.flatMap((line) => {
        const numbered = line.match(/^([12])\s*[:.]?\s*([A-Za-z][A-Za-z' -]*?)(?=\s+(?:[12]\s*[:.]?\s*[A-Za-z]|(?:[34]\b|4[abd]\b|DOB\b|EXP\b|ISS\b))|$)(.*)$/i);
        if (!numbered) return [line];
        const rest = numbered[3].trim();
        const other = rest.match(/^([12])\s*[:.]?\s*([A-Za-z][A-Za-z' -]*?)\s*$/);
        return [`${numbered[1]} ${numbered[2].trim()}`, ...(other ? [`${other[1]} ${other[2].trim()}`] : [])];
    });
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
    // Support "NAME: LAST, FIRST [MIDDLE]" on military CAC / USID cards when
    // numbered/split name labels are absent.
    if (!last && !first) {
        const combined = valueFor(lines, ['NAME'], (val) => /,/.test(val) && isPlausibleNameValue(val));
        if (combined) {
            const parts = combined.value.split(',').map((p) => cleanName(p)).filter(Boolean);
            if (parts.length >= 2) {
                last = parts[0];
                const givenParts = parts[1].split(' ').filter(Boolean);
                first = givenParts[0] || '';
                if (!middle && givenParts.length > 1) middle = givenParts.slice(1).join(' ');
            }
        }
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

const ADDRESS_DATE_FRAGMENT_RE = /^(?:[/\-.]\s*\d{1,2}\s*[/\-.]\s*\d{2,4}|\d{1,2}\s*[/\-.]\s*(?:19|20)\d{2})\b/;

function isPlausibleAddressLine(value) {
    const raw = String(value || '').trim();
    if (!raw || ADDRESS_DATE_FRAGMENT_RE.test(raw) || faceDate(raw)) return false;
    return Boolean(cleanAddressLine(raw));
}

function findAddress(lines) {
    const streetRaw = valueFor(lines, ['8', 'ADDR', 'ADDRESS'], isPlausibleAddressLine)?.value || '';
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
    const mrz = parseMrz(text);
    if (mrz.ok) return mrz;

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
    const state = addr.state || findState(lines);

    const upper = lines.map((l) => l.toUpperCase()).join(' ');
    const isMilitaryId = MILITARY_ID_HEADER_RE.test(upper);
    const isIdCard = !isMilitaryId && /\bIDENTIFICATION CARD\b/.test(upper) && !/\bDRIVER'?S? LICENSE\b/.test(upper);
    const resolvedState = isMilitaryId ? 'US' : (state || '');

    const fields = {
        first_name: titleCaseName(first),
        last_name: titleCaseName(last),
        middle_name: titleCaseName(middle),
        date_of_birth: dateOfBirth,
        id_number: idNumber,
        id_state: resolvedState,
        id_expiry: expiry,
        id_type: isMilitaryId ? 'military_id' : (isIdCard ? 'state_id' : 'drivers_license'),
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
    // has not been read, and saying so is the point. Military CAC fronts often
    // omit printed DOB, so accept Name + 10-digit DoD ID on recognized military IDs.
    const ok = Boolean(
        (fields.date_of_birth && (fields.last_name || fields.id_number))
        || (isMilitaryId && fields.id_number && fields.last_name && fields.first_name)
    );

    return {
        ok,
        fields,
        meta: { source: 'face', issueDate: issued, state: resolvedState || null },
        confidence,
        ...(ok ? {} : { reason: 'not-enough-identity' }),
    };
}

/** Does this text look like the face of an ID at all? */
export function looksLikeLicenceFace(text) {
    if (looksLikeMrz(text)) return true;
    const lines = toLines(text);
    if (lines.length < 2) return false;
    const upper = lines.join('\n').toUpperCase();
    if (/\bDRIVER'?S? LICEN[CS]E\b|\bIDENTIFICATION CARD\b|\bDRIVER LICEN[CS]E\b/.test(upper)) return true;
    if (MILITARY_ID_HEADER_RE.test(upper)) return true;
    // Or the AAMVA face labels, which no other document prints together.
    const labels = [/\bDOB\b/, /\bEXP\b/, /\bDLN\b/, /(?:^|\s)4D\b/im, /(?:^|\s)4B\b/im];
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
