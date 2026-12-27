/**
 * VIP CACHE - a display hint, nothing more
 * ═══════════════════════════════════════════════════════════════════════════
 * SECURITY MODEL (read this before using any export here)
 *
 * localStorage is fully writable from devtools. Nothing in this file is, or
 * can be, an authorization decision.
 *
 *   - Before 2026-08-05 checkFeatureAccess() read localStorage['sp-vip-status']
 *     BEFORE any network call and returned hasAccess:true on a string match.
 *   - From 2026-08-05 to 2026-12-22 the cache was an "offline fallback": it
 *     granted access (flagged `degraded`) once every server path had failed,
 *     and a proof younger than five minutes skipped the server call entirely.
 *     Both still let a value on the device open a gate: write the proof, or
 *     write the proof and block the request.
 *
 * The rule since 2026-12-22: only a server answer grants access. This cache may
 * be read to DRAW something a moment early (a badge, a menu row) while the
 * server answer is on its way. It must never be read by code that decides
 * whether a feature opens. When the server cannot be reached the answer is
 * "unknown": the screen offers Try Again, which is neither a paywall for a
 * paying member nor a free pass for anybody else.
 *
 * Pinned in World Hub by __tests__/no-gate-grants-from-the-device.law.test.mjs.
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** Legacy cosmetic key. Read by badges, menus and optimistic renders. */
export const VIP_CACHE_KEY = 'sp-vip-status';

/** Structured, user-bound, expiring cache written only after server verification. */
export const VIP_PROOF_KEY = 'sp-vip-proof';

/** How long a verified VIP answer stays usable as a display hint. */
export const VIP_PROOF_TTL_MS = 24 * 60 * 60 * 1000;

function hasStorage() {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

/**
 * Record a SERVER-VERIFIED VIP answer.
 * Call this only with a value that came back from the database or from
 * /api/vip/check-status - never from another cache read.
 *
 * @param {string} userId
 * @param {boolean} isVip
 */
export function writeVipProof(userId, isVip) {
    if (!hasStorage()) return;
    try {
        // Legacy key kept in sync so badges / menus / sign-out purges keep working.
        localStorage.setItem(VIP_CACHE_KEY, String(isVip === true));
        if (isVip === true && userId) {
            localStorage.setItem(VIP_PROOF_KEY, JSON.stringify({
                u: String(userId),
                v: true,
                exp: Date.now() + VIP_PROOF_TTL_MS
            }));
        } else {
            localStorage.removeItem(VIP_PROOF_KEY);
        }
    } catch (e) {
        console.warn('[vipCache] write failed:', e?.message || e);
    }
}

/**
 * Read the display hint. Returns true ONLY for a non-expired entry bound to
 * this exact user. DISPLAY ONLY: a true result is unverified and must never
 * open a feature, skip a charge or stand in for the server's answer.
 *
 * @param {string} userId
 * @returns {boolean}
 */
export function readVipProof(userId) {
    if (!hasStorage() || !userId) return false;
    try {
        const raw = localStorage.getItem(VIP_PROOF_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.v !== true) return false;
        if (String(parsed.u) !== String(userId)) return false;
        if (!Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) {
            localStorage.removeItem(VIP_PROOF_KEY);
            return false;
        }
        return true;
    } catch (e) {
        console.warn('[vipCache] read failed:', e?.message || e);
        return false;
    }
}

/** Clear both keys. Called on sign-out and on a server answer of not-VIP. */
export function clearVipProof() {
    if (!hasStorage()) return;
    try {
        localStorage.removeItem(VIP_PROOF_KEY);
        localStorage.removeItem(VIP_CACHE_KEY);
    } catch (e) {
        console.warn('[vipCache] clear failed:', e?.message || e);
    }
}
