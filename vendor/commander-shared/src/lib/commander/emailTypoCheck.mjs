/**
 * EMAIL DOMAIN & TLD TYPO CATCHER
 *
 * Catches common real-world email domain and TLD typos at the club front desk
 * so Smarter.Poker member invites and receipts do not silently bounce.
 *
 * Pure ESM and zero dependencies.
 */

const DOMAIN_TYPO_MAP = Object.freeze({
    'gmial.com': 'gmail.com',
    'gmal.com': 'gmail.com',
    'gamil.com': 'gmail.com',
    'gnail.com': 'gmail.com',
    'gmaill.com': 'gmail.com',
    'gmai.com': 'gmail.com',
    'gmail.con': 'gmail.com',
    'gmail.comm': 'gmail.com',
    'gmail.co': 'gmail.com',
    'gmail.cm': 'gmail.com',
    'yaho.com': 'yahoo.com',
    'yahooo.com': 'yahoo.com',
    'yahoo.con': 'yahoo.com',
    'yahoo.co': 'yahoo.com',
    'yahoo.cm': 'yahoo.com',
    'iclod.com': 'icloud.com',
    'icoud.com': 'icloud.com',
    'icloud.con': 'icloud.com',
    'icloud.co': 'icloud.com',
    'icloud.cm': 'icloud.com',
    'hotmal.com': 'hotmail.com',
    'hotmial.com': 'hotmail.com',
    'hotmail.con': 'hotmail.com',
    'hotmail.co': 'hotmail.com',
    'hotmail.cm': 'hotmail.com',
    'outlok.com': 'outlook.com',
    'outllok.com': 'outlook.com',
    'outlook.con': 'outlook.com',
    'outlook.co': 'outlook.com',
    'outlook.cm': 'outlook.com',
    'comast.net': 'comcast.net',
    'comcast.con': 'comcast.net',
    'sbcglbal.net': 'sbcglobal.net',
    'aol.con': 'aol.com',
    'protonmal.com': 'protonmail.com',
});

// Consumer ISP stems whose email domains live on .net (checked before generic
// .com TLD correction so e.g. sbcglobal.con -> sbcglobal.net and att.con -> att.net,
// while leaving legitimate att.com untouched).
const NET_ISP_STEMS = new Set([
    'sbcglobal',
    'comcast',
    'cox',
    'verizon',
    'earthlink',
    'charter',
    'att',
]);

const NET_ISP_MISTYPED_TLDS = Object.freeze([
    '.comm',
    '.coom',
    '.con',
    '.cpm',
    '.vom',
    '.cmo',
    '.ocm',
    '.nte',
    '.met',
    '.nrt',
]);

const TLD_TYPO_MAP = Object.freeze({
    '.comm': '.com',
    '.coom': '.com',
    '.con': '.com',
    '.cpm': '.com',
    '.vom': '.com',
    '.cmo': '.com',
    '.ocm': '.com',
    '.nte': '.net',
    '.ogr': '.org',
});

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_DOMAIN_LABELS_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * Suggest a corrected email address if the domain matches a known real-world
 * domain or TLD typo. Returns `null` for valid, unrecognized, or malformed emails.
 *
 * @param {string} email
 * @returns {{ suggestedEmail: string, originalDomain: string, suggestedDomain: string } | null}
 */
export function suggestEmailCorrection(email) {
    if (typeof email !== 'string') return null;
    const trimmed = email.trim();
    if (!trimmed || !BASIC_EMAIL_RE.test(trimmed)) return null;

    const atIdx = trimmed.indexOf('@');
    if (atIdx <= 0 || trimmed.indexOf('@', atIdx + 1) !== -1) return null;

    const localPart = trimmed.slice(0, atIdx);
    const originalDomain = trimmed.slice(atIdx + 1).toLowerCase();
    if (!localPart || !originalDomain || !VALID_DOMAIN_LABELS_RE.test(originalDomain)) return null;

    if (Object.prototype.hasOwnProperty.call(DOMAIN_TYPO_MAP, originalDomain)) {
        const suggestedDomain = DOMAIN_TYPO_MAP[originalDomain];
        return {
            suggestedEmail: `${localPart}@${suggestedDomain}`,
            originalDomain,
            suggestedDomain,
        };
    }

    for (const badTld of NET_ISP_MISTYPED_TLDS) {
        if (originalDomain.endsWith(badTld) && originalDomain.length > badTld.length) {
            const stem = originalDomain.slice(0, -badTld.length);
            if (NET_ISP_STEMS.has(stem)) {
                const suggestedDomain = `${stem}.net`;
                return {
                    suggestedEmail: `${localPart}@${suggestedDomain}`,
                    originalDomain,
                    suggestedDomain,
                };
            }
        }
    }

    for (const [badTld, goodTld] of Object.entries(TLD_TYPO_MAP)) {
        if (originalDomain.endsWith(badTld) && originalDomain.length > badTld.length) {
            const prefix = originalDomain.slice(0, -badTld.length);
            if (!prefix || prefix.endsWith('.')) continue;
            const suggestedDomain = `${prefix}${goodTld}`;
            return {
                suggestedEmail: `${localPart}@${suggestedDomain}`,
                originalDomain,
                suggestedDomain,
            };
        }
    }

    return null;
}

export default { suggestEmailCorrection };
