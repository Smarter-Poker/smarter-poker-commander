/**
 * Commander Tier Configuration - Single Source of Truth
 * ═══════════════════════════════════════════════════════
 * Defines features, nav permissions, and limits for each tier.
 * Used by both frontend (sidebar gating) and backend (API gating).
 */

// ─────────────────────────────────────────────────────────────────────
// PRICING (owner decision, 2026-12-30)
// Home Game: $1 a month for the first 3 months, then $29/month. Charity
// $199/month and Club $299/month, first month $1. Payment is taken by Stripe Checkout (the World
// Hub's Stripe account) after sign-up; nothing here takes a card.
// COMMANDER_FREE_MODE was the free beta switch. It is off: prices show.
// ─────────────────────────────────────────────────────────────────────
export const COMMANDER_FREE_MODE = false;
export const COMMANDER_FREE_TAGLINE = 'Free While In Beta';
export const COMMANDER_FREE_SUBTEXT = 'No Credit Card Required';
export const COMMANDER_FIRST_MONTH_PRICE = 1;
export const COMMANDER_FIRST_MONTH_TAGLINE = 'First Month $1';

/**
 * UI helper - returns the string to display for a tier's price.
 * Returns 'Free' for every tier while COMMANDER_FREE_MODE is true.
 */
export function displayTierPrice(tier) {
    if (COMMANDER_FREE_MODE) return 'Free';
    const t = TIERS[normalizeTier(tier)];
    return t ? `$${t.price}` : '';
}

/**
 * UI helper - returns the period suffix (e.g. '/month') for a tier.
 * Returns empty string in free mode so UI shows just 'Free' without
 * an awkward '/month' after it.
 */
export function displayTierPeriod(tier) {
    if (COMMANDER_FREE_MODE) return '';
    return '/month';
}

/**
 * How many opening months a plan costs $1. The World Hub's Stripe coupon uses
 * the same numbers (its src/lib/commanderPlans.mjs).
 */
export function tierIntroMonths(tier) {
    return TIERS[normalizeTier(tier)]?.introMonths || 1;
}

/**
 * UI helper - the offer line shown under a price: 'First Month $1', or
 * 'First 3 Months $1 A Month' for a plan with a longer opening offer.
 */
export function displayTierTrialTagline(tier) {
    if (COMMANDER_FREE_MODE) return COMMANDER_FREE_TAGLINE;
    const months = tier ? tierIntroMonths(tier) : 1;
    return months > 1 ? `First ${months} Months $${COMMANDER_FIRST_MONTH_PRICE} A Month` : COMMANDER_FIRST_MONTH_TAGLINE;
}

export const TIER_NAMES = {
    HOME_GAME: 'home_game',
    CHARITY: 'charity',
    CLUB: 'club',
    ENTERPRISE: 'enterprise', // alias → treated as 'club'
};

/**
 * Normalize tier names - maps unknown/legacy tiers to valid ones.
 * 'enterprise' and any unrecognized tier get mapped to 'club' (highest).
 */
export function normalizeTier(tier) {
    if (!tier) return TIER_NAMES.HOME_GAME;
    const lower = tier.toLowerCase();
    if (TIERS[lower]) return lower;
    // Enterprise, pro, premium, etc. → treat as club (highest tier)
    if (lower === 'enterprise' || lower === 'pro' || lower === 'premium') return TIER_NAMES.CLUB;
    return TIER_NAMES.HOME_GAME; // unknown defaults to lowest
}

/**
 * Tier definitions with pricing, limits, and feature flags
 */
export const TIERS = {
    [TIER_NAMES.HOME_GAME]: {
        name: 'Home Game',
        price: 29,
        introMonths: 3,
        description: 'Perfect For Home Games And Small Private Events',
        maxTables: 5,
        maxStaff: 3,
        maxSmsPerMonth: 100,
        features: {
            // Core - all tiers
            club_page: true,
            waitlist: true,
            tournaments: true,
            members_free: true,       // Free memberships / player cards
            basic_analytics: true,
            open_cash_game: true,
            tables: true,
            qr_code: true,
            settings: true,
            staff_management: true,
            // Operations - charity + club only
            floor_map: false,
            floor_calls: false,
            dealers: false,
            dealer_rotation: false,
            kiosk: false,
            comps: false,
            promotions: false,
            staff_schedule: false,
            tv_displays: false,
            activity_feed: false,
            reports: false,
            incidents: false,
            close_day: false,
            hard_stop: false,         // Charity accounts only
            member_import: false,
            advanced_analytics: false,
            // Texas Revenue - club only
            paid_memberships: false,
            time_billing: false,
            membership_plans: false,
        },
        stripePriceEnv: 'STRIPE_HOME_GAME_PRICE_ID',
    },

    [TIER_NAMES.CHARITY]: {
        name: 'Charity',
        price: 199,
        introMonths: 1,
        description: 'Full Operations Suite For Charity Poker Rooms',
        maxTables: 15,
        maxStaff: 10,
        maxSmsPerMonth: 500,
        features: {
            // Core - all tiers
            club_page: true,
            waitlist: true,
            tournaments: true,
            members_free: true,
            basic_analytics: true,
            open_cash_game: true,
            tables: true,
            qr_code: true,
            settings: true,
            staff_management: true,
            // Operations - charity + club
            floor_map: true,
            floor_calls: true,
            dealers: true,
            dealer_rotation: true,
            kiosk: true,
            comps: true,
            promotions: true,
            staff_schedule: true,
            tv_displays: true,
            activity_feed: true,
            reports: true,
            incidents: true,
            close_day: true,
            hard_stop: true,          // Charity accounts only
            member_import: true,
            advanced_analytics: true,
            // Texas Revenue - club only
            paid_memberships: false,
            time_billing: false,
            membership_plans: false,
        },
        stripePriceEnv: 'STRIPE_CHARITY_PRICE_ID',
    },

    [TIER_NAMES.CLUB]: {
        name: 'Club',
        price: 299,
        introMonths: 1,
        description: 'Full Texas-Style Card Room With Paid Memberships & Seat Billing',
        maxTables: 999,
        maxStaff: 999,
        maxSmsPerMonth: 99999,
        features: {
            // Core - all tiers
            club_page: true,
            waitlist: true,
            tournaments: true,
            members_free: true,
            basic_analytics: true,
            open_cash_game: true,
            tables: true,
            qr_code: true,
            settings: true,
            staff_management: true,
            // Operations - charity + club
            floor_map: true,
            floor_calls: true,
            dealers: true,
            dealer_rotation: true,
            kiosk: true,
            comps: true,
            promotions: true,
            staff_schedule: true,
            tv_displays: true,
            activity_feed: true,
            reports: true,
            incidents: true,
            close_day: true,
            hard_stop: false,         // Charity accounts only - clubs and casinos do not have hard stops
            member_import: true,
            advanced_analytics: true,
            // Texas Revenue - club only
            paid_memberships: true,
            time_billing: true,
            membership_plans: true,
        },
        stripePriceEnv: 'STRIPE_CLUB_PRICE_ID',
    },
};

/**
 * Map nav routes → required feature keys
 * If a route is not listed, it's allowed for all tiers.
 */
export const NAV_ROUTE_FEATURES = {
    // ── Always allowed ──
    '/commander/dashboard': null,
    '/commander/settings': null,
    '/commander/qr-code': null,
    '/commander/docs': null,
    '/commander/install': null,

    // ── WAITLIST CARD ── (home_game core)
    '/commander/waitlist': 'waitlist',
    '/commander/waitlist/desk': 'waitlist',
    '/commander/desk-display': 'waitlist',
    '/commander/members': 'members_free',
    '/commander/kiosk': 'kiosk',                      // charity+
    '/commander/print-station': 'kiosk',              // charity+
    '/commander/member-import': 'members_free',       // all plans (Home Game, Charity, Club, Casino)
    '/commander/switchover': 'member_import',          // charity+
    '/commander/membership-plans': 'membership_plans', // club only
    '/commander/displays/waitlist': 'tv_displays',     // charity+

    // ── TOURNAMENTS CARD ── (home_game core)
    '/commander/tournaments': 'tournaments',
    '/commander/td': 'tournaments',
    '/commander/reports/tournament-results': 'reports', // charity+
    '/commander/leagues': 'tournaments',
    '/commander/tournament-controls': 'tournaments',
    '/commander/tournament-settings': 'tournaments',
    '/commander/tournament-clocks': 'tournaments',
    '/commander/tournament-leaderboards': 'tournaments',
    '/commander/clock-setup': 'tournaments',
    '/commander/tournament-maintenance': 'tournaments',
    '/commander/corporate-events': 'tournaments',

    // ── TABLES & FLOOR CARD ──
    '/commander/tables': 'tables',
    '/commander/table': 'tables',
    '/commander/table-assignments': 'floor_map',       // charity+
    '/commander/table-tablets': 'tables',              // all plans (up to 5 tables on home_game)
    '/commander/floor': 'floor_map',                   // charity+
    '/commander/open-game': 'open_cash_game',
    '/commander/must-move': 'floor_map',               // charity+
    '/commander/floor-calls': 'floor_calls',           // charity+
    '/commander/dealers': 'dealers',                   // charity+
    '/commander/dealer-rotation': 'dealer_rotation',   // charity+
    '/commander/dealer-portal': 'dealers',             // charity+
    '/commander/table-vibes': 'tables',

    // ── STAFF & OPERATIONS CARD ──
    '/commander/staff': 'staff_management',             // all plans
    '/commander/poker-room': 'staff_schedule',          // charity+
    '/commander/schedule': 'staff_schedule',             // charity+
    '/commander/time-clock': 'staff_schedule',           // charity+
    '/commander/shift-handoff': 'staff_schedule',        // charity+
    '/commander/cashier': 'reports',                     // charity+
    '/commander/time-billing': 'time_billing',           // club only
    '/commander/incidents': 'incidents',                 // charity+
    '/commander/room-presets': 'settings',
    '/commander/game-types': 'settings',

    // ── DISPLAYS & PROMOTIONS CARD ──
    '/commander/displays': 'tv_displays',               // charity+
    '/commander/lobby': 'tv_displays',                  // charity+
    '/commander/displays/tables': 'tv_displays',
    '/commander/displays/dealers': 'tv_displays',
    '/commander/displays/announcements': 'tv_displays',
    '/commander/displays/promotions': 'tv_displays',
    '/commander/displays/leaderboard': 'tv_displays',
    '/commander/displays/combined': 'tv_displays',
    '/commander/displays/service-queue': 'tv_displays',
    '/commander/displays/stream-overlay': 'tv_displays',
    '/commander/streaming': 'tv_displays',              // charity+
    '/commander/notifications': 'promotions',            // charity+
    '/commander/announcements': 'promotions',            // charity+
    '/commander/promotions': 'promotions',               // charity+
    '/commander/freerolls': 'promotions',                // charity+
    '/commander/leaderboard-builder': 'promotions',      // charity+
    '/commander/comps': 'comps',                         // charity+
    '/commander/high-hands': 'promotions',               // charity+

    // ── REPORTS & SYSTEM CARD ──
    '/commander/reports': 'reports',                     // charity+
    '/commander/enterprise': 'reports',                  // charity+
    '/commander/sar-vault': 'reports',                   // charity+ (owner/manager only via roleAccess)
    '/commander/arena-ledger': 'reports',                // charity+
    '/commander/reports/loss-prevention': 'reports',
    '/commander/reports/daily-summary': 'reports',
    '/commander/reports/revenue': 'reports',
    '/commander/reports/staff-activity': 'reports',
    '/commander/reports/player-activity': 'reports',
    '/commander/analytics': 'advanced_analytics',        // charity+
    '/commander/reports/analytics-daily': 'advanced_analytics',
    '/commander/reports/table-utilization': 'reports',
    '/commander/reports/waitlist-metrics': 'reports',
    '/commander/reports/tax-compliance': 'reports',
    '/commander/activity': 'activity_feed',              // charity+
    '/commander/churn-prediction': 'advanced_analytics', // charity+
    '/commander/close-day': 'close_day',                // charity+
    '/commander/system-info': null,                      // always allowed
    '/commander/exports': 'reports',                     // charity+
    '/commander/downloads': null,                        // always allowed
    '/commander/responsible-gaming': null,                // always allowed
    '/commander/marketplace': null,                      // always allowed
    '/commander/reputation': null,                       // always allowed
};

/**
 * Resolve the feature key governing a route (exact match or longest parent prefix).
 */
export function resolveRouteFeatureKey(route) {
    const clean = String(route || '').split('?')[0].split('#')[0];
    if (Object.prototype.hasOwnProperty.call(NAV_ROUTE_FEATURES, clean)) {
        return NAV_ROUTE_FEATURES[clean];
    }
    let bestPrefix = null;
    for (const prefix of Object.keys(NAV_ROUTE_FEATURES)) {
        if (clean.startsWith(prefix + '/') && (!bestPrefix || prefix.length > bestPrefix.length)) {
            bestPrefix = prefix;
        }
    }
    return bestPrefix ? NAV_ROUTE_FEATURES[bestPrefix] : undefined;
}

/**
 * Check if a feature is available for a given tier
 * @param {string} tier - 'home_game', 'charity', or 'club'
 * @param {string} featureKey - feature key from the features object
 * @returns {boolean}
 */
export function hasFeature(tier, featureKey) {
    const normalized = normalizeTier(tier);
    const tierConfig = TIERS[normalized];
    if (!tierConfig) return false;
    if (!featureKey) return true; // null/undefined featureKey = allowed for all
    return !!tierConfig.features[featureKey];
}

/**
 * Check if a route is accessible for a given tier
 * @param {string} tier - 'home_game', 'charity', or 'club'
 * @param {string} route - the nav route path
 * @returns {boolean}
 */
export function canAccessRoute(tier, route) {
    const featureKey = resolveRouteFeatureKey(route);
    return hasFeature(tier, featureKey);
}

/**
 * 72-Hour Live-Shift Billing Grace Mode.
 * Never freezes an open cashier drawer, player cash-out, running tournament
 * clock/payout, Close-Day Z-Report, Responsible Gaming, or tax/audit export
 * mid-shift when a club's Stripe card declines.
 */
export const LIVE_SHIFT_GRACE_MS = 72 * 60 * 60 * 1000;

export const LIVE_SHIFT_NEVER_LOCK_PREFIXES = [
    '/commander/cashier',
    '/commander/close-day',
    '/commander/shift-handoff',
    '/commander/td',
    '/commander/tournaments',
    '/commander/responsible-gaming',
    '/commander/reports/tax-compliance',
    '/commander/exports',
    '/commander/settings',
    '/commander/dashboard',
];

export function evaluateSubscriptionLiveShiftAccess({
    subscriptionStatus = 'active',
    pastDueSince = null,
    route = '',
    nowMs = Date.now(),
} = {}) {
    const status = String(subscriptionStatus || 'active').toLowerCase();
    const clean = String(route || '').split('?')[0].split('#')[0];
    const isProtectedShiftSurface = LIVE_SHIFT_NEVER_LOCK_PREFIXES.some(
        (prefix) => clean === prefix || clean.startsWith(prefix + '/')
    );

    if (status === 'active' || status === 'trialing' || COMMANDER_FREE_MODE) {
        return { allowed: true, inGrace: false, graceRemainingMs: 0, showBillingBanner: false };
    }

    const sinceMs = pastDueSince ? Date.parse(pastDueSince) : NaN;
    const elapsedMs = Number.isFinite(sinceMs) ? Math.max(0, nowMs - sinceMs) : 0;
    const inGraceWindow = (status === 'past_due' || status === 'unpaid') && elapsedMs < LIVE_SHIFT_GRACE_MS;
    const graceRemainingMs = inGraceWindow ? Math.max(0, LIVE_SHIFT_GRACE_MS - elapsedMs) : 0;

    if (inGraceWindow || isProtectedShiftSurface) {
        return {
            allowed: true,
            inGrace: inGraceWindow,
            protectedShiftContinuity: !inGraceWindow && isProtectedShiftSurface,
            graceRemainingMs,
            showBillingBanner: true,
        };
    }

    return {
        allowed: false,
        inGrace: false,
        protectedShiftContinuity: false,
        graceRemainingMs: 0,
        showBillingBanner: true,
    };
}

/**
 * Get the tier config object
 * @param {string} tier - 'home_game', 'charity', or 'club'
 * @returns {object|null}
 */
export function getTierConfig(tier) {
    const normalized = normalizeTier(tier);
    return TIERS[normalized] || null;
}

/**
 * Get the minimum tier required for a feature
 * Returns the cheapest tier that includes the feature
 */
export function getMinimumTier(featureKey) {
    const tierOrder = [TIER_NAMES.HOME_GAME, TIER_NAMES.CHARITY, TIER_NAMES.CLUB];
    for (const tier of tierOrder) {
        if (TIERS[tier].features[featureKey]) return tier;
    }
    return null;
}

/**
 * Get the upgrade target for a given tier
 */
export function getUpgradeTier(currentTier) {
    // User requested that the upgrade prompt strictly suggests the plan matching their venue type
    return normalizeTier(currentTier);
}

// PIN-only devices serve floor staff. Only personal Home Game sessions get
// the compact host navigation. Permissions still apply to every route.
export function isPersonalHomeHost(staff, known, tier) {
    return Boolean(known && tier === 'home_game' && staff?.user_id && staff.auth_type !== 'pin' && !staff.pin_verified);
}

const HOME_HOST_MENU = new Set([
    '/commander/dashboard', '/commander/tournaments', '/commander/tournament-controls',
    '/commander/tables', '/commander/waitlist/desk', '/commander/members',
    '/commander/member-import', '/commander/settings',
]);
export function homeHostMenuItem(href) {
    return HOME_HOST_MENU.has(href) && canAccessRoute('home_game', href);
}
