/**
 * AAMVA DL/ID PARSER
 *
 * Turns the raw PDF417 barcode OR AAMVA magnetic-stripe payload on the back of
 * a North American driver's licence or state ID into the fields the member form
 * needs. Serves ALL input paths:
 *   - tablet/phone camera capture decoded in the browser
 *   - keyboard-wedge ID scanner typing into a focused field
 *   - USB Serial ID scanner connected directly via Web Serial (E-Seek M280/M260/M250, etc.)
 *
 * Pure and dependency-free so it can be unit tested against real-world payload
 * shapes without a browser or a camera.
 *
 * FORMAT (AAMVA DL/ID Card Design Standard)
 *   @ LF RS CR "ANSI " <IIN:6> <AAMVA ver:2> <jurisdiction ver:2> <entries:2>
 *   then one 10-char designator per subfile: <type:2><offset:4><length:4>
 *   then the subfiles, each <type:2> followed by LF-separated elements,
 *   terminated by CR. An element is a 3-character code plus its value.
 *
 * MAGNETIC STRIPE (AAMVA DL/ID Track 1 / Track 2 / Track 3)
 *   Track 1: %<ST:2><CITY:<=13>^<LAST>$<FIRST>$<MIDDLE>^<STREET>[^...]?
 *   Track 2: ;<IIN:6><ID#:<=13>=<YYMM expiry><YYYYMMDD dob>[<overflow>]?
 *   Track 3: %<ver:2><postal:11>... (optional)
 *
 * Real scanners and real licences violate this constantly: missing header,
 * CRLF instead of LF, serial STX/ETX framing bytes, a stray prefix from the
 * wedge, offsets that are wrong by the length of the header. So the header
 * path is tried first and a tolerant line scan backs it up, and the two are
 * merged.
 */

// Element codes worth naming. Everything else is still captured, just unmapped.
export const ELEMENTS = {
    DAQ: 'id_number',            // Customer ID / licence number
    DCS: 'family_name',          // Family name
    DAB: 'family_name_legacy',   // Family name (older versions)
    DAC: 'first_name',           // First name
    DCT: 'given_names',          // Given names, first + middle in one field
    DAD: 'middle_name',
    DBB: 'date_of_birth',
    DBA: 'expiry_date',
    DBD: 'issue_date',
    DBC: 'sex',
    DAG: 'street',
    DAH: 'street_2',
    DAI: 'city',
    DAJ: 'jurisdiction',
    DAK: 'postal_code',
    DCG: 'country',
    DCF: 'document_discriminator',
    DAU: 'height',
    DAY: 'eye_color',
    DDE: 'family_name_truncated',
    DDF: 'first_name_truncated',
    DDG: 'middle_name_truncated',
    DAA: 'full_name_legacy',     // AAMVA v1: "LAST,FIRST,MIDDLE"
};

const SUBFILE_TYPES = /^(DL|ID|EN|DD|Z[A-Z])/;

// Valid US states, DC, US territories, and Canadian provinces/territories for
// distinguishing AAMVA Track 1 ("%CA...") from payment cards ("%B4111...").
const AAMVA_JURISDICTIONS = new Set([
    'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
    'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
    'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
    'VA', 'WA', 'WV', 'WI', 'WY', 'DC', 'PR', 'VI', 'GU', 'AS', 'MP',
    'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT',
]);

/** Strip serial protocol control bytes (STX/ETX/EOT/ACK/NAK/NUL) while preserving CR/LF/FS/GS/RS. */
function stripSerialControlChars(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1B\x1F\x7F]/g, '');
}

/** Locate either the modern "ANSI " or legacy "AAMVA" file-type marker. */
function findHeaderMarker(str) {
    if (typeof str !== 'string') return null;
    const ansi = str.indexOf('ANSI ');
    const aamva = str.indexOf('AAMVA');
    if (ansi >= 0 && (aamva < 0 || ansi <= aamva)) return { index: ansi, length: 5 };
    if (aamva >= 0) return { index: aamva, length: 5 };
    return null;
}

/** Everything a scanner might prepend, plus the compliance indicator itself. */
function trimToPayload(raw) {
    if (typeof raw !== 'string') return '';
    const clean = stripSerialControlChars(raw);
    const marker = findHeaderMarker(clean);
    if (marker) {
        // Look back up to 24 chars before the header marker for the "@"
        // compliance indicator, even when HRI control tokens (<LF><RS><CR>)
        // or a serial status prefix precede it.
        const searchFrom = Math.max(0, marker.index - 24);
        const at = clean.indexOf('@', searchFrom);
        if (at >= 0 && at < marker.index) return clean.slice(at);
        return clean.slice(marker.index);
    }
    const at = clean.indexOf('@');
    // A wedge sometimes drops the leading @; only trim when it is plausibly the
    // real start of the record, not a stray character inside an address.
    if (at >= 0 && at < 16) return clean.slice(at);
    return clean;
}

function splitLines(payload) {
    const normalized = payload
        .replace(/<LF>/gi, '\n')
        .replace(/<CR>/gi, '\r')
        .replace(/<RS>/gi, '\x1e')
        .replace(/<GS>/gi, '\x1d')
        .replace(/<FS>/gi, '\x1c');
    return normalized
        .split(/[\r\n\x1e\x1d\x1c]+/)
        .map((line) => line.trim())
        .filter(Boolean);
}

/**
 * Read the fixed-width header. Returns null when it is absent or malformed,
 * which is common enough that it must not be an error.
 */
export function parseHeader(payload) {
    const marker = findHeaderMarker(payload);
    if (!marker) return null;
    const after = payload.slice(marker.index + marker.length).replace(/^ +/, '');
    const m = after.match(/^(\d{6})(\d{2})(\d{2})?(\d{2})?/);
    if (!m) return null;

    const iin = m[1];
    const version = parseInt(m[2], 10);
    // Jurisdiction version and entry count only exist from version 2 onward.
    const jurisdictionVersion = version >= 2 && m[3] ? parseInt(m[3], 10) : null;
    const entries = version >= 2 && m[4] ? parseInt(m[4], 10) : (m[3] ? parseInt(m[3], 10) : 1);

    return { iin, version, jurisdictionVersion, entries, headerIndex: marker.index };
}

/**
 * Collect every 3-character element code and its value.
 *
 * Values may legitimately contain letters, so elements are only ever read at
 * the start of a separator-delimited line. A line that opens with a subfile
 * designator ("DL", "ID", "ZV") has it stripped first, because the designator
 * and the first element share a line with no separator between them.
 */
export function parseElements(raw) {
    const payload = trimToPayload(raw);
    const out = {};

    for (let line of splitLines(payload)) {
        // Drop the header, which sits on the same line as the first subfile.
        const marker = findHeaderMarker(line);
        if (marker) {
            // Header is "ANSI " or "AAMVA", then fixed-width digits (IIN,
            // version, jurisdiction version, entries), then repeating 10-char
            // subfile designators ("<TT><8 digits>"), then the first subfile
            // prefix + element code (e.g. "DLDAQ..." or "IDDAQ..."). Strip
            // digits and designators cleanly without letting "D[A-Z]{2}" match
            // the trailing "D" of an "ID" subfile prefix.
            let rest = line.slice(marker.index + marker.length);
            rest = rest.replace(/^\s*\d+/, '');
            rest = rest.replace(/^(?:\s*[A-Z]{2}\d{8})+/, '').trim();
            line = rest;
        }
        if (!line) continue;

        // Strip a leading subfile designator when a real element follows it.
        if (SUBFILE_TYPES.test(line) && /^[A-Z]{2}[A-Z]{3}/.test(line)) {
            line = line.slice(2);
        }

        const m = line.match(/^([A-Z]{3})(.*)$/);
        if (!m) continue;
        const code = m[1];
        const value = m[2].trim();
        // First occurrence wins: the DL subfile precedes jurisdiction subfiles,
        // which reuse some codes for their own purposes.
        if (!(code in out)) out[code] = value;
    }

    return out;
}

/**
 * AAMVA dates are MMDDCCYY in the United States and CCYYMMDD in Canada, and
 * the payload does not always say which country it is. Both readings are
 * tested and the plausible one wins; ambiguity is resolved by the country code
 * when present.
 */
export function parseAamvaDate(value, country) {
    if (!value) return null;
    const digits = String(value).replace(/\D/g, '');
    if (digits.length !== 8) return null;

    const asUs = { m: digits.slice(0, 2), d: digits.slice(2, 4), y: digits.slice(4, 8) };
    const asCa = { y: digits.slice(0, 4), m: digits.slice(4, 6), d: digits.slice(6, 8) };

    const plausible = (p) => {
        const y = +p.y;
        const m = +p.m;
        const d = +p.d;
        if (m < 1 || m > 12 || d < 1 || d > 31) return false;
        if (y < 1900 || y > 2100) return false;
        return true;
    };

    const usOk = plausible(asUs);
    const caOk = plausible(asCa);

    let chosen = null;
    if (country === 'CAN') chosen = caOk ? asCa : (usOk ? asUs : null);
    else if (country === 'USA') chosen = usOk ? asUs : (caOk ? asCa : null);
    else if (usOk && !caOk) chosen = asUs;
    else if (caOk && !usOk) chosen = asCa;
    else if (usOk && caOk) chosen = asUs; // Both readable: the US form is far more common.

    if (!chosen) return null;
    return `${chosen.y}-${chosen.m}-${chosen.d}`;
}

function splitLegacyName(full) {
    if (!full) return {};
    // "LAST,FIRST,MIDDLE" or "LAST$FIRST$MIDDLE"
    const parts = full.split(/[,$]/).map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return {};
    return { last: parts[0], first: parts[1] || '', middle: parts.slice(2).join(' ') };
}

function titleCaseName(value) {
    if (!value) return '';
    // Licences are encoded in upper case. Staff read these on screen and then
    // hand a membership card to a person, so present them as names.
    return value
        .toLowerCase()
        .replace(/(^|[\s'\-.])([a-z])/g, (_all, sep, ch) => sep + ch.toUpperCase());
}

function formatZip(value) {
    if (!value) return '';
    const digits = value.replace(/\s/g, '');
    if (/^\d{9}$/.test(digits)) {
        return digits.slice(5) === '0000' ? digits.slice(0, 5) : `${digits.slice(0, 5)}-${digits.slice(5)}`;
    }
    if (/^\d{5}$/.test(digits)) return digits;
    return digits.slice(0, 10);
}

/** Was this value cut short by the issuer? 'T' means truncated. */
function truncated(flag) {
    return flag === 'T';
}

function lastDayOfMonth(year, month) {
    const d = new Date(year, month, 0);
    return String(d.getDate()).padStart(2, '0');
}

function parseMagstripeExpiry(yymm, dobIso) {
    if (!yymm || !/^\d{4}$/.test(yymm)) return null;
    const yy = parseInt(yymm.slice(0, 2), 10);
    const mm = parseInt(yymm.slice(2, 4), 10);
    const year = 2000 + yy;
    // AAMVA Track 2 special month codes:
    //   99 = non-expiring; 77 = expires on holder's birthday; 88 = birthday + 1 day.
    if (mm === 99) return null;
    if ((mm === 77 || mm === 88) && dobIso && /^\d{4}-\d{2}-\d{2}$/.test(dobIso)) {
        const dobMonth = parseInt(dobIso.slice(5, 7), 10);
        const dobDay = parseInt(dobIso.slice(8, 10), 10);
        const base = new Date(Date.UTC(year, dobMonth - 1, dobDay + (mm === 88 ? 1 : 0)));
        if (!Number.isNaN(base.getTime())) {
            const y = base.getUTCFullYear();
            const m = String(base.getUTCMonth() + 1).padStart(2, '0');
            const d = String(base.getUTCDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        }
    }
    if (mm < 1 || mm > 12) return null;
    return `${year}-${String(mm).padStart(2, '0')}-${lastDayOfMonth(year, mm)}`;
}

/**
 * Detect an AAMVA magnetic-stripe swipe (Track 1 "%STCITY^LAST$FIRST^ADDR?"
 * and/or Track 2 ";636.../604...=YYMMYYYYMMDD?"). Payment cards ("%B4111..."
 * or ";4111...") are deliberately rejected.
 */
export function looksLikeAamvaMagstripe(value) {
    if (!value || typeof value !== 'string' || value.length < 18) return false;
    const clean = stripSerialControlChars(value);

    const hasAamvaTrack2 = /;(636|604)\d{3}[0-9A-Za-z]{1,20}=\d{12}/.test(clean);
    if (hasAamvaTrack2) return true;

    const t1 = clean.match(/%([A-Z]{2})([^?%]{6,80})\?/);
    if (t1 && AAMVA_JURISDICTIONS.has(t1[1]) && t1[2].includes('^')) {
        const caretCount = (t1[2].match(/\^/g) || []).length;
        if (caretCount >= 2 || /\$|,/.test(t1[2])) return true;
    }
    return false;
}

/**
 * Parse an AAMVA DL/ID magnetic stripe (Tracks 1, 2, and optional Track 3)
 * into the same field shape `parseAamva` returns for PDF417 barcodes.
 */
export function parseAamvaMagstripe(raw) {
    const empty = { ok: false, fields: {}, meta: {}, raw: {} };
    if (!looksLikeAamvaMagstripe(raw)) {
        return { ...empty, reason: 'not-aamva-magstripe' };
    }
    const clean = stripSerialControlChars(raw);

    let state = '';
    let city = '';
    let last = '';
    let first = '';
    let middle = '';
    let street = '';
    let iin = null;
    let idNumber = '';
    let dob = null;
    let expiry = null;
    let zip = '';
    let sex = null;

    // Track 1: %<ST:2><City:<=13>^<Last>$<First>$<Middle>^<Address>[^...]?
    const t1Match = clean.match(/%([A-Z]{2})([^?%]{6,90})\?/);
    if (t1Match && AAMVA_JURISDICTIONS.has(t1Match[1])) {
        state = t1Match[1];
        const body = t1Match[2];
        const parts = body.split('^');
        if (parts.length >= 2) {
            let cityPart = parts[0];
            let namePart = parts[1];
            let addrPart = parts[2] || '';
            // Per AAMVA spec, when city is 13 chars the "^" delimiter after city is omitted.
            if (cityPart.length > 13 && (cityPart.includes('$') || cityPart.includes(','))) {
                addrPart = parts[1] || '';
                namePart = cityPart.slice(13);
                cityPart = cityPart.slice(0, 13);
            }
            city = cityPart.trim();
            const parsedName = splitLegacyName(namePart);
            last = parsedName.last || '';
            first = parsedName.first || '';
            middle = parsedName.middle || '';
            street = addrPart.replace(/\$/g, ' ').trim();
        }
    }

    // Track 2: ;<IIN:6><DL#:<=13>=<YYMM><YYYYMMDD>[<overflow>]?
    const t2Match = clean.match(/;((?:636|604)\d{3})([0-9A-Za-z]{1,20})=(\d{4})(\d{8})([0-9A-Za-z=]*)\?/);
    if (t2Match) {
        iin = t2Match[1];
        idNumber = t2Match[2].replace(/=+$/, '');
        const overflow = (t2Match[5] || '').replace(/=+$/, '');
        if (idNumber.length === 13 && overflow && /^[0-9A-Za-z]{1,8}$/.test(overflow)) {
            idNumber += overflow;
        }
        dob = parseAamvaDate(t2Match[4], iin.startsWith('604') ? 'CAN' : 'USA');
        expiry = parseMagstripeExpiry(t2Match[3], dob);
    }

    // Track 3 (optional): starts after Track 2 with "%", "#", or "+" + 2-char version + postal code.
    const afterT2 = t2Match ? clean.slice(t2Match.index + t2Match[0].length) : '';
    const t3Match = afterT2.match(/[%#+][0-9A-Za-z]{2}([0-9A-Za-z\s-]{5,11})/);
    if (t3Match) {
        const candidateZip = t3Match[1].trim();
        if (/^\d{5}(?:\d{4})?$/.test(candidateZip.replace(/[\s-]/g, ''))) {
            zip = formatZip(candidateZip.replace(/-/g, ''));
        }
    }

    if (!last && !first && !idNumber) {
        return { ...empty, reason: 'not-aamva-magstripe' };
    }

    const fields = {
        first_name: titleCaseName(first),
        last_name: titleCaseName(last),
        middle_name: titleCaseName(middle),
        date_of_birth: dob,
        id_number: idNumber,
        id_state: state,
        id_expiry: expiry,
        id_type: 'drivers_license',
        address_street: titleCaseName(street),
        address_city: titleCaseName(city),
        address_state: state,
        address_zip: zip,
    };

    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) delete fields[key];
    }

    const meta = {
        aamvaVersion: null,
        iin,
        country: iin && iin.startsWith('604') ? 'CAN' : (state ? 'USA' : null),
        issueDate: null,
        sex,
        truncatedNames: [],
        documentDiscriminator: null,
        format: 'magstripe',
    };

    return { ok: true, fields, meta, raw: { track1: Boolean(t1Match), track2: Boolean(t2Match) } };
}

const DOD_CAC_EPOCH_MS = Date.UTC(1000, 0, 1);
const MS_PER_DAY = 86400000;

function normalizeDodCacPayload(raw) {
    if (typeof raw !== 'string') return null;
    const clean = stripSerialControlChars(raw).replace(/^[\r\n]+|[\r\n]+$/g, '');
    if (clean.length !== 88 && clean.length !== 89) return null;
    if (/[\r\n]/.test(clean) || clean.includes('ANSI ') || clean.includes('AAMVA') || clean.includes('<<')) {
        return null;
    }
    if (!/^[\x20-\x7E]+$/.test(clean)) return null;
    const ver = clean[0];
    if (ver === '1') return clean.length === 88 ? clean : null;
    if (ver === 'N') return clean.length === 89 ? clean : `${clean} `;
    return null;
}

function decodeDodCacDate(token, preferredRadix = null) {
    const raw = String(token || '').trim().toUpperCase();
    if (!raw || raw === '0000') return { iso: null, empty: true, radix: null };
    if (!/^[0-9A-Z]{4}$/.test(raw)) return { iso: null, empty: false, radix: null };

    const radices = preferredRadix === 36 ? [36, 32] : [32, 36];
    for (const radix of radices) {
        if (radix === 32 && /[^0-9A-V]/.test(raw)) continue;
        const days = parseInt(raw, radix);
        if (!Number.isFinite(days) || days <= 0) continue;
        const dt = new Date(DOD_CAC_EPOCH_MS + days * MS_PER_DAY);
        if (Number.isNaN(dt.getTime())) continue;
        const y = dt.getUTCFullYear();
        if (y >= 1900 && y <= 2100) {
            const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
            const d = String(dt.getUTCDate()).padStart(2, '0');
            return { iso: `${y}-${m}-${d}`, empty: false, radix };
        }
    }
    return { iso: null, empty: false, radix: null };
}

function decodeDodCacEdipi(token, preferredRadix = 32) {
    const raw = String(token || '').trim().toUpperCase();
    if (!/^[0-9A-Z]{1,7}$/.test(raw)) return null;
    const radix = /[^0-9A-V]/.test(raw) ? 36 : (preferredRadix === 36 ? 36 : 32);
    const num = parseInt(raw, radix);
    if (!Number.isFinite(num) || num <= 0 || num > 9999999999) return null;
    return String(num).padStart(10, '0');
}

/**
 * Parse a DoD Common Access Card (CAC) PDF417 compact fixed-width barcode
 * (Version 1 = 88 chars, Version N = 89 chars with middle initial).
 *
 * Decodes Base32/Base36 EDIPI (10-digit DoD ID), cardholder name, DOB, and
 * Issue/Expiry days since 1000-01-01 into the same field shape as parseAamva.
 */
export function parseDodCac(raw) {
    const empty = { ok: false, fields: {}, meta: {}, raw: {} };
    const payload = normalizeDodCacPayload(raw);
    if (!payload) return { ...empty, reason: 'not-dod-cac' };

    const version = payload[0];
    const pdiType = payload[7];
    if (!/^[A-Z0-9 ]$/.test(pdiType)) return { ...empty, reason: 'not-dod-cac' };

    const edipiRaw = payload.slice(8, 15);
    const firstRaw = payload.slice(15, 35).trim();
    const lastRaw = payload.slice(35, 61).trim();
    const dobRaw = payload.slice(61, 65);
    const category = payload.slice(65, 66).trim();
    const branch = payload.slice(66, 67).trim();
    const entitlement = payload.slice(67, 69).trim();
    const rank = payload.slice(69, 75).trim();
    const payPlan = payload.slice(75, 77).trim();
    const payGrade = payload.slice(77, 79).trim();
    const issueRaw = payload.slice(79, 83);
    const expiryRaw = payload.slice(83, 87);
    const cardInstance = payload.slice(87, 88).trim();
    const middleRaw = version === 'N' ? payload.slice(88, 89).trim() : '';

    if (!lastRaw || !/^[A-Za-z][A-Za-z' -]*$/.test(lastRaw)) {
        return { ...empty, reason: 'not-dod-cac' };
    }
    if (firstRaw && !/^[A-Za-z][A-Za-z' -]*$/.test(firstRaw)) {
        return { ...empty, reason: 'not-dod-cac' };
    }
    if (middleRaw && !/^[A-Za-z]$/.test(middleRaw)) {
        return { ...empty, reason: 'not-dod-cac' };
    }

    const dobRes = decodeDodCacDate(dobRaw);
    if (!dobRes.iso) return { ...empty, reason: 'not-dod-cac' };

    const issueRes = decodeDodCacDate(issueRaw, dobRes.radix);
    if (!issueRes.empty && !issueRes.iso) return { ...empty, reason: 'not-dod-cac' };

    const expiryRes = decodeDodCacDate(expiryRaw, dobRes.radix);
    if (!expiryRes.empty && !expiryRes.iso) return { ...empty, reason: 'not-dod-cac' };

    const idNumber = decodeDodCacEdipi(edipiRaw, dobRes.radix);
    if (!idNumber) return { ...empty, reason: 'not-dod-cac' };

    const fields = {
        id_type: 'military_id',
        id_number: idNumber,
        first_name: titleCaseName(firstRaw),
        last_name: titleCaseName(lastRaw),
        middle_name: middleRaw ? middleRaw.toUpperCase() : '',
        date_of_birth: dobRes.iso,
        id_expiry: expiryRes.iso,
        id_state: 'US',
    };

    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) delete fields[key];
    }

    const meta = {
        source: 'dod_cac',
        format: 'CAC',
        version,
        encoding: dobRes.radix === 36 ? 'base36' : 'base32',
        issueDate: issueRes.iso,
        personnelCategory: category || null,
        branchCode: branch || null,
        entitlementType: entitlement || null,
        rank: rank || null,
        payPlan: payPlan || null,
        payGrade: payGrade || null,
        cardInstance: cardInstance || null,
    };

    return {
        ok: true,
        fields,
        meta,
        raw: {
            version,
            edipi: idNumber,
            firstName: firstRaw,
            lastName: lastRaw,
            middleInitial: middleRaw,
            dobRaw,
            issueRaw,
            expiryRaw,
        },
    };
}

/** True when the raw payload is a valid DoD CAC Version 1 (88-char) or Version N (89-char) PDF417 record. */
export function looksLikeDodCac(raw) {
    return parseDodCac(raw).ok;
}

/**
 * Parse a raw barcode or magnetic-stripe payload into the shape the member form consumes.
 *
 * @returns {{ok:boolean, reason?:string, fields:object, meta:object, raw:object}}
 *          `fields` uses the AddMemberModal field names so it can be applied
 *          directly. `ok` is false when the payload is not an AAMVA record.
 */
export function parseAamva(raw) {
    const empty = { ok: false, fields: {}, meta: {}, raw: {} };
    if (!raw || typeof raw !== 'string' || raw.length < 18) {
        return { ...empty, reason: 'empty' };
    }

    const payload = trimToPayload(raw);
    const header = parseHeader(payload);
    const el = parseElements(payload);

    const hasAnyName = el.DCS || el.DAB || el.DAC || el.DCT || el.DAA;
    if (!hasAnyName && !el.DAQ) {
        if (looksLikeAamvaMagstripe(raw)) {
            return parseAamvaMagstripe(raw);
        }
        if (looksLikeDodCac(raw)) {
            return parseDodCac(raw);
        }
        return { ...empty, reason: 'not-aamva' };
    }

    const legacy = splitLegacyName(el.DAA);
    const country = el.DCG || null;

    let first = el.DAC || '';
    let middle = el.DAD || '';
    if (!first && el.DCT) {
        // Given names arrive as one field; the first token is the first name.
        const given = el.DCT.split(/[,\s]+/).filter(Boolean);
        first = given[0] || '';
        if (!middle) middle = given.slice(1).join(' ');
    }
    if (!first) first = legacy.first || '';
    if (!middle) middle = legacy.middle || '';

    const last = el.DCS || el.DAB || legacy.last || '';

    const street = [el.DAG, el.DAH].filter(Boolean).join(' ').trim();
    const isIdCard = /(^|[^A-Z])ID\d{8}/.test(payload) && !/(^|[^A-Z])DL\d{8}/.test(payload);

    const fields = {
        first_name: titleCaseName(first),
        last_name: titleCaseName(last),
        middle_name: titleCaseName(middle),
        date_of_birth: parseAamvaDate(el.DBB, country),
        id_number: el.DAQ || '',
        id_state: (el.DAJ || '').toUpperCase().slice(0, 2),
        id_expiry: parseAamvaDate(el.DBA, country),
        id_type: isIdCard ? 'state_id' : 'drivers_license',
        address_street: titleCaseName(street),
        address_city: titleCaseName(el.DAI || ''),
        address_state: (el.DAJ || '').toUpperCase().slice(0, 2),
        address_zip: formatZip(el.DAK || ''),
    };

    // Drop keys with nothing in them so applying this never blanks a field a
    // member of staff has already typed.
    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) delete fields[key];
    }

    const meta = {
        aamvaVersion: header ? header.version : null,
        iin: header ? header.iin : null,
        country,
        issueDate: parseAamvaDate(el.DBD, country),
        sex: el.DBC === '1' ? 'M' : el.DBC === '2' ? 'F' : null,
        truncatedNames: [
            truncated(el.DDE) ? 'last' : null,
            truncated(el.DDF) ? 'first' : null,
            truncated(el.DDG) ? 'middle' : null,
        ].filter(Boolean),
        documentDiscriminator: el.DCF || null,
    };

    return { ok: true, fields, meta, raw: el };
}

/**
 * Is this string plausibly an AAMVA payload (PDF417 or magnetic stripe) rather
 * than a member QR code, payment card, or somebody typing into the wrong box?
 */
export function looksLikeAamva(value) {
    if (!value || typeof value !== 'string' || value.length < 18) return false;
    const clean = stripSerialControlChars(value);
    if (findHeaderMarker(clean)) return true;
    // A wedge can mangle the header; two or more known element codes at the
    // start of separator-delimited lines is enough.
    const el = parseElements(clean);
    const known = ['DAQ', 'DCS', 'DAC', 'DBB', 'DBA', 'DAJ', 'DAG', 'DAI'];
    if (known.filter((k) => k in el).length >= 2) return true;
    if (looksLikeAamvaMagstripe(clean)) return true;
    return looksLikeDodCac(clean);
}

/**
 * Age in whole years on a given date. Poker rooms need this at the door, and
 * getting it from the barcode is the entire point of scanning one.
 */
export function ageOn(dateOfBirth, on = new Date()) {
    if (!dateOfBirth) return null;
    const dob = new Date(`${dateOfBirth}T00:00:00`);
    if (Number.isNaN(dob.getTime())) return null;
    let age = on.getFullYear() - dob.getFullYear();
    const monthDiff = on.getMonth() - dob.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && on.getDate() < dob.getDate())) age -= 1;
    return age;
}

/** True when the document's expiry date has passed. */
export function isExpired(expiryDate, on = new Date()) {
    if (!expiryDate) return false;
    const exp = new Date(`${expiryDate}T23:59:59`);
    if (Number.isNaN(exp.getTime())) return false;
    return exp.getTime() < on.getTime();
}
