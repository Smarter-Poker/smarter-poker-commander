/**
 * GENERIC PREMIUM FEATURE GATE
 * Reusable day-pass access gate logic for any feature
 * Adapted from bankroll/premiumFeatureGate.js to support any feature_key and cost
 */

import { supabase } from '../supabase';
import { busEmit } from '../../engine/EventBus';
import { writeVipProof } from './vipCache';

/** Where the server answers the gate question. Served by World Hub. */
export const FEATURE_ACCESS_ROUTE = '/api/gates/feature-access';

/** Where a pass is bought. Served by World Hub. */
export const PASS_PURCHASE_ROUTE = '/api/gates/purchase-pass';

const ACCESS_ATTEMPTS = 3;
const ACCESS_TIMEOUT_MS = 6000;
const ACCESS_RETRY_WAIT_MS = 700;
const PURCHASE_TIMEOUT_MS = 20000;

function readSessionToken() {
    try {
        if (typeof localStorage === 'undefined') return null;
        return JSON.parse(localStorage.getItem('smarter-poker-auth') || '{}').access_token || null;
    } catch (_) {
        return null;
    }
}

/**
 * Check if user has access to a premium feature.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE SERVER DECIDES. NOTHING SAVED ON THE DEVICE CAN (2026-12-22).
 *
 * History of this function:
 *   - Before 2026-08-05 it read localStorage['sp-vip-status'] first and
 *     returned hasAccess:true on a string match.
 *   - 2026-08-05 moved the cache to the failure path, bound it to the user id
 *     and gave it 24 hours ("degraded"). That left the same door open one step
 *     further in: block the two requests in devtools, write `sp-vip-proof`, and
 *     the gate opened. It also read `is_vip` with no expiry check and read the
 *     pass table through the browser client.
 *
 * It now asks one authenticated route, FEATURE_ACCESS_ROUTE, which runs the
 * same checks in the same order as the API routes (Lifetime, VIP, the free first
 * week, an unexpired `daily_unlock_all` pass, then a pass for this feature).
 *
 * Three outcomes:
 *   hasAccess: true                  the server said yes
 *   hasAccess: false                 the server said no
 *   hasAccess: false, unknown: true  the server did not answer
 *
 * `unknown` is never a yes and never a no. A caller must offer Try Again: not
 * a paywall (a paying VIP on a slow connection is not "not VIP") and not the
 * feature (a failed read is not a pass). The cache in vipCache.js is written
 * here for badges only and is never read here.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * @param {string} userId - User UUID. Only says "somebody is signed in": the
 *   server identifies the caller from their session and never from this value.
 * @param {string} featureKey - Feature identifier (e.g., 'bankroll_pro', 'poker_near_me', 'personal_assistant')
 * @returns {Promise<{hasAccess: boolean, isVip: boolean, expiresAt: Date|null, diamonds: number, passes?: object|null, isDailyUnlock?: boolean, isTrial?: boolean, trialEndsAt?: Date|null, unknown?: boolean, error?: string}>}
 */
export async function checkFeatureAccess(userId, featureKey) {
    if (!userId) return { hasAccess: false, isVip: false, expiresAt: null, diamonds: 0 };

    const url = `${FEATURE_ACCESS_ROUTE}?featureKey=${encodeURIComponent(String(featureKey || ''))}`;

    for (let attempt = 0; attempt < ACCESS_ATTEMPTS; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, ACCESS_RETRY_WAIT_MS * attempt));
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), ACCESS_TIMEOUT_MS) : null;
        try {
            const headers = {};
            const token = readSessionToken();
            if (token) headers.Authorization = `Bearer ${token}`;
            const resp = await fetch(url, { headers, cache: 'no-store', signal: controller?.signal });
            if (!resp.ok) {
                // 401 while the session is still settling, 429, 503: the
                // server has not answered the question yet. Ask again.
                console.warn('[FeatureGate] access check not answered:', resp.status);
                continue;
            }
            const body = await resp.json();
            if (!body || (body.status !== 'granted' && body.status !== 'denied')) continue;

            const isVip = body.isVip === true;
            const hasAccess = body.status === 'granted' && body.hasAccess === true;
            // Badge hint for the next page load. Written from a server answer,
            // read by nothing that decides access.
            writeVipProof(userId, isVip);
            return {
                hasAccess,
                isVip: hasAccess && isVip,
                isDailyUnlock: hasAccess && body.reason === 'daily-pass',
                // The free first week. It opens features and is not a membership.
                isTrial: hasAccess && body.isTrial === true,
                trialEndsAt: hasAccess && body.isTrial === true && body.expiresAt ? new Date(body.expiresAt) : null,
                // A pass and the free week show a countdown. VIP does not.
                expiresAt: hasAccess && !isVip && body.expiresAt ? new Date(body.expiresAt) : null,
                diamonds: Number.isFinite(body.diamonds) ? body.diamonds : 0,
                // What the passes cost, from the server. Null when it did not say.
                passes: body.passes || null,
            };
        } catch (e) {
            console.warn('[FeatureGate] access check failed:', e?.message || e);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    return {
        hasAccess: false,
        isVip: false,
        expiresAt: null,
        diamonds: 0,
        unknown: true,
        error: 'Access Check Unavailable',
    };
}

/** The request id of a purchase nobody has answered yet, by user and pass. */
const openPurchases = new Map();

function newRequestId() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = Array.from(b, (n) => n.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Buy a pass. How long it runs is the server's answer (`durationHours`).
 *
 * THE SERVER SELLS THE PASS (2026-12-23). This used to debit the Diamonds from
 * the browser with a price the browser chose, insert the pass row itself and
 * refund when that failed. Browser roles hold neither right, so every purchase
 * was refused. It now names the pass and a request id; PASS_PURCHASE_ROUTE takes
 * the buyer from the session and the price from the database, and the debit and
 * the pass are one transaction, so there is nothing to refund.
 *
 * A purchase whose answer never arrived keeps its request id: trying again asks
 * about the same purchase and cannot charge twice.
 *
 * @param {string} userId - User UUID. Only says "somebody is signed in".
 * @param {string} featureKey - Pass key (e.g. 'bankroll_pro', 'daily_unlock_all', 'weekly_unlock_all')
 * @returns {Promise<{success: boolean, cost?: number, durationHours?: number, expiresAt?: Date, newBalance?: number, code?: string, alreadyHasAccess?: boolean, unconfirmed?: boolean, error?: string}>}
 */
export async function purchaseFeatureAccess(userId, featureKey) {
    if (!userId) return { success: false, error: 'Please Sign In First' };

    const purchase = `${userId}:${featureKey}`;
    const requestId = openPurchases.get(purchase) || newRequestId();
    openPurchases.set(purchase, requestId);

    const unconfirmed = {
        success: false,
        unconfirmed: true,
        error: 'We Could Not Confirm Your Purchase. Please Try Again. You Will Not Be Charged Twice.',
    };
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), PURCHASE_TIMEOUT_MS) : null;
    let body = null;
    try {
        const headers = { 'Content-Type': 'application/json' };
        const token = readSessionToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const resp = await fetch(PASS_PURCHASE_ROUTE, {
            method: 'POST',
            headers,
            cache: 'no-store',
            signal: controller?.signal,
            body: JSON.stringify({ featureKey, requestId }),
        });
        body = await resp.json();
        if (resp.status >= 500 || !body || typeof body.success !== 'boolean') return unconfirmed;
    } catch (e) {
        console.warn('[FeatureGate] purchase not answered:', e?.message || e);
        return unconfirmed;
    } finally {
        if (timer) clearTimeout(timer);
    }

    // The server answered. The next purchase is a new one.
    openPurchases.delete(purchase);

    if (!body.success) {
        return {
            success: false,
            code: body.code,
            error: body.error || 'This Pass Could Not Be Purchased',
            required: body.required,
            balance: body.balance,
            // Already a VIP, or the pass is running: ask the gate again.
            alreadyHasAccess: body.code === 'VIP_INCLUDED' || body.code === 'PASS_ACTIVE',
        };
    }

    // 🚌 BUS EVENT: Notify the EventBus of diamond spend + feature access change
    busEmit.diamondsSpent(body.cost, `${featureKey} ${body.durationHours > 24 ? `${body.durationHours / 24}-Day` : 'Day'} Pass`);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('feature-access-changed', { detail: { featureKey } }));
    }

    return {
        success: true,
        cost: body.cost,
        durationHours: body.durationHours,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined,
        newBalance: body.balance,
    };
}

/**
 * What each pass is called. What it COSTS is not here: prices live in the database
 * (fn_premium_pass_catalog) and arrive with the gate's answer as `passes`.
 */
export const FEATURE_CONFIG = {
    bankroll_pro: { label: 'Bankroll Manager Pro', durationHours: 24 },
    poker_near_me: { label: 'Poker Near Me Pro', durationHours: 24 },
    personal_assistant: { label: 'Personal Assistant', durationHours: 24 },
    // Watching Lives is free (2026-12-22). This pass covers going live and live chat.
    lives: { label: 'Go Live And Live Chat', durationHours: 24 },
    gto_training: { label: 'GTO Training', durationHours: 24 },
    trivia_pvp: { label: 'PvP Trivia Battles', durationHours: 24 },
    custom_avatar: { label: 'Custom Avatar Builder', durationHours: 24 },
    daily_unlock_all: { label: 'Daily All-Access Pass', durationHours: 24 }
};

// ═══════════════════════════════════════════════════════════════════════════════
// DAILY UNLOCK ALL - 24-hour access to ALL pay-as-you-go features
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Check if user has an active universal daily unlock pass
 * @param {string} userId - User UUID
 * @returns {Promise<{hasUnlock: boolean, expiresAt: Date|null}>}
 */
export async function checkDailyUnlockAll(userId) {
    if (!userId) return { hasUnlock: false, expiresAt: null };

    const now = new Date().toISOString();
    const { data, error } = await supabase
        .from('premium_feature_access')
        .select('expires_at')
        .eq('user_id', userId)
        .eq('feature_key', 'daily_unlock_all')
        .gt('expires_at', now)
        .order('expires_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (error) {
        console.warn('[DailyUnlockAll] Check error:', error.message);
    }

    if (data) {
        return { hasUnlock: true, expiresAt: new Date(data.expires_at) };
    }

    return { hasUnlock: false, expiresAt: null };
}

/**
 * Buy the 24-hour pass for ALL features. Same answers as purchaseFeatureAccess.
 * @param {string} userId - User UUID
 */
export async function purchaseDailyUnlockAll(userId) {
    return purchaseFeatureAccess(userId, 'daily_unlock_all');
}

/**
 * Buy the 7-day pass for ALL features. The server writes it under
 * 'daily_unlock_all', so everything the 24-hour pass opens, this opens.
 * @param {string} userId - User UUID
 */
export async function purchaseWeeklyUnlockAll(userId) {
    return purchaseFeatureAccess(userId, 'weekly_unlock_all');
}
