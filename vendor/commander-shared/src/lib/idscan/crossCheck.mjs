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
    new Set(['5', 'S']),
    new Set(['8', 'B']),
]);

function trimOrEmpty(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function stripNonAlnumUpper(value) {
    return trimOrEmpty(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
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
 * - For lengths >= 6, allow edit distance <= 1 ONLY when the single differing
 *   character pair is a known OCR confusable (0/O, 1/I/L, 5/S, 8/B).
 */
function idNumbersMatch(frontRaw, backRaw) {
    const a = stripNonAlnumUpper(frontRaw);
    const b = stripNonAlnumUpper(backRaw);
    if (!a || !b) return false;
    if (a === b) return true;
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
    const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/);
    if (iso) {
        return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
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
 * Tokenize a name into uppercase alphanumeric words while preserving apostrophe
 * contractions (O'Brien -> OBRIEN) and splitting hyphens/spaces (Mary-Jane -> ['MARY', 'JANE']).
 */
function nameTokens(value) {
    return trimOrEmpty(value)
        .toUpperCase()
        .replace(/['’`]/g, '')
        .split(/[^A-Z0-9]+/)
        .filter(Boolean);
}

/**
 * Compare first_name or last_name values.
 * - Exact compact alphanumeric match (handles "O'Brien" vs "OBRIEN", "De La Cruz" vs "DELACRUZ").
 * - First-token match (handles "Daniel James" vs "Daniel", "Garcia-Lopez" vs "Garcia").
 * - Long-name prefix match (min length >= 6) for AAMVA barcode truncation ("CHRISTOPH" vs "CHRISTOPHER").
 */
function namesMatch(frontRaw, backRaw) {
    const compactA = stripNonAlnumUpper(frontRaw);
    const compactB = stripNonAlnumUpper(backRaw);
    if (!compactA || !compactB) return false;
    if (compactA === compactB) return true;

    const tokensA = nameTokens(frontRaw);
    const tokensB = nameTokens(backRaw);
    if (tokensA.length > 0 && tokensB.length > 0 && tokensA[0] === tokensB[0]) {
        return true;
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
        if (kind === 'name') ok = namesMatch(frontVal, backVal);
        else if (kind === 'dob') ok = dobsMatch(frontVal, backVal);
        else if (kind === 'id_number') ok = idNumbersMatch(frontVal, backVal);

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
