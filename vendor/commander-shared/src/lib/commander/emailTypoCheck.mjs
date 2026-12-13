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
    'gmail.con': 'gmail.com',
    'gmail.co': 'gmail.com',
    'gmail.cm': 'gmail.com',
    'yaho.com': 'yahoo.com',
    'yahooo.com': 'yahoo.com',
    'yahoo.con': 'yahoo.com',
    'iclod.com': 'icloud.com',
    'icoud.com': 'icloud.com',
    'icloud.con': 'icloud.com',
    'hotmal.com': 'hotmail.com',
    'hotmial.com': 'hotmail.com',
    'hotmail.con': 'hotmail.com',
    'outlok.com': 'outlook.com',
    'outllok.com': 'outlook.com',
    'outlook.con': 'outlook.com',
    'comast.net': 'comcast.net',
    'comcast.con': 'comcast.net',
    'sbcglbal.net': 'sbcglobal.net',
    'aol.con': 'aol.com',
    'protonmal.com': 'protonmail.com',
});

const TLD_TYPO_MAP = Object.freeze({
    '.con': '.com',
    '.cpm': '.com',
    '.vom': '.com',
    '.cmo': '.com',
    '.ocm': '.com',
});

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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
    if (!localPart || !originalDomain) return null;

    if (Object.prototype.hasOwnProperty.call(DOMAIN_TYPO_MAP, originalDomain)) {
        const suggestedDomain = DOMAIN_TYPO_MAP[originalDomain];
        return {
            suggestedEmail: `${localPart}@${suggestedDomain}`,
            originalDomain,
            suggestedDomain,
        };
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
