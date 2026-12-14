/**
 * ICAO DOC 9303 MACHINE READABLE ZONE (MRZ) PARSER
 *
 * Parses TD3 passports (2 lines x 44 chars), TD2 travel/national IDs
 * (2 lines x 36 chars), and TD1 travel IDs / passport cards (3 lines x 30 chars)
 * from OCR or MRZ-reader text with full weighted mod-10 check-digit verification
 * ([7, 3, 1], 0-9=0..9, A-Z=10..35, '<'=0).
 *
 * Tolerates common OCR confusables (O->0, I/L->1, S->5, B->8, Z->2) ONLY in
 * check-digit-validated numeric positions, and rejects any candidate whose
 * required check digits cannot be verified.
 *
 * Pure ESM and zero dependencies.
 */

const WEIGHTS = [7, 3, 1];
const NUMERIC_OCR_CONFUSABLES = Object.freeze({
    O: '0',
    I: '1',
    L: '1',
    S: '5',
    B: '8',
    Z: '2',
});
const ALPHA_OCR_CONFUSABLES = Object.freeze({
    0: 'O',
    1: 'I',
    2: 'Z',
    5: 'S',
    8: 'B',
});
const BIDIRECTIONAL_DOC_CONFUSABLES = Object.freeze({
    O: ['0'],
    I: ['1'],
    L: ['1'],
    S: ['5'],
    B: ['8'],
    Z: ['2'],
    0: ['O'],
    1: ['I', 'L'],
    2: ['Z'],
    5: ['S'],
    8: ['B'],
});

/** Value of a single ICAO 9303 MRZ character, or -1 if invalid. */
function mrzCharValue(ch) {
    if (ch === '<') return 0;
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) return code - 48; // '0'-'9'
    if (code >= 65 && code <= 90) return code - 55; // 'A'-'Z' -> 10..35
    return -1;
}

/**
 * Compute the ICAO 9303 weighted mod-10 check digit for an MRZ field.
 * Returns -1 if any character is outside [A-Z0-9<].
 *
 * @param {string} str
 * @returns {number} 0..9, or -1 if invalid
 */
export function computeMrzCheckDigit(str) {
    if (typeof str !== 'string') return -1;
    let sum = 0;
    for (let i = 0; i < str.length; i += 1) {
        const val = mrzCharValue(str[i]);
        if (val < 0) return -1;
        sum += val * WEIGHTS[i % 3];
    }
    return sum % 10;
}

/** Normalize OCR confusables in strictly numeric positions (dates and check digits). */
function normalizeNumericField(raw) {
    let out = '';
    for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        const mapped = NUMERIC_OCR_CONFUSABLES[ch] || ch;
        if (mapped < '0' || mapped > '9') return null;
        out += mapped;
    }
    return out;
}

/** Normalize a single check digit position (strictly 0-9 after OCR confusable mapping). */
function normalizeCheckDigit(ch) {
    if (typeof ch !== 'string' || ch.length !== 1) return -1;
    const mapped = NUMERIC_OCR_CONFUSABLES[ch] || ch;
    if (mapped < '0' || mapped > '9') return -1;
    return mapped.charCodeAt(0) - 48;
}

/** "ERIKSSON" -> "Eriksson", "MARY-JANE" -> "Mary-Jane", "O'BRIEN" -> "O'Brien". */
function titleCaseName(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/(^|[\s'-])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase())
        .trim();
}

function isValidCalendarDate(year, month, day) {
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (
        dt.getUTCFullYear() === year
        && dt.getUTCMonth() === month - 1
        && dt.getUTCDate() === day
    );
}

/**
 * Resolve a 6-digit MRZ YYMMDD date to ISO YYYY-MM-DD.
 * - For DOB (`kind === 'dob'`): compares full UTC `(year, mm, dd)` against
 *   `refDate` so DOB never lands in the future (`261120` on `2026-06-15`
 *   resolves to `1926-11-20`).
 * - For expiry (`kind === 'expiry'`): maps `yy` into `[currentYear - 40, currentYear + 59]`.
 */
function resolveMrzDate(yymmdd, kind, now = new Date()) {
    if (!yymmdd || !/^\d{6}$/.test(yymmdd)) return null;
    const yy = Number(yymmdd.slice(0, 2));
    const mm = Number(yymmdd.slice(2, 4));
    const dd = Number(yymmdd.slice(4, 6));

    const refDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const currentYear = refDate.getUTCFullYear();
    const currentMonth = refDate.getUTCMonth() + 1;
    const currentDay = refDate.getUTCDate();
    const currentCentury = Math.floor(currentYear / 100) * 100;

    let year;
    if (kind === 'dob') {
        year = currentCentury + yy;
        if (
            year > currentYear
            || (year === currentYear && (mm > currentMonth || (mm === currentMonth && dd > currentDay)))
        ) {
            year -= 100;
        }
    } else {
        year = currentCentury + yy;
        if (year - currentYear > 59) year -= 100;
        else if (year - currentYear < -40) year += 100;
    }

    if (!isValidCalendarDate(year, mm, dd)) return null;
    return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

/** Parse ICAO 9303 name section: `SURNAME<<GIVEN1<GIVEN2<<<...`. */
function parseMrzNameSection(raw) {
    if (typeof raw !== 'string') return { last_name: '', first_name: '', middle_name: '' };
    const mapped = raw.replace(/[01258]/g, (ch) => ALPHA_OCR_CONFUSABLES[ch] || ch);
    const cleaned = mapped.replace(/[^A-Z<]/g, '');
    const sepIdx = cleaned.indexOf('<<');
    let surnameRaw = '';
    let givenRaw = '';
    if (sepIdx >= 0) {
        surnameRaw = cleaned.slice(0, sepIdx);
        givenRaw = cleaned.slice(sepIdx + 2);
    } else {
        surnameRaw = cleaned;
    }

    const lastTokens = surnameRaw.split('<').filter(Boolean);
    const givenTokens = givenRaw.split('<').filter(Boolean);

    const last = lastTokens.join(' ');
    const first = givenTokens[0] || '';
    const middle = givenTokens.slice(1).join(' ');

    return {
        last_name: titleCaseName(last),
        first_name: titleCaseName(first),
        middle_name: titleCaseName(middle),
    };
}

/**
 * Resolve a document number against its check digit, attempting minimal
 * bidirectional OCR confusable substitutions (0<->O, 1<->I/L, 2<->Z, 5<->S, 8<->B)
 * ONLY when the raw value fails its check digit and ONLY accepting a unique
 * repair that passes both the field check digit and (when supplied) the
 * composite check.
 */
function resolveDocumentNumber(rawDoc, expectedCheck, verifyComposite = null) {
    if (expectedCheck < 0) return null;
    if (computeMrzCheckDigit(rawDoc) === expectedCheck) {
        if (!verifyComposite || verifyComposite(rawDoc)) return rawDoc;
    }

    const confusablePositions = [];
    const letterConfusablePositions = [];
    for (let i = 0; i < rawDoc.length; i += 1) {
        if (BIDIRECTIONAL_DOC_CONFUSABLES[rawDoc[i]]) confusablePositions.push(i);
        if (NUMERIC_OCR_CONFUSABLES[rawDoc[i]]) letterConfusablePositions.push(i);
    }
    if (confusablePositions.length === 0) return null;

    const verifyCandidate = (candidate) => {
        if (computeMrzCheckDigit(candidate) !== expectedCheck) return null;
        if (verifyComposite && !verifyComposite(candidate)) return null;
        return candidate;
    };

    // Prefer minimal repairs:
    // 1) Any single bidirectional OCR confusable (letter->digit OR digit->letter),
    //    strictly requiring a unique candidate passing both check digits.
    const oneMatches = new Set();
    for (const idx of confusablePositions) {
        const replacements = BIDIRECTIONAL_DOC_CONFUSABLES[rawDoc[idx]];
        for (const repl of replacements) {
            const candidate = rawDoc.slice(0, idx) + repl + rawDoc.slice(idx + 1);
            const hit = verifyCandidate(candidate);
            if (hit) oneMatches.add(hit);
        }
    }
    if (oneMatches.size === 1) return [...oneMatches][0];
    if (oneMatches.size > 1) return null; // Ambiguous

    // 2) Two-character or all-character letter->digit OCR repairs ONLY (never
    //    combinatorial 2-digit->letter flips, whose candidate count exceeds the
    //    mod-10 check-digit keyspace and could falsely "repair" non-confusable noise).
    if (letterConfusablePositions.length >= 2) {
        const twoMatches = new Set();
        for (let a = 0; a < letterConfusablePositions.length; a += 1) {
            const idxA = letterConfusablePositions[a];
            for (let b = a + 1; b < letterConfusablePositions.length; b += 1) {
                const idxB = letterConfusablePositions[b];
                const chars = rawDoc.split('');
                chars[idxA] = NUMERIC_OCR_CONFUSABLES[chars[idxA]];
                chars[idxB] = NUMERIC_OCR_CONFUSABLES[chars[idxB]];
                const hit = verifyCandidate(chars.join(''));
                if (hit) twoMatches.add(hit);
            }
        }
        if (twoMatches.size === 1) return [...twoMatches][0];
        if (twoMatches.size > 1) return null; // Ambiguous
    }

    if (letterConfusablePositions.length >= 3) {
        const chars = rawDoc.split('');
        for (const idx of letterConfusablePositions) {
            chars[idx] = NUMERIC_OCR_CONFUSABLES[chars[idx]];
        }
        const allHit = verifyCandidate(chars.join(''));
        if (allHit) return allHit;
    }

    return null;
}

/** Clean a raw text line into candidate MRZ characters. */
function normalizeMrzLine(line) {
    return String(line || '')
        .toUpperCase()
        .replace(/«/g, '<<')
        .replace(/‹/g, '<')
        .replace(/\s+/g, '')
        .replace(/^[^A-Z0-9<]+|[^A-Z0-9<]+$/g, '');
}

function isPureMrzChars(line) {
    return /^[A-Z0-9<]+$/.test(line);
}

/**
 * Normalize 1-2 dropped or extra trailing '<' filler characters on a non-check-digit
 * name line (TD3 Line 1 -> 44, TD1 Line 3 -> 30). Never trims non-'<' characters.
 */
function normalizeTrailingMrzFillers(line, targetLen, maxDelta = 2) {
    if (typeof line !== 'string' || !isPureMrzChars(line)) return null;
    const diff = targetLen - line.length;
    if (diff === 0) return line;
    if (Math.abs(diff) > maxDelta) return null;
    if (diff > 0) return line + '<'.repeat(diff);
    const trimCount = -diff;
    if (!line.endsWith('<'.repeat(trimCount))) return null;
    return line.slice(0, targetLen);
}

/** Parse and cryptographically verify a 2 x 44 TD3 Passport MRZ pair. */
function parseTd3Pair(line1, line2, now) {
    if (line1.length !== 44 || line2.length !== 44) return null;
    if (!isPureMrzChars(line1) || !isPureMrzChars(line2)) return null;
    if (line1[0] !== 'P' || !/[A-Z<]/.test(line1[1])) return null;

    const issuingRaw = line1.slice(2, 5);
    if (!/^[A-Z<]{3}$/.test(issuingRaw) || issuingRaw === '<<<') return null;

    const nationalityRaw = line2.slice(10, 13);
    if (!/^[A-Z<]{3}$/.test(nationalityRaw)) return null;

    const sexRaw = line2[20];
    if (sexRaw !== 'M' && sexRaw !== 'F' && sexRaw !== '<') return null;

    // Validate DOB (positions 13..18 + check digit 19) with numeric OCR tolerance
    const dobDigits = normalizeNumericField(line2.slice(13, 19));
    const dobCheck = normalizeCheckDigit(line2[19]);
    if (!dobDigits || dobCheck < 0 || computeMrzCheckDigit(dobDigits) !== dobCheck) return null;
    const dobIso = resolveMrzDate(dobDigits, 'dob', now);
    if (!dobIso) return null;

    // Validate Expiry (positions 21..26 + check digit 27) with numeric OCR tolerance
    const expDigits = normalizeNumericField(line2.slice(21, 27));
    const expCheck = normalizeCheckDigit(line2[27]);
    if (!expDigits || expCheck < 0 || computeMrzCheckDigit(expDigits) !== expCheck) return null;
    const expIso = resolveMrzDate(expDigits, 'expiry', now);
    if (!expIso) return null;

    // Validate Optional Data check digit (positions 28..41 + check digit 42)
    const optData = line2.slice(28, 42);
    const optCheckChar = line2[42];
    const optIsEmpty = /^<+$/.test(optData);
    let optCheckNormalized = optCheckChar;
    if (optIsEmpty && optCheckChar === '<') {
        optCheckNormalized = '<';
    } else {
        const optCheckVal = normalizeCheckDigit(optCheckChar);
        if (optCheckVal < 0 || computeMrzCheckDigit(optData) !== optCheckVal) return null;
        optCheckNormalized = String(optCheckVal);
    }

    // Validate Composite check digit (position 43) and Document Number (0..8 + check 9)
    const compositeCheck = normalizeCheckDigit(line2[43]);
    if (compositeCheck < 0) return null;

    const docCheck = normalizeCheckDigit(line2[9]);
    if (docCheck < 0) return null;

    const rawDocNum = line2.slice(0, 9);
    const verifyComposite = (candidateDoc) => {
        const compositeInput = (
            candidateDoc
            + String(docCheck)
            + dobDigits
            + String(dobCheck)
            + expDigits
            + String(expCheck)
            + optData
            + optCheckNormalized
        );
        return computeMrzCheckDigit(compositeInput) === compositeCheck;
    };

    const verifiedDoc = resolveDocumentNumber(rawDocNum, docCheck, verifyComposite);
    if (!verifiedDoc) return null;

    const idNumber = verifiedDoc.replace(/<+$/g, '').replace(/</g, '');
    if (!idNumber) return null;

    const issuingCountry = issuingRaw.replace(/</g, '');
    const nationality = nationalityRaw.replace(/</g, '') || null;
    const names = parseMrzNameSection(line1.slice(5, 44));

    const fields = {
        id_type: 'passport',
        id_number: idNumber,
        id_state: issuingCountry,
        first_name: names.first_name,
        last_name: names.last_name,
        middle_name: names.middle_name,
        date_of_birth: dobIso,
        id_expiry: expIso,
    };

    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) {
            delete fields[key];
        }
    }

    return {
        ok: true,
        fields,
        meta: {
            source: 'mrz',
            format: 'TD3',
            checkDigitsValid: true,
            documentCode: line1.slice(0, 2).replace(/<+$/g, ''),
            issuingCountry,
            nationality,
            sex: sexRaw === '<' ? null : sexRaw,
        },
        confidence: 100,
    };
}

/** Parse and cryptographically verify a 3 x 30 TD1 Travel ID MRZ triple. */
function parseTd1Triple(line1, line2, line3, now) {
    if (line1.length !== 30 || line2.length !== 30 || line3.length !== 30) return null;
    if (!isPureMrzChars(line1) || !isPureMrzChars(line2) || !isPureMrzChars(line3)) return null;
    if (!/^[IAC][A-Z0-9<]/.test(line1.slice(0, 2))) return null;

    const issuingRaw = line1.slice(2, 5);
    if (!/^[A-Z<]{3}$/.test(issuingRaw) || issuingRaw === '<<<') return null;

    const nationalityRaw = line2.slice(15, 18);
    if (!/^[A-Z<]{3}$/.test(nationalityRaw)) return null;

    const sexRaw = line2[7];
    if (sexRaw !== 'M' && sexRaw !== 'F' && sexRaw !== '<') return null;

    // Validate DOB (line2[0..5] + check digit line2[6])
    const dobDigits = normalizeNumericField(line2.slice(0, 6));
    const dobCheck = normalizeCheckDigit(line2[6]);
    if (!dobDigits || dobCheck < 0 || computeMrzCheckDigit(dobDigits) !== dobCheck) return null;
    const dobIso = resolveMrzDate(dobDigits, 'dob', now);
    if (!dobIso) return null;

    // Validate Expiry (line2[8..13] + check digit line2[14])
    const expDigits = normalizeNumericField(line2.slice(8, 14));
    const expCheck = normalizeCheckDigit(line2[14]);
    if (!expDigits || expCheck < 0 || computeMrzCheckDigit(expDigits) !== expCheck) return null;
    const expIso = resolveMrzDate(expDigits, 'expiry', now);
    if (!expIso) return null;

    // Composite check digit (line2[29])
    const compositeCheck = normalizeCheckDigit(line2[29]);
    if (compositeCheck < 0) return null;

    const optData2 = line2.slice(18, 29);

    // Handle both standard 9-char doc number (line1[5..13] + check line1[14])
    // and ICAO extended (>9 char) doc number where line1[14] === '<'.
    let verifiedIdNumber = '';
    if (line1[14] === '<') {
        const opt1 = line1.slice(15, 30);
        const extMatch = opt1.match(/^([A-Z0-9]+)([0-9OILSBZ])(?:<|$)/);
        if (!extMatch) return null;
        const extendedBody = line1.slice(5, 14) + extMatch[1];
        const extCheck = normalizeCheckDigit(extMatch[2]);
        if (extCheck < 0) return null;
        const opt1Suffix = opt1.slice(extMatch[1].length + 1);
        const verifyComposite = (candidateBody) => {
            const l1Segment = (
                candidateBody.slice(0, 9)
                + '<'
                + candidateBody.slice(9)
                + String(extCheck)
                + opt1Suffix
            );
            const compositeInput = (
                l1Segment
                + dobDigits
                + String(dobCheck)
                + expDigits
                + String(expCheck)
                + optData2
            );
            return computeMrzCheckDigit(compositeInput) === compositeCheck;
        };
        const resolvedExt = resolveDocumentNumber(extendedBody, extCheck, verifyComposite);
        if (!resolvedExt) return null;
        verifiedIdNumber = resolvedExt.replace(/</g, '');
    } else {
        const rawDocNum = line1.slice(5, 14);
        const docCheck = normalizeCheckDigit(line1[14]);
        if (docCheck < 0) return null;
        const optData1 = line1.slice(15, 30);
        const verifyComposite = (candidateDoc) => {
            const compositeInput = (
                candidateDoc
                + String(docCheck)
                + optData1
                + dobDigits
                + String(dobCheck)
                + expDigits
                + String(expCheck)
                + optData2
            );
            return computeMrzCheckDigit(compositeInput) === compositeCheck;
        };
        const resolvedDoc = resolveDocumentNumber(rawDocNum, docCheck, verifyComposite);
        if (!resolvedDoc) return null;
        verifiedIdNumber = resolvedDoc.replace(/<+$/g, '').replace(/</g, '');
    }

    if (!verifiedIdNumber) return null;

    const issuingCountry = issuingRaw.replace(/</g, '');
    const nationality = nationalityRaw.replace(/</g, '') || null;
    const names = parseMrzNameSection(line3);

    const fields = {
        id_type: 'id_card',
        id_number: verifiedIdNumber,
        id_state: issuingCountry,
        first_name: names.first_name,
        last_name: names.last_name,
        middle_name: names.middle_name,
        date_of_birth: dobIso,
        id_expiry: expIso,
    };

    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) {
            delete fields[key];
        }
    }

    return {
        ok: true,
        fields,
        meta: {
            source: 'mrz',
            format: 'TD1',
            checkDigitsValid: true,
            documentCode: line1.slice(0, 2).replace(/<+$/g, ''),
            issuingCountry,
            nationality,
            sex: sexRaw === '<' ? null : sexRaw,
        },
        confidence: 100,
    };
}

/** Parse and cryptographically verify a 2 x 36 TD2 Official Travel Document MRZ pair. */
function parseTd2Pair(line1, line2, now) {
    if (line1.length !== 36 || line2.length !== 36) return null;
    if (!isPureMrzChars(line1) || !isPureMrzChars(line2)) return null;
    if (!/^[IAC][A-Z0-9<]/.test(line1.slice(0, 2))) return null;

    const issuingRaw = line1.slice(2, 5);
    if (!/^[A-Z<]{3}$/.test(issuingRaw) || issuingRaw === '<<<') return null;

    const nationalityRaw = line2.slice(10, 13);
    if (!/^[A-Z<]{3}$/.test(nationalityRaw)) return null;

    const sexRaw = line2[20];
    if (sexRaw !== 'M' && sexRaw !== 'F' && sexRaw !== '<') return null;

    // Validate DOB (line2[13..18] + check digit line2[19])
    const dobDigits = normalizeNumericField(line2.slice(13, 19));
    const dobCheck = normalizeCheckDigit(line2[19]);
    if (!dobDigits || dobCheck < 0 || computeMrzCheckDigit(dobDigits) !== dobCheck) return null;
    const dobIso = resolveMrzDate(dobDigits, 'dob', now);
    if (!dobIso) return null;

    // Validate Expiry (line2[21..26] + check digit line2[27])
    const expDigits = normalizeNumericField(line2.slice(21, 27));
    const expCheck = normalizeCheckDigit(line2[27]);
    if (!expDigits || expCheck < 0 || computeMrzCheckDigit(expDigits) !== expCheck) return null;
    const expIso = resolveMrzDate(expDigits, 'expiry', now);
    if (!expIso) return null;

    // Validate Composite check digit (line2[35]) over line2[0..9] + line2[13..19] + line2[21..34]
    const compositeCheck = normalizeCheckDigit(line2[35]);
    if (compositeCheck < 0) return null;

    const optData = line2.slice(28, 35);

    let verifiedIdNumber = '';
    if (line2[9] === '<') {
        // ICAO 9303 Part 6 extended (>9 char) document number continuing into optional data (28..34)
        const extMatch = optData.match(/^([A-Z0-9]+)([0-9OILSBZ])(?:<|$)/);
        if (!extMatch) return null;
        const extendedBody = line2.slice(0, 9) + extMatch[1];
        const extCheck = normalizeCheckDigit(extMatch[2]);
        if (extCheck < 0) return null;
        const optSuffix = optData.slice(extMatch[1].length + 1);
        const verifyComposite = (candidateBody) => {
            const docPart = `${candidateBody.slice(0, 9)}<`;
            const optPart = `${candidateBody.slice(9)}${String(extCheck)}${optSuffix}`;
            const compositeInput = (
                docPart
                + dobDigits
                + String(dobCheck)
                + expDigits
                + String(expCheck)
                + optPart
            );
            return computeMrzCheckDigit(compositeInput) === compositeCheck;
        };
        const resolvedExt = resolveDocumentNumber(extendedBody, extCheck, verifyComposite);
        if (!resolvedExt) return null;
        verifiedIdNumber = resolvedExt.replace(/</g, '');
    } else {
        const rawDocNum = line2.slice(0, 9);
        const docCheck = normalizeCheckDigit(line2[9]);
        if (docCheck < 0) return null;
        const verifyComposite = (candidateDoc) => {
            const compositeInput = (
                candidateDoc
                + String(docCheck)
                + dobDigits
                + String(dobCheck)
                + expDigits
                + String(expCheck)
                + optData
            );
            return computeMrzCheckDigit(compositeInput) === compositeCheck;
        };
        const resolvedDoc = resolveDocumentNumber(rawDocNum, docCheck, verifyComposite);
        if (!resolvedDoc) return null;
        verifiedIdNumber = resolvedDoc.replace(/<+$/g, '').replace(/</g, '');
    }

    if (!verifiedIdNumber) return null;

    const issuingCountry = issuingRaw.replace(/</g, '');
    const nationality = nationalityRaw.replace(/</g, '') || null;
    const names = parseMrzNameSection(line1.slice(5, 36));

    const fields = {
        id_type: 'id_card',
        id_number: verifiedIdNumber,
        id_state: issuingCountry,
        first_name: names.first_name,
        last_name: names.last_name,
        middle_name: names.middle_name,
        date_of_birth: dobIso,
        id_expiry: expIso,
    };

    for (const key of Object.keys(fields)) {
        if (fields[key] === '' || fields[key] === null || fields[key] === undefined) {
            delete fields[key];
        }
    }

    return {
        ok: true,
        fields,
        meta: {
            source: 'mrz',
            format: 'TD2',
            checkDigitsValid: true,
            documentCode: line1.slice(0, 2).replace(/<+$/g, ''),
            issuingCountry,
            nationality,
            sex: sexRaw === '<' ? null : sexRaw,
        },
        confidence: 100,
    };
}

/**
 * Parse an ICAO 9303 TD3 (2x44 Passport), TD2 (2x36 Travel ID), or TD1 (3x30 Travel ID)
 * MRZ from raw OCR or swipe-reader text.
 *
 * @param {string} text
 * @param {{ now?: Date }} [options]
 * @returns {{ ok: boolean, fields: object, meta: { source: 'mrz', format: 'TD3'|'TD2'|'TD1'|null, checkDigitsValid: boolean }, confidence: number, reason?: string }}
 */
export function parseMrz(text, options = {}) {
    const empty = {
        ok: false,
        fields: {},
        meta: { source: 'mrz', format: null, checkDigitsValid: false },
        confidence: 0,
    };
    if (typeof text !== 'string' || !text.trim()) {
        return { ...empty, reason: 'empty' };
    }

    const now = options && options.now instanceof Date ? options.now : new Date();
    const rawLines = text
        .split(/\r\n|\r|\n/)
        .map(normalizeMrzLine)
        .filter(Boolean);

    // Expand single concatenated MRZ strings (88-char TD3, 72-char TD2, or 90-char TD1 swipe output)
    const lines = [];
    for (const line of rawLines) {
        if (line.length === 88 && line[0] === 'P' && isPureMrzChars(line)) {
            lines.push(line.slice(0, 44), line.slice(44, 88));
        } else if (line.length === 72 && /^[IAC]/.test(line[0]) && isPureMrzChars(line)) {
            lines.push(line.slice(0, 36), line.slice(36, 72));
        } else if (line.length === 90 && /^[IAC]/.test(line[0]) && isPureMrzChars(line)) {
            lines.push(line.slice(0, 30), line.slice(30, 60), line.slice(60, 90));
        } else {
            lines.push(line);
        }
    }

    let sawMrzShape = false;

    // Scan for exact TD3 (2 x 44) adjacent pairs first.
    for (let i = 0; i + 1 < lines.length; i += 1) {
        const l1 = lines[i];
        const l2 = lines[i + 1];
        if (l1.length === 44 && l2.length === 44 && l1[0] === 'P' && isPureMrzChars(l1) && isPureMrzChars(l2)) {
            sawMrzShape = true;
            const parsed = parseTd3Pair(l1, l2, now);
            if (parsed) return parsed;
        }
    }

    // Tolerate 1-2 char trailing '<' filler drift on TD3 Line 1 (len 42-46)
    // ONLY when paired with an exact 44-char Line 2 passing all check digits.
    for (let i = 0; i + 1 < lines.length; i += 1) {
        const l1 = lines[i];
        const l2 = lines[i + 1];
        if (
            l1.length !== 44
            && l1.length >= 42
            && l1.length <= 46
            && l2.length === 44
            && l1[0] === 'P'
            && isPureMrzChars(l2)
        ) {
            const normL1 = normalizeTrailingMrzFillers(l1, 44, 2);
            if (normL1) {
                sawMrzShape = true;
                const parsed = parseTd3Pair(normL1, l2, now);
                if (parsed) return parsed;
            }
        }
    }

    // Scan for exact TD2 (2 x 36) adjacent pairs.
    for (let i = 0; i + 1 < lines.length; i += 1) {
        const l1 = lines[i];
        const l2 = lines[i + 1];
        if (
            l1.length === 36
            && l2.length === 36
            && /^[IAC]/.test(l1[0])
            && isPureMrzChars(l1)
            && isPureMrzChars(l2)
        ) {
            sawMrzShape = true;
            const parsed = parseTd2Pair(l1, l2, now);
            if (parsed) return parsed;
        }
    }

    // Tolerate 1-2 char trailing '<' filler drift on TD2 Line 1 (len 34-38)
    // ONLY when paired with an exact 36-char Line 2 passing all check digits.
    for (let i = 0; i + 1 < lines.length; i += 1) {
        const l1 = lines[i];
        const l2 = lines[i + 1];
        if (
            l1.length !== 36
            && l1.length >= 34
            && l1.length <= 38
            && l2.length === 36
            && /^[IAC]/.test(l1[0])
            && isPureMrzChars(l2)
        ) {
            const normL1 = normalizeTrailingMrzFillers(l1, 36, 2);
            if (normL1) {
                sawMrzShape = true;
                const parsed = parseTd2Pair(normL1, l2, now);
                if (parsed) return parsed;
            }
        }
    }

    // Scan for exact TD1 (3 x 30) adjacent triples.
    for (let i = 0; i + 2 < lines.length; i += 1) {
        const l1 = lines[i];
        const l2 = lines[i + 1];
        const l3 = lines[i + 2];
        if (
            l1.length === 30
            && l2.length === 30
            && l3.length === 30
            && /^[IAC]/.test(l1[0])
            && isPureMrzChars(l1)
            && isPureMrzChars(l2)
            && isPureMrzChars(l3)
        ) {
            sawMrzShape = true;
            const parsed = parseTd1Triple(l1, l2, l3, now);
            if (parsed) return parsed;
        }
    }

    // Tolerate 1-2 char trailing '<' filler drift on TD1 Line 3 (len 28-32)
    // ONLY when paired with exact 30-char Lines 1 and 2 passing all check digits.
    for (let i = 0; i + 2 < lines.length; i += 1) {
        const l1 = lines[i];
        const l2 = lines[i + 1];
        const l3 = lines[i + 2];
        if (
            l1.length === 30
            && l2.length === 30
            && l3.length !== 30
            && l3.length >= 28
            && l3.length <= 32
            && /^[IAC]/.test(l1[0])
            && isPureMrzChars(l1)
            && isPureMrzChars(l2)
        ) {
            const normL3 = normalizeTrailingMrzFillers(l3, 30, 2);
            if (normL3) {
                sawMrzShape = true;
                const parsed = parseTd1Triple(l1, l2, normL3, now);
                if (parsed) return parsed;
            }
        }
    }

    return {
        ...empty,
        reason: sawMrzShape ? 'invalid-check-digit' : 'not-mrz',
    };
}

/** Quick check whether text contains a valid check-digit-verified MRZ. */
export function looksLikeMrz(text) {
    return parseMrz(text).ok;
}

export default { parseMrz, looksLikeMrz, computeMrzCheckDigit };
