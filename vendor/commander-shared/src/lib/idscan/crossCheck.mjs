/**
 * FRONT-VS-BACK ID CROSS-CHECK
 *
 * Compares fields OCR'd from the printed front of an ID against fields decoded
 * from the back PDF417 barcode to surface tampered, swapped, or mismatched IDs
 * without false-alarming on normal OCR confusables or middle-name inclusion.
 *
 * Pure ESM and zero dependencies.
 */

const CHECKED_SPEC = Object.freeze([
    { field: 'last_name', label: 'Last Name', kind: 'name' },
    { field: 'first_name', label: 'First Name', kind: 'name' },
    { field: 'date_of_birth', label: 'Date Of Birth', kind: 'dob' },
    { field: 'id_number', label: 'ID Number', kind: 'id_number' },
]);

const ID_CONFUSABLE_GROUPS = Object.freeze([
    new Set(['0', 'O']),
    new Set(['1', 'I', 'L']),
    new Set(['2', 'Z']),
    new Set(['5', 'S']),
    new Set(['8', 'B']),
]);

const GENERATIONAL_SUFFIXES = new Set(['JR', 'SR', 'II', 'III', 'IV', 'V']);

const SURNAME_PARTICLES = new Set([
    'DE', 'DEL', 'DA', 'DI', 'DU', 'LA', 'LE', 'EL', 'AL',
    'VAN', 'VON', 'ST', 'SAN', 'SANTA', 'O', 'MC', 'MAC',
]);

function trimOrEmpty(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function foldDiacritics(value) {
    return trimOrEmpty(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function stripNonAlnumUpper(value) {
    return foldDiacritics(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function areIdConfusableChars(a, b) {
    if (a === b) return true;
    for (const group of ID_CONFUSABLE_GROUPS) {
        if (group.has(a) && group.has(b)) return true;
    }
    return false;
}

/**
 * Compare normalized ID numbers.
 * - Strip non-alphanumeric, uppercase.
 * - Exact match always passes.
 * - Leading-zero tolerance for purely numeric DLNs with >= 6 significant digits.
 * - For lengths >= 6, allow edit distance <= 1 ONLY when the single differing
 *   character pair is a known OCR confusable (0/O, 1/I/L, 2/Z, 5/S, 8/B).
 */
function idNumbersMatch(frontRaw, backRaw) {
    const a = stripNonAlnumUpper(frontRaw);
    const b = stripNonAlnumUpper(backRaw);
    if (!a || !b) return false;
    if (a === b) return true;

    if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
        const trimA = a.replace(/^0+/, '');
        const trimB = b.replace(/^0+/, '');
        if (trimA.length >= 6 && trimA === trimB) return true;
    }

    if (a.length !== b.length || a.length < 6) return false;

    let diffs = 0;
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] === b[i]) continue;
        if (!areIdConfusableChars(a[i], b[i])) return false;
        diffs += 1;
        if (diffs > 1) return false;
    }
    return diffs <= 1;
}

/** Normalize a date string to ISO YYYY-MM-DD when possible. */
function normalizeDob(value) {
    const raw = trimOrEmpty(value);
    if (!raw) return '';
    const iso = raw.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?:T.*)?$/);
    if (iso) {
        return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    }
    const compactYmd = raw.match(/^((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/);
    if (compactYmd) {
        return `${compactYmd[1]}-${compactYmd[2]}-${compactYmd[3]}`;
    }
    const us = raw.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
    if (us) {
        return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
    }
    return raw.toUpperCase();
}

function dobsMatch(frontRaw, backRaw) {
    const a = normalizeDob(frontRaw);
    const b = normalizeDob(backRaw);
    if (!a || !b) return false;
    return a === b;
}

/**
 * Tokenize a name into uppercase ASCII alphanumeric words after NFD diacritic
 * folding, preserving apostrophe contractions (O'Brien -> OBRIEN) and splitting
 * hyphens/spaces (Mary-Jane -> ['MARY', 'JANE']).
 */
function nameTokens(value) {
    return foldDiacritics(value)
        .toUpperCase()
        .replace(/['’`]/g, '')
        .split(/[^A-Z0-9]+/)
        .filter(Boolean);
}

/** Strip trailing generational suffixes (JR, SR, II, III, IV, V) from surname tokens. */
function stripGenerationalSuffixes(tokens) {
    const out = tokens.slice();
    while (out.length > 1 && GENERATIONAL_SUFFIXES.has(out[out.length - 1])) {
        out.pop();
    }
    return out;
}

/**
 * Compare first_name or last_name values.
 * - Exact compact alphanumeric match (after diacritic folding and, for surnames,
 *   trailing generational suffix stripping).
 * - Strict token-prefix match ONLY when the entire shorter token list matches
 *   the prefix of the longer list, rejecting 1-token matches on common surname
 *   particles or tokens shorter than 3 chars.
 * - Long-name prefix match (min length >= 6) for AAMVA barcode truncation ("CHRISTOPH" vs "CHRISTOPHER").
 */
function namesMatch(frontRaw, backRaw, { isLastName = false } = {}) {
    const rawTokensA = nameTokens(frontRaw);
    const rawTokensB = nameTokens(backRaw);
    const tokensA = isLastName ? stripGenerationalSuffixes(rawTokensA) : rawTokensA;
    const tokensB = isLastName ? stripGenerationalSuffixes(rawTokensB) : rawTokensB;

    const compactA = tokensA.join('');
    const compactB = tokensB.join('');
    if (!compactA || !compactB) return false;
    if (compactA === compactB) return true;

    if (tokensA.length > 0 && tokensB.length > 0) {
        const shorterTokens = tokensA.length <= tokensB.length ? tokensA : tokensB;
        const longerTokens = tokensA.length <= tokensB.length ? tokensB : tokensA;
        if (shorterTokens.every((t, i) => t === longerTokens[i])) {
            const blockedSingle = shorterTokens.length === 1 && (
                shorterTokens[0].length < 3 || SURNAME_PARTICLES.has(shorterTokens[0])
            );
            if (!blockedSingle) {
                return true;
            }
        }
    }

    const shorter = compactA.length <= compactB.length ? compactA : compactB;
    const longer = compactA.length <= compactB.length ? compactB : compactA;
    if (shorter.length >= 6 && longer.startsWith(shorter)) {
        return true;
    }

    return false;
}

/**
 * Cross-check front-side ID fields against back-side barcode fields.
 *
 * @param {object | null | undefined} frontFields
 * @param {object | null | undefined} backFields
 * @returns {{
 *   status: 'match' | 'mismatch' | 'insufficient_data',
 *   checkedFields: string[],
 *   mismatches: Array<{ field: string, label: string, front: string, back: string }>
 * }}
 */
export function compareFrontAndBackId(frontFields, backFields) {
    if (!frontFields || typeof frontFields !== 'object' || !backFields || typeof backFields !== 'object') {
        return { status: 'insufficient_data', checkedFields: [], mismatches: [] };
    }

    const checkedFields = [];
    const mismatches = [];

    for (const { field, label, kind } of CHECKED_SPEC) {
        const frontVal = trimOrEmpty(frontFields[field]);
        const backVal = trimOrEmpty(backFields[field]);
        if (!frontVal || !backVal) continue;

        checkedFields.push(field);

        let ok = false;
        if (kind === 'name') {
            const isLastName = field === 'last_name';
            ok = namesMatch(frontVal, backVal, { isLastName });
            if (!ok && field === 'first_name') {
                const frontMiddle = trimOrEmpty(frontFields.middle_name);
                const backMiddle = trimOrEmpty(backFields.middle_name);
                const frontCombined = frontMiddle ? `${frontVal} ${frontMiddle}` : frontVal;
                const backCombined = backMiddle ? `${backVal} ${backMiddle}` : backVal;
                if (frontMiddle && namesMatch(frontCombined, backVal, { isLastName: false })) {
                    ok = true;
                } else if (backMiddle && namesMatch(frontVal, backCombined, { isLastName: false })) {
                    ok = true;
                } else if (frontMiddle && backMiddle && namesMatch(frontCombined, backCombined, { isLastName: false })) {
                    ok = true;
                }
            }
        } else if (kind === 'dob') {
            ok = dobsMatch(frontVal, backVal);
        } else if (kind === 'id_number') {
            ok = idNumbersMatch(frontVal, backVal);
        }

        if (!ok) {
            mismatches.push({
                field,
                label,
                front: frontVal,
                back: backVal,
            });
        }
    }

    if (checkedFields.length === 0) {
        return { status: 'insufficient_data', checkedFields, mismatches };
    }

    return {
        status: mismatches.length > 0 ? 'mismatch' : 'match',
        checkedFields,
        mismatches,
    };
}

export default { compareFrontAndBackId };


// A successful scan is not necessarily a complete identity record.
const CORE_SCAN_FIELDS = Object.freeze(['first_name', 'last_name', 'date_of_birth', 'id_number', 'id_expiry']);
export const COMPLETE_ID_SCAN_SCORE = CORE_SCAN_FIELDS.length;
export function missingIdScanFields(fields) {
    return CORE_SCAN_FIELDS.filter((key) => !trimOrEmpty(fields?.[key]));
}
export function scoreIdScan(record) {
    return record?.ok ? COMPLETE_ID_SCAN_SCORE - missingIdScanFields(record.fields).length : 0;
}

/** Supplement only missing printed name/expiry fields from the SAME card.
 * Both independent identity anchors must agree exactly (allow formatting).
 * Never overwrite a decoded barcode field or hide an OCR/barcode mismatch.
 */
export function supplementIdScanFromFront(record, frontRead) {
    if (!record?.ok || !frontRead?.ok) return record;
    const back = record.fields || {};
    const front = frontRead.fields || {};
    const id = stripNonAlnumUpper(back.id_number);
    const dob = normalizeDob(back.date_of_birth);
    if (!id || !dob || id !== stripNonAlnumUpper(front.id_number) || dob !== normalizeDob(front.date_of_birth)) return record;
    if (back.id_state && front.id_state && trimOrEmpty(back.id_state).toUpperCase() !== trimOrEmpty(front.id_state).toUpperCase()) return record;
    if (compareFrontAndBackId(front, back).status === 'mismatch') return record;
    const fields = { ...back };
    const supplemented = [];
    for (const key of ['first_name', 'last_name', 'id_expiry']) {
        const value = trimOrEmpty(front[key]);
        if (!trimOrEmpty(fields[key]) && value) {
            fields[key] = value;
            supplemented.push(key);
        }
    }
    if (!supplemented.length) return record;
    return { ...record, fields, meta: { ...record.meta, frontSupplementedFields: supplemented } };
}
