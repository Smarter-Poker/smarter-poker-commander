import { organizerId, organizerSetup, matchesOrganizer, finishOrganizer } from '../../src/lib/commander/organizerSetup';
// pages/api/commander/create-subscription.js
import { randomUUID } from 'node:crypto';
import { createClient } from '../../src/lib/supabaseServerClient';
import Stripe from 'stripe';
import { checkMemoryRateLimit } from '../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../src/lib/trustedClientAddress';
import { normalizeThemeChoice, normalizeVenueThemeConfig } from '@smarter-poker/commander-shared/lib/commander/themeMode';
import {
  parseRewardRules,
  buildDefaultMembershipPlans,
  validateMembershipPlansSetup,
} from '../../src/lib/commander/venueRewards';

export function buildInitialVenueThemeConfig(rawTheme) {
  return normalizeVenueThemeConfig({ default_theme: normalizeThemeChoice(rawTheme) });
}
import { COMMANDER_FREE_MODE, TIERS, tierIsFree, evaluateSubscriptionLiveShiftAccess } from '../../src/lib/commander/tierConfig';
export { evaluateSubscriptionLiveShiftAccess };

export const OPERATOR_DPA_VERSION = '2026-12-25';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { signupNetworkRefusal } from '../../src/lib/commander/signupNetwork';
import { noteWrite } from '../../src/lib/commander/writeGuard';
import { setDeskKey } from '../../src/lib/commander/deskCustomizationWrite';
import { callBilling } from '../../src/lib/commander/billingRelay';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { verifyPhoneProof } from '../../src/lib/commander/phoneProof';
import { ensureVenueSocialPage } from '../../src/lib/commander/clubAccountLink';
import { invalidateCommanderStaffCache } from '../../src/lib/commander/auth';
import { clearVenueTimeZoneCache } from '../../src/lib/commander/venueTimeZone';
import {
  isClubJaqkDemoEmail,
  JAQK_OUTREACH_TOKEN_RE,
  readOutreachCookieToken,
  notifyWorldHubCommanderTrialProvisioned,
} from '../../src/lib/commander/clubJaqkDemo24x7';
// Note: No auth guard - this route is called during REGISTRATION before any session exists.
// It creates the user account itself, so no pre-existing auth is possible.
// What it may NOT do is attach a room that already has an owner to the caller:
// see resolveVenueClaim below (2026-12-08).

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('create-subscription');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// 2026-07-25 audit fix: lazy, guarded Stripe construction. `new Stripe(undefined)`
// throws at import, 500ing the whole registration route even in free mode
// where Stripe is never used.
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

// 2026-07-25 audit fix: single trial-length constant - UI copy promises a
// 14-day trial but this file previously hardcoded 30 days in three places.
const TRIAL_DAYS = 14;

const TIER_PRICES = {
  home_game: {
    price: TIERS.home_game.price,
    priceId: process.env.STRIPE_HOME_GAME_PRICE_ID || 'price_home_game',
  },
  charity: {
    price: TIERS.charity.price,
    priceId: process.env.STRIPE_CHARITY_PRICE_ID || 'price_charity',
  },
  club: {
    price: TIERS.club.price,
    priceId: process.env.STRIPE_CLUB_PRICE_ID || 'price_club',
  },
};

// 2026-12-10 (security leftovers): a dead `findUserByEmail` helper that paged
// through every account with the service-role key (GoTrue admin list, up to
// 5,000 users) was removed. Nothing called it; registration identifies the
// caller only from a verified bearer token or the account it creates.

const VENUE_TAKEN_MESSAGE = 'This Venue Is Already Registered On Club Commander. Sign In As Its Owner, Or Contact Support At admin@smarter.poker.';

/**
 * Decide whether the room named in a registration may be attached to the
 * caller (2026-12-08).
 *
 * Registration finds an existing `poker_venues` row by exact name + street
 * address. Until this date a hit was simply taken over: `claimed_by`, the
 * subscription's `owner_id` and billing fields were rewritten and an owner
 * staff row was inserted for whoever sent the request, signed in or not. The
 * only refusal in front of it matched the address narrowed by the caller's own
 * city and state, so a wrong city skipped it.
 *
 * The decision is now made here, on the SAME rows the lookup returns, so no
 * other input can route around it:
 *   - no row            -> a new room (the caller creates it);
 *   - an unclaimed row  -> a directory listing nobody runs yet: no
 *                          `claimed_by`, not flagged `is_claimed`, no
 *                          subscription row and no staff rows. It may be
 *                          claimed, and the claim itself is a conditional
 *                          update (`claimed_by IS NULL`) so two racing
 *                          registrations cannot both win;
 *   - a claimed row     -> only its current owner, signed in (callerId comes
 *                          from a verified bearer token, never the body), may
 *                          re-run registration for it. Everyone else gets 409.
 * A read that fails, or more than one matching row, refuses: "could not tell"
 * is never "allowed".
 *
 * Returns { venue: null } | { venue, owned: boolean } | { refuse: { status, body } }.
 */
export async function resolveVenueClaim(sb, { name, address, callerId, venueId = null }) {
  const dbError = { refuse: { status: 500, body: { error: 'Database Error' } } };
  const taken = { refuse: { status: 409, body: { error: VENUE_TAKEN_MESSAGE, code: 'VENUE_ALREADY_CLAIMED' } } };
  const hasExplicitVenueId = venueId !== null && venueId !== undefined && String(venueId).trim() !== '';
  const parsedVenueId = hasExplicitVenueId && /^\d+$/.test(String(venueId).trim())
    ? Number.parseInt(String(venueId).trim(), 10)
    : null;

  if (hasExplicitVenueId && (parsedVenueId == null || parsedVenueId <= 0)) {
    return {
      refuse: {
        status: 400,
        body: { error: 'Invalid Venue ID', code: 'INVALID_VENUE_ID' },
      },
    };
  }

  let rows = null;
  let error = null;
  if (parsedVenueId != null && parsedVenueId > 0) {
    const byId = await sb
      .from('poker_venues')
      .select('id, claimed_by, is_claimed, is_active, is_suppressed, canonical_venue_id, commander_activated_at, email, phone, website, poker_tables, games_offered, address, city, state, zip')
      .eq('id', parsedVenueId)
      .limit(2);
    rows = byId.data;
    error = byId.error;
  } else {
    if (!address) return { venue: null };
    const byNameAddr = await sb
      .from('poker_venues')
      .select('id, claimed_by, is_claimed, is_active, is_suppressed, canonical_venue_id, commander_activated_at, email, phone, website, poker_tables, games_offered, address, city, state, zip')
      .eq('name', name)
      .eq('address', address)
      .limit(5);
    rows = byNameAddr.data;
    error = byNameAddr.error;
  }
  if (error) {
    console.error('[create-subscription] Venue lookup error:', error.message || error);
    return dbError;
  }
  if (!rows || rows.length === 0) {
    if (hasExplicitVenueId) {
      return {
        refuse: {
          status: 404,
          body: { error: 'Poker Near Me Listing Not Found', code: 'VENUE_NOT_FOUND' },
        },
      };
    }
    return { venue: null };
  }
  if (rows.length > 1) return taken;
  const venue = rows[0];

  if (venue.is_suppressed === true || venue.is_active === false || venue.canonical_venue_id != null) {
    return {
      refuse: {
        status: 409,
        body: {
          error: 'This Poker Near Me Listing Is Inactive Or Merged And Cannot Be Claimed.',
          code: 'VENUE_INELIGIBLE',
        },
      },
    };
  }

  const [subsRes, staffRes] = await Promise.all([
    sb.from('commander_subscriptions').select('id, owner_id').eq('venue_id', venue.id).limit(20),
    sb.from('commander_staff').select('id, user_id, linked_user_id, role, is_active').eq('venue_id', venue.id).limit(1000),
  ]);
  if (subsRes.error || staffRes.error) {
    console.error('[create-subscription] Venue ownership lookup error:', (subsRes.error || staffRes.error).message || subsRes.error || staffRes.error);
    return dbError;
  }
  const subs = subsRes.data || [];
  const staff = staffRes.data || [];

  const claimed = Boolean(venue.claimed_by) || venue.is_claimed === true || subs.length > 0 || staff.length > 0;
  if (!claimed) return { venue, owned: false };

  // Claimed: the caller must be signed in and must be the owner by EVERY
  // marker the room carries. A subscription with no owner, or a room that is
  // only flagged claimed, belongs to nobody this route can identify: refuse.
  if (!callerId) return taken;
  const markers = [];
  if (venue.claimed_by) markers.push(venue.claimed_by);
  for (const sub of subs) markers.push(sub.owner_id || null);
  if (markers.length > 0) {
    if (!markers.every((m) => m && String(m) === String(callerId))) return taken;
    return { venue, owned: true };
  }
  const holdsOwnerRow = staff.some((row) => row.role === 'owner' && row.is_active === true
    && (String(row.user_id || '') === String(callerId) || String(row.linked_user_id || '') === String(callerId)));
  if (!holdsOwnerRow) return taken;
  return { venue, owned: true };
}

// Bounds on the public registration form (CMD-H, 2026-12-10). The route needs
// no sign-in, and `clubInfo.tables` drove a loop that built and inserted one
// table row per number given: a request asking for 100,000,000 tables
// exhausted the function's memory. The Register page offers 1 to 200 tables.
export const MAX_REGISTER_TABLES = 200;
const REGISTER_TEXT_LIMITS = Object.freeze({
  name: 120, address: 200, city: 80, state: 40, zip: 20, phone: 40, email: 254, website: 300, defaultTheme: 16,
});

/** Error message for an out-of-bounds registration form, or null. Pure. */
export function registrationFieldError({ clubInfo = {}, ownerInfo = {}, rewardsSetup = null, membershipPlansSetup = null, testedSetupHandoff = null } = {}) {
  const tooLong = (v, max) => v !== undefined && v !== null && (typeof v !== 'string' || v.trim().length > max);
  for (const [key, max] of Object.entries(REGISTER_TEXT_LIMITS)) {
    if (tooLong(clubInfo[key], max)) return `Club ${key.charAt(0).toUpperCase() + key.slice(1)} Is Too Long`;
  }
  if (tooLong(ownerInfo.name, 120)) return 'Owner Name Is Too Long';
  if (tooLong(ownerInfo.email, 254)) return 'Email Is Too Long';
  if (tooLong(ownerInfo.phone, 40)) return 'Phone Is Too Long';
  if (ownerInfo.password !== undefined && ownerInfo.password !== null
      && (typeof ownerInfo.password !== 'string' || ownerInfo.password.length > 128)) return 'Password Is Too Long';
  if (clubInfo.tables !== undefined && clubInfo.tables !== null && clubInfo.tables !== '') {
    const n = Number(clubInfo.tables);
    if (!Number.isInteger(n) || n < 0 || n > MAX_REGISTER_TABLES) return `Number Of Tables Must Be 0 To ${MAX_REGISTER_TABLES}`;
  }
  if (clubInfo.gamesOffered !== undefined && clubInfo.gamesOffered !== null) {
    if (!Array.isArray(clubInfo.gamesOffered) || clubInfo.gamesOffered.length > 30
        || clubInfo.gamesOffered.some((g) => typeof g !== 'string' || g.length > 40)) return 'Games Offered Must Be A Short List';
  }
  if (rewardsSetup !== undefined && rewardsSetup !== null) {
    if (typeof rewardsSetup !== 'object' || Array.isArray(rewardsSetup)) {
      return 'Invalid Earned Rewards Settings';
    }
    if (rewardsSetup.wantRewards !== undefined && typeof rewardsSetup.wantRewards !== 'boolean') {
      return 'Invalid Earned Rewards Selection';
    }
    if (rewardsSetup.wantRewards === true) {
      const parsed = parseRewardRules({ ...(rewardsSetup.rules || {}), enabled: true });
      if (!parsed) {
        return 'Enter A Valid Earned Rewards Configuration With Increasing Tier Thresholds';
      }
    }
  }
  const plansErr = validateMembershipPlansSetup(membershipPlansSetup);
  if (plansErr) return plansErr;
  if (testedSetupHandoff !== undefined && testedSetupHandoff !== null) {
    if (typeof testedSetupHandoff !== 'object' || Array.isArray(testedSetupHandoff)) {
      return 'Invalid Tested Setup Handoff';
    }
    if (
      testedSetupHandoff.stakesSummary !== undefined
      && testedSetupHandoff.stakesSummary !== null
      && (typeof testedSetupHandoff.stakesSummary !== 'string' || testedSetupHandoff.stakesSummary.length > 200)
    ) {
      return 'Tested Stakes Summary Is Too Long';
    }
  }
  return null;
}

function computeBuyinsForStakes(stakes, shortCode) {
  const clean = String(stakes || '').replace(/\$/g, '').trim();
  if (clean === '1/2') return { min_buyin: 100, max_buyin: 300 };
  if (clean === '1/3') return { min_buyin: 100, max_buyin: 500 };
  if (clean === '2/2') return { min_buyin: 200, max_buyin: 1000 };
  if (clean === '1/2/5') return { min_buyin: 200, max_buyin: 1000 };
  if (clean === '2/5') return { min_buyin: 300, max_buyin: 1500 };
  if (clean === '2/5/10') return { min_buyin: 500, max_buyin: 2500 };
  if (clean === '5/10') return shortCode === 'MIX'
    ? { min_buyin: 500, max_buyin: 3000 }
    : { min_buyin: 1000, max_buyin: 5000 };
  const nums = clean
    .split('/')
    .map((p) => Number(p.replace(/[^0-9.]/g, '')))
    .filter((n) => Number.isFinite(n) && n > 0);
  const bb = nums.length > 0 ? nums[nums.length - 1] : 2;
  return {
    min_buyin: Math.max(40, Math.round(bb * 50)),
    max_buyin: Math.max(200, Math.round(bb * 200)),
  };
}

function resolveVariantMeta(rawVariant) {
  const norm = String(rawVariant || '').trim().toUpperCase();
  if (!norm || norm === 'NLH' || norm === 'NLHE' || norm === 'HOLDEM' || norm === "HOLD'EM") {
    return { short_code: 'NLH', baseName: 'No Limit Holdem', max_players: 9 };
  }
  if (norm === 'PLO' || norm === 'OMAHA') {
    return { short_code: 'PLO', baseName: 'Pot Limit Omaha', max_players: 9 };
  }
  if (norm === 'PLO5' || norm === '5-CARD PLO') {
    return { short_code: 'PLO5', baseName: 'Five Card PLO', max_players: 8 };
  }
  if (norm === 'BIG O' || norm === 'BIGO' || norm === 'BIG_O') {
    return { short_code: 'BIGO', baseName: 'Big O', max_players: 8 };
  }
  if (norm === 'MIX' || norm === 'MIXED' || norm === 'HORSE') {
    return { short_code: 'MIX', baseName: 'Mixed Game', max_players: 8 };
  }
  if (norm === 'LHE' || norm === 'LIMIT') {
    return { short_code: 'LHE', baseName: 'Limit Holdem', max_players: 9 };
  }
  const cleanCode = norm.replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'NLH';
  return { short_code: cleanCode, baseName: norm.slice(0, 40), max_players: 9 };
}

export function parseTestedStakesSummaryToGameTypes(stakesSummary, venueId) {
  const fallbackTokens = ['1/2 NLH', '2/5 NLH', '2/2 PLO'];
  const rawTokens = typeof stakesSummary === 'string' && stakesSummary.trim()
    ? stakesSummary.split(/\s*(?:\+|,|;|\||&)\s*/).map((t) => t.trim()).filter(Boolean)
    : [];

  const parseTokens = (tokens) => {
    const parsed = [];
    const seen = new Set();
    for (const tok of tokens) {
      const mLeadStakes = tok.match(/^\$?(\d+(?:\s*\/\s*\$?\d+)+)\s+([A-Za-z][A-Za-z0-9 _'-]*)$/);
      const mLeadGame = !mLeadStakes
        ? tok.match(/^([A-Za-z][A-Za-z0-9 _'-]*?)\s+\$?(\d+(?:\s*\/\s*\$?\d+)+)$/)
        : null;
      if (!mLeadStakes && !mLeadGame) continue;
      const rawStakes = mLeadStakes ? mLeadStakes[1] : mLeadGame[2];
      const rawGame = mLeadStakes ? mLeadStakes[2] : mLeadGame[1];
      const cleanStakes = rawStakes.replace(/\$/g, '').replace(/\s+/g, '').slice(0, 40);
      if (!cleanStakes) continue;
      const meta = resolveVariantMeta(rawGame);
      const dedupeKey = `${meta.short_code}:${cleanStakes}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const buyins = computeBuyinsForStakes(cleanStakes, meta.short_code);
      parsed.push({
        venue_id: venueId,
        name: `${meta.baseName} ${cleanStakes}`.slice(0, 80),
        short_code: meta.short_code,
        stakes: cleanStakes,
        min_buyin: buyins.min_buyin,
        max_buyin: buyins.max_buyin,
        max_players: meta.max_players,
        is_active: true,
        sort_order: parsed.length + 1,
      });
    }
    return parsed;
  };

  const customRows = parseTokens(rawTokens);
  return customRows.length > 0 ? customRows : parseTokens(fallbackTokens);
}

export function buildBaselineTestedTournamentTemplates(venueId) {
  const mkBlindStructure = (durationMins) => [
    { level: 1, small_blind: 100, big_blind: 200, ante: 200, duration_minutes: durationMins },
    { level: 2, small_blind: 200, big_blind: 300, ante: 300, duration_minutes: durationMins },
    { level: 3, small_blind: 200, big_blind: 400, ante: 400, duration_minutes: durationMins },
    { level: 4, small_blind: 300, big_blind: 600, ante: 600, duration_minutes: durationMins },
    { level: 5, small_blind: 400, big_blind: 800, ante: 800, duration_minutes: durationMins },
    { level: 6, small_blind: 500, big_blind: 1000, ante: 1000, duration_minutes: durationMins },
    { level: 7, small_blind: 600, big_blind: 1200, ante: 1200, duration_minutes: durationMins },
    { level: 8, small_blind: 800, big_blind: 1600, ante: 1600, duration_minutes: durationMins },
    { level: 9, small_blind: 1000, big_blind: 2000, ante: 2000, duration_minutes: durationMins },
    { level: 10, small_blind: 1500, big_blind: 3000, ante: 3000, duration_minutes: durationMins },
    { level: 11, small_blind: 2000, big_blind: 4000, ante: 4000, duration_minutes: durationMins },
    { level: 12, small_blind: 3000, big_blind: 6000, ante: 6000, duration_minutes: durationMins },
  ];
  const payoutLadder = [
    { place: 1, percentage: 40 },
    { place: 2, percentage: 25 },
    { place: 3, percentage: 17 },
    { place: 4, percentage: 11 },
    { place: 5, percentage: 7 },
  ];
  return [
    {
      venue_id: venueId,
      name: 'Daily Deepstack NLH',
      tournament_type: 'deepstack',
      buyin_amount: 150,
      buyin_fee: 25,
      starting_chips: 25000,
      late_registration_levels: 6,
      allows_rebuys: true,
      allows_addon: false,
      blind_structure: mkBlindStructure(20),
      payout_structure: payoutLadder,
      settings: { variant: 'nlh', seeded_from_tested_handoff: true },
    },
    {
      venue_id: venueId,
      name: 'Nightly Bounty Turbo',
      tournament_type: 'bounty',
      buyin_amount: 120,
      buyin_fee: 20,
      starting_chips: 20000,
      late_registration_levels: 6,
      allows_rebuys: true,
      allows_addon: false,
      blind_structure: mkBlindStructure(15),
      payout_structure: payoutLadder,
      settings: { variant: 'nlh', bounty_amount: 50, seeded_from_tested_handoff: true },
    },
  ];
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }


    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    // Rate limit: 3 subscription attempts per minute per IP
    const ip = trustedClientAddress(req);
    const rl = checkMemoryRateLimit(`sub:${ip}`, 3, 60000);
    if (!rl.allowed) { return res.status(429).json({ error: 'Too Many Requests. Please Try Again Shortly.' }); }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { paymentMethodId, selectedTier, existingAccount } = body;
    const clubInfo = body.clubInfo && typeof body.clubInfo === 'object' ? { ...body.clubInfo } : {};
    const ownerInfo = body.ownerInfo && typeof body.ownerInfo === 'object' ? { ...body.ownerInfo } : {};

    const invited = Object.hasOwn(body, 'organizer');
    let organizerUser = null;
    let reservation = null;
    const pending = () => res.status(409).json({ code: 'ORGANIZER_PENDING', error: 'Refresh To Check Setup Status' });
    if (invited) {
      if (!organizerId(body.organizer) || existingAccount !== true || paymentMethodId || ownerInfo.password
          || body.termsAccepted !== true || body.dpaAccepted !== true || body.dpaVersion !== OPERATOR_DPA_VERSION
          || typeof clubInfo.name !== 'string' || !clubInfo.name.trim()) {
        return res.status(400).json({ error: 'Invalid Organizer Registration' });
      }
      // The private organizer contact is never the public listing contact.
      clubInfo.email = null;
      if (selectedTier === 'home_game') {
        Object.assign(clubInfo, { address: '', zip: '', website: '', phone: '', tables: '' });
        if (typeof clubInfo.city !== 'string' || typeof clubInfo.state !== 'string' || !clubInfo.city.trim() || !clubInfo.state.trim()) {
          return res.status(400).json({ error: 'City And State Are Required' });
        }
      }
    }

    if (isClubJaqkDemoEmail(ownerInfo.email) || isClubJaqkDemoEmail(clubInfo.email)) {
      return res.status(403).json({
        error: 'Subscription Creation Is Disabled For The Club JAQK Sample Account',
        demo_protected: true,
      });
    }
    const demoAuthHeader = String(req.headers?.authorization || '');
    if (demoAuthHeader.startsWith('Bearer ')) {
      const demoBearer = demoAuthHeader.slice(7).trim();
      if (demoBearer) {
        const { data: demoBearerData, error: demoBearerErr } = await getSupabase().auth.getUser(demoBearer);
        if (!demoBearerErr && demoBearerData?.user && isClubJaqkDemoEmail(demoBearerData.user.email)) {
          return res.status(403).json({
            error: 'Subscription Creation Is Disabled For The Club JAQK Sample Account',
            demo_protected: true,
          });
        }
      }
    }
    const rawRewardsSetup = body.rewardsSetup;
    const rawMembershipPlansSetup = body.membershipPlansSetup;
    const rewardsSetup = rawRewardsSetup && typeof rawRewardsSetup === 'object' && !Array.isArray(rawRewardsSetup)
      ? rawRewardsSetup
      : null;
    const membershipPlansSetup = rawMembershipPlansSetup && typeof rawMembershipPlansSetup === 'object' && !Array.isArray(rawMembershipPlansSetup)
      ? rawMembershipPlansSetup
      : null;
    // Defense-in-depth: while COMMANDER_FREE_MODE is on, billing is waived
    // regardless of what the client sent. Never reach Stripe for these users
    // even if a malicious caller sets skipPayment=false in the body.
    // 2026-12-07: no card is ever taken here. Payment is Stripe Checkout,
    // opened through the World Hub after the room exists (checkoutUrl below).
    // Before this, a caller who sent skipPayment=false with pricing on could
    // reach a branch that marked a room 'active' with nothing paid.
    const skipPayment = true;
    void COMMANDER_FREE_MODE;
    const tier = selectedTier || body.tier;

    if (!tier || !TIER_PRICES[tier]) {
      return res.status(400).json({ error: 'Invalid Subscription Tier' });
    }

    const signupFieldError = registrationFieldError({
      clubInfo,
      ownerInfo,
      rewardsSetup: rawRewardsSetup,
      membershipPlansSetup: rawMembershipPlansSetup,
      testedSetupHandoff: body.testedSetupHandoff,
    });
    if (signupFieldError) {
      return res.status(400).json({ error: signupFieldError, code: 'VALIDATION_ERROR' });
    }

    const dpaExplicitlyProvided =
      body.dpaAccepted !== undefined
      || body.dpa_accepted !== undefined
      || body.dpaVersion !== undefined
      || body.dpa_version !== undefined
      || body.requireDpaAcceptance === true;
    const dpaAccepted = body.dpaAccepted === true || body.dpa_accepted === true;
    if (dpaExplicitlyProvided && !dpaAccepted) {
      return res.status(400).json({
        error: 'Please Accept The Operator SaaS & Data Processing Agreement (DPA), TCPA SMS Compliance Terms, And Government ID Custody Terms.',
        code: 'DPA_ACCEPTANCE_REQUIRED',
      });
    }

    // CMD-H 2026-12-10: a new account is created with its phone confirmed, so
    // the phone must carry the proof verify-sms signs when the code checks
    // out. Before, the confirmation rested on the Register page's word.
    if (!existingAccount && !verifyPhoneProof(ownerInfo.phone, ownerInfo.phone_proof)) {
      return res.status(400).json({
        error: 'Please Verify Your Phone Number With The Code We Text You, Then Try Again.',
        code: 'PHONE_NOT_VERIFIED',
      });
    }

    let userId = null;
    let venueId = null;
    let createdUser = false;
    let createdVenue = false;
    let claimedExistingVenue = false;
    let existingVenueRollbackSnapshot = null;

    const doRollback = async () => {
      // A timed-out write can already be committed. Never delete an invited
      // venue or release its reservation on an ambiguous acknowledgement.
      if (invited) return;
      try {
        if (createdVenue && venueId) {
          console.warn('[Rollback] Deleting orphaned venue:', venueId);
          noteWrite(await getSupabase().from('poker_venues').delete().eq('id', venueId), 'create-subscription:poker_venues.delete');
          clearVenueTimeZoneCache(venueId);
        } else if (claimedExistingVenue && venueId && userId) {
          console.warn('[Rollback] Reverting claimed existing venue:', venueId);
          noteWrite(await getSupabase().from('poker_venues').update({
            claimed_by: null,
            claimed_at: null,
            is_claimed: false,
            commander_enabled: false,
            commander_tier: null,
            commander_activated_at: existingVenueRollbackSnapshot?.commander_activated_at ?? null,
            registration_completed_at: null,
            onboarding_step: null,
            ...(existingVenueRollbackSnapshot ? {
              email: existingVenueRollbackSnapshot.email ?? null,
              phone: existingVenueRollbackSnapshot.phone ?? null,
              website: existingVenueRollbackSnapshot.website ?? null,
              poker_tables: existingVenueRollbackSnapshot.poker_tables ?? null,
              games_offered: existingVenueRollbackSnapshot.games_offered ?? null,
              address: existingVenueRollbackSnapshot.address ?? null,
              city: existingVenueRollbackSnapshot.city ?? null,
              state: existingVenueRollbackSnapshot.state ?? null,
              zip: existingVenueRollbackSnapshot.zip ?? null,
            } : {}),
          }).eq('id', venueId).eq('claimed_by', userId), 'create-subscription:poker_venues.unclaim');
          clearVenueTimeZoneCache(venueId);
        }
        if (createdUser && userId) {
          console.warn('[Rollback] Deleting orphaned user:', userId);
          await getSupabase().auth.admin.deleteUser(userId);
        }
      } catch (rollbackErr) {
        console.error('[Rollback Failed]', rollbackErr);
      }
    };

    try {
      const email = ownerInfo.email?.toLowerCase().trim();
      if (!email) {
        return res.status(400).json({ error: 'Email Is Required' });
      }

      // ─── Duplicate prevention: check if this email already has an active Commander subscription ──
      // MULTI-CLUB (2026-08-19): this gate previously blocked ALL second
      // venues, contradicting the additional-venue logic further down (free
      // trial check + "additional venue" payment requirement). It now only
      // applies to the NEW-ACCOUNT path. The existing-account path is
      // authenticated below (valid Supabase session whose email must match),
      // so a signed-in owner may legitimately add another club; pricing for
      // the additional venue is enforced by the free-trial/payment logic.
      if (!existingAccount) {
        const { data: existingEmailSub, error: existingEmailSubErr } = await getSupabase()
          .from('commander_subscriptions')
          .select('id, status, venue:poker_venues(name)')
          .eq('billing_email', email)
          .in('status', ['active', 'trialing'])
          .limit(1);

        if (existingEmailSubErr) {
          console.error('[create-subscription] Existing email subscription check error:', existingEmailSubErr.message || existingEmailSubErr);
          return res.status(500).json({ error: 'Database Error' });
        }

        if (existingEmailSub && existingEmailSub.length > 0) {
          const venueName = existingEmailSub[0].venue?.name || 'A Venue';
          return res.status(400).json({
            error: `An Active Club Commander Account Already Exists For ${email} (${venueName}). Please Sign In To Add Another Venue.`
          });
        }
      }

      // ─── Duplicate prevention: check if a Commander venue already exists at this address ──
      // Scope duplicate address check by city + state as well so identical street
      // addresses in different cities/states do not falsely collide.
      const hasAddress = clubInfo.address && clubInfo.address.trim();
      if (hasAddress) {
        let addrQuery = getSupabase()
          .from('poker_venues')
          .select('id, name')
          .eq('address', clubInfo.address.trim())
          .eq('commander_enabled', true);
        if (clubInfo.city && clubInfo.city.trim()) {
          addrQuery = addrQuery.ilike('city', clubInfo.city.trim());
        }
        if (clubInfo.state && clubInfo.state.trim()) {
          addrQuery = addrQuery.ilike('state', clubInfo.state.trim());
        }
        const { data: existingAddrVenue } = await addrQuery.limit(1);
        const requestedVenueIdEarly = req.body?.venue_id ?? req.body?.venueId ?? clubInfo?.venue_id ?? null;
        const isOwnerReclaimingSameVenue = existingAccount
          && requestedVenueIdEarly != null
          && existingAddrVenue?.[0]?.id != null
          && String(existingAddrVenue[0].id) === String(requestedVenueIdEarly).trim();

        if (existingAddrVenue && existingAddrVenue.length > 0 && !isOwnerReclaimingSameVenue) {
          return res.status(400).json({
            error: `A Club Commander Venue Already Exists At This Address (${existingAddrVenue[0].name}). Please Sign In Instead.`
          });
        }
      }



      if (existingAccount) {
        // ─── Path A: Existing account ──────────────────────────────────
        // 2026-07-25 audit fix (P1): this path previously linked a venue,
        // subscription, and owner-staff role to ANY account by email - and
        // overwrote that account's user_metadata - with zero authentication.
        // It now requires a valid Supabase session for that same account.
        const authHeader = req.headers.authorization || '';
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
        if (!bearer) {
          return res.status(401).json({
            error: 'Please Sign In To Your Smarter.Poker Account First, Then Complete Commander Registration.',
            code: 'AUTH_REQUIRED'
          });
        }
        const { data: authData, error: authErr } = await getSupabase().auth.getUser(bearer);
        const authedUser = authData?.user;
        if (authErr || !authedUser) {
          return res.status(401).json({ error: 'Your Session Has Expired. Please Sign In Again.', code: 'AUTH_REQUIRED' });
        }
        if ((authedUser.email || '').toLowerCase().trim() !== email) {
          return res.status(403).json({
            error: 'The Signed-In Account Does Not Match The Email Entered. Sign In With That Account Or Use Its Email.',
            code: 'EMAIL_MISMATCH'
          });
        }
        if (invited) {
          const setup = await organizerSetup(getSupabase(), authedUser, body.organizer);
          if (setup?.started) return pending();
          if (!matchesOrganizer(setup, body)) return res.status(403).json({ error: 'Invitation Unavailable' });
          organizerUser = authedUser;
          ownerInfo.name = setup.name;
          ownerInfo.phone = setup.phone;
        }
        userId = authedUser.id;
      }

      // ─── Room ownership gate (before ANY write, including account creation) ──
      // userId is set here only on the signed-in path; a new-account caller is
      // anonymous and can never be the owner of a room that already has one.
      const venueAddress = clubInfo.address?.trim() || null;
      const venueCity = clubInfo.city?.trim() || null;
      const venueState = clubInfo.state?.trim() || null;
      const venueZip = clubInfo.zip?.trim() || null;
      const requestedVenueId = req.body?.venue_id ?? req.body?.venueId ?? clubInfo?.venue_id ?? null;
      const claim = await resolveVenueClaim(getSupabase(), {
        name: clubInfo.name,
        address: venueAddress,
        callerId: existingAccount ? userId : null,
        venueId: requestedVenueId,
      });
      if (claim.refuse) return res.status(claim.refuse.status).json(claim.refuse.body);
      const existingVenue = claim.venue;

      if (invited && existingVenue && (!claim.owned || existingVenue.id !== body.venue_id || existingVenue.claimed_by !== userId)) {
        return res.status(409).json({ error: VENUE_TAKEN_MESSAGE, code: 'VENUE_ALREADY_CLAIMED' });
      }
      if (existingAccount && !invited) {
        // Update their metadata to include venue_owner role
        try {
          await getSupabase().auth.admin.updateUserById(userId, {
            user_metadata: {
              full_name: ownerInfo.name,
              phone: ownerInfo.phone,
              role: 'venue_owner',
            }
          });
        } catch (e) { console.warn('[create-subscription] Metadata update non-critical error:', e.message); }
      } else if (!existingAccount) {
        // ─── Path B: New account - create user ─────────────────────────
        // A new account asks the banned-network rule first: admin.createUser
        // skips the Auth hook every public signup runs (signupNetwork.js).
        const refusal = await signupNetworkRefusal(getSupabase(), req.headers);
        if (refusal) return res.status(refusal.status).json(refusal.body);

        const password = ownerInfo.password || ('Tmp' + require('crypto').randomBytes(12).toString('base64url') + 'X1!');

        const { data: authData, error: authError } = await getSupabase().auth.admin.createUser({
          email,
          password,
          email_confirm: false, // Wait for user to verify email
          phone_confirm: true,  // Phone verified via Twilio in Step 1!
          user_metadata: {
            full_name: ownerInfo.name,
            phone: ownerInfo.phone,
            role: 'venue_owner'
          }
        });

        if (!authError && authData?.user) {
          userId = authData.user.id;
          createdUser = true;

          // Defer email verification trigger until after Stripe payment succeeds (moved to end of file)
        } else if (authError?.message?.toLowerCase().includes('already') ||
          authError?.message?.toLowerCase().includes('exists') ||
          authError?.message?.toLowerCase().includes('registered')) {
          // 2026-07-25 audit fix (P1): do NOT silently link the existing
          // account here - that let anyone claim a venue under a victim's
          // email by "registering" with it. Route them through the
          // authenticated existing-account path instead.
          return res.status(400).json({
            error: 'An Account With This Email Already Exists. Please Check Existing Account, Sign In, And Try Again.',
            code: 'ACCOUNT_EXISTS'
          });
        } else {
          // Unexpected error
          console.warn('createUser error:', authError?.message);
          return res.status(400).json({
            error: `Registration Issue: ${authError?.message || 'Unknown Error'}. Please Contact Support At admin@smarter.poker.`
          });
        }
      }

      // ─── 2. Create or claim the venue ──────────────────────────────
      // existingVenue was resolved, and its ownership decided, above.
      // Pre-check any existing subscription row on an already-claimed room so
      // an unpaid re-registration cannot upgrade tier or reset a consumed trial.
      let preExistingVenueSub = null;
      if (existingVenue && claim.owned) {
        const { data: preSub, error: preSubErr } = await getSupabase()
          .from('commander_subscriptions')
          .select('id, owner_id, status, tier, monthly_price, trial_ends_at, stripe_customer_id, stripe_subscription_id, features, updated_at')
          .eq('venue_id', existingVenue.id)
          .maybeSingle();
        if (preSubErr) {
          console.error('[create-subscription] Pre-check subscription lookup error:', preSubErr.message || preSubErr);
          await doRollback();
          return res.status(500).json({ error: 'Database Error' });
        }
        preExistingVenueSub = preSub || null;
        if (preExistingVenueSub && (!preExistingVenueSub.owner_id || String(preExistingVenueSub.owner_id) !== String(userId))) {
          await doRollback();
          return res.status(409).json({ error: VENUE_TAKEN_MESSAGE, code: 'VENUE_ALREADY_CLAIMED' });
        }
        const hasUpfrontCard = Boolean(
          paymentMethodId
          && process.env.STRIPE_SECRET_KEY
          && TIER_PRICES[tier]?.priceId
          && !['price_home_game', 'price_charity', 'price_club'].includes(TIER_PRICES[tier].priceId)
        );
        if (
          preExistingVenueSub
          && !hasUpfrontCard
          && !COMMANDER_FREE_MODE
          && preExistingVenueSub.tier
          && tier !== preExistingVenueSub.tier
          && (tier === 'club' || (TIER_PRICES[tier]?.price || 0) > (TIER_PRICES[preExistingVenueSub.tier]?.price || 0))
        ) {
          await doRollback();
          return res.status(402).json({
            error: 'An Existing Subscription Already Exists For This Venue. Upgrade Your Tier Through Stripe Billing In Settings.',
            code: 'UNPAID_TIER_UPGRADE_REFUSED',
          });
        }
      }

      if (invited) {
        if (preExistingVenueSub) return pending();
        reservation = await organizerSetup(getSupabase(), organizerUser, body.organizer, true);
        if (!matchesOrganizer(reservation, body) || reservation.started) return pending();
      }

      if (existingVenue) {
        venueId = existingVenue.id;
        existingVenueRollbackSnapshot = {
          commander_activated_at: existingVenue.commander_activated_at ?? null,
          email: existingVenue.email ?? null,
          phone: existingVenue.phone ?? null,
          website: existingVenue.website ?? null,
          poker_tables: existingVenue.poker_tables ?? null,
          games_offered: existingVenue.games_offered ?? null,
          address: existingVenue.address ?? null,
          city: existingVenue.city ?? null,
          state: existingVenue.state ?? null,
          zip: existingVenue.zip ?? null,
        };
        const nowIso = new Date().toISOString();
        const parsedTables = Number.parseInt(clubInfo.tables, 10);
        const effectiveVenueTier = (claim.owned && preExistingVenueSub?.tier)
          ? preExistingVenueSub.tier
          : tier;
        // Never overwrite existing PNM directory metadata with empty/null form values.
        const venuePatch = {
          is_claimed: true,
          commander_enabled: true,
          commander_tier: effectiveVenueTier,
          ...(!existingVenue.commander_activated_at ? { commander_activated_at: nowIso } : {}),
          ...(clubInfo.email && String(clubInfo.email).trim()
            ? { email: String(clubInfo.email).trim() }
            : (!invited && !existingVenue.email && email ? { email } : {})),
          registration_completed_at: nowIso,
          onboarding_step: 5,
          ...(clubInfo.phone && String(clubInfo.phone).trim() ? { phone: String(clubInfo.phone).trim() } : {}),
          ...(clubInfo.website && String(clubInfo.website).trim() ? { website: String(clubInfo.website).trim() } : {}),
          ...(Number.isInteger(parsedTables) && parsedTables > 0 ? { poker_tables: parsedTables } : {}),
          ...(Array.isArray(clubInfo.gamesOffered) && clubInfo.gamesOffered.length > 0 ? { games_offered: clubInfo.gamesOffered } : {}),
          ...(venueAddress ? { address: venueAddress } : {}),
          ...(venueCity ? { city: venueCity } : {}),
          ...(venueState ? { state: venueState.toUpperCase() } : {}),
          ...(venueZip ? { zip: venueZip } : {}),
        };
        if (claim.owned) {
          // The caller already owns this room: refresh its details, never
          // its owner.
          const update = getSupabase().from('poker_venues').update(venuePatch).eq('id', venueId);
          if (invited) {
            const verified = await update.eq('claimed_by', userId).eq('is_active', true)
              .is('canonical_venue_id', null).is('retired_at', null).select('id').maybeSingle();
            if (verified.error || verified.data?.id !== venueId) return pending();
          } else {
            noteWrite(await update, 'create-subscription:poker_venues.update');
          }
        } else {
          // Unclaimed directory listing: the claim is one conditional update,
          // so a second registration racing this one finds nothing to take.
          const { data: claimedRows, error: claimErr } = await getSupabase()
            .from('poker_venues')
            .update({ ...venuePatch, claimed_by: userId, claimed_at: nowIso })
            .eq('id', venueId)
            .is('claimed_by', null)
            .select('id');
          if (claimErr || !claimedRows || claimedRows.length !== 1) {
            if (claimErr) console.error('[create-subscription] Venue claim error:', claimErr.message || claimErr);
            await doRollback();
            return res.status(409).json({ error: VENUE_TAKEN_MESSAGE, code: 'VENUE_ALREADY_CLAIMED' });
          }
          claimedExistingVenue = true;
        }
      } else {
        const resolvedVenueType = tier === 'charity'
          ? 'charity'
          : tier === 'home_game'
            ? 'home_game'
            : 'poker_room';
        const venueInsert = {
          name: clubInfo.name,
          phone: clubInfo.phone || (invited ? null : ownerInfo.phone),
          email: invited ? null : clubInfo.email || email,
          ...(reservation?.listing.groupId ? { home_group_id: reservation.listing.groupId } : {}),
          website: clubInfo.website || null,
          poker_tables: parseInt(clubInfo.tables) || null,
          games_offered: clubInfo.gamesOffered,
          venue_type: resolvedVenueType,
          // A home is never a public room: its games are listed by their own group,
          // without an address or a phone number.
          ...(tier === 'home_game' ? { is_suppressed: true } : {}),
          is_active: true,
          is_claimed: true,
          claimed_by: userId,
          claimed_at: new Date().toISOString(),
          commander_enabled: true,
          commander_tier: tier,
          commander_activated_at: new Date().toISOString(),
          registration_completed_at: new Date().toISOString(),
          onboarding_step: 5,
          source: 'self_registration'
        };
        // Address fields: city/state have NOT NULL constraints, always provide defaults
        if (venueAddress) venueInsert.address = venueAddress;
        if (venueZip) venueInsert.zip = venueZip;
        venueInsert.city = venueCity || '';
        venueInsert.state = venueState || '';
        venueInsert.country = reservation?.listing.country || 'US';

        const { data: newVenue, error: venueError } = await getSupabase()
          .from('poker_venues')
          .insert(venueInsert)
          .select()
          .maybeSingle();

        if (venueError) {
          console.warn('Venue creation error:', venueError);
          await doRollback();
          return res.status(400).json({ error: 'Failed To Create Venue: ' + venueError.message });
        }

        if (!newVenue) {
          await doRollback();
          return res.status(500).json({ error: 'Venue Creation Returned No Data' });
        }

        venueId = newVenue.id;
        createdVenue = true;
      }

      if (venueId) {
        clearVenueTimeZoneCache(venueId);
      }

      // ─── Free Trial Eligibility Check (Anti-Fraud) ───────────────────
      const { data: pastSubs, error: pastSubsErr } = await getSupabase()
        .from('commander_subscriptions')
        .select('id')
        .eq('owner_id', userId)
        .limit(1);

      if (pastSubsErr) {
        console.error('[create-subscription] Past subscription check error:', pastSubsErr.message || pastSubsErr);
        await doRollback();
        return res.status(500).json({ error: 'Database Error' });
      }

      const hasUsedFreeTrial = pastSubs && pastSubs.length > 0;

      // ─── 3. Stripe (if paying) ───────────────────────────────────────
      let stripeCustomerId = null;
      let stripeSubscriptionId = null;

      // SECURITY: Payment is required ONLY IF they have already used their free trial
      // AND billing is not waived via COMMANDER_FREE_MODE / skipPayment.
      const hasRealStripeConfig = process.env.STRIPE_SECRET_KEY &&
        TIER_PRICES[tier].priceId &&
        !['price_home_game', 'price_charity', 'price_club'].includes(TIER_PRICES[tier].priceId);

      // Home games are free (2026-12-31): active at once, no trial to run out, no checkout.
      const freePlan = tierIsFree(tier);
      const requiresPaymentNow = hasUsedFreeTrial && !skipPayment && !COMMANDER_FREE_MODE && !freePlan;

      if (requiresPaymentNow && hasRealStripeConfig) {
        if (!paymentMethodId) {
           await doRollback();
           return res.status(400).json({ error: 'Free Trial Already Used. A Valid Payment Method Is Required To Activate An Additional Venue.' });
        }
        
        const customer = await stripe.customers.create({
          email,
          name: ownerInfo.name,
          phone: ownerInfo.phone,
          payment_method: paymentMethodId,
          invoice_settings: { default_payment_method: paymentMethodId },
          metadata: { venue_id: venueId.toString(), user_id: userId },
        });

        stripeCustomerId = customer.id;

        const subscription = await stripe.subscriptions.create({
          customer: customer.id,
          items: [{ price: TIER_PRICES[tier].priceId }],
          payment_settings: {
            payment_method_types: ['card'],
            save_default_payment_method: 'on_subscription',
          },
          metadata: { venue_id: venueId.toString(), tier },
        });

        stripeSubscriptionId = subscription.id;
      } else if (hasRealStripeConfig && paymentMethodId) {
          // They opted to provide a card upfront anyway
          const customer = await stripe.customers.create({
            email,
            name: ownerInfo.name,
            phone: ownerInfo.phone,
            payment_method: paymentMethodId,
            invoice_settings: { default_payment_method: paymentMethodId },
            metadata: { venue_id: venueId.toString(), user_id: userId },
          });
  
          stripeCustomerId = customer.id;
  
          const subscription = await stripe.subscriptions.create({
            customer: customer.id,
            items: [{ price: TIER_PRICES[tier].priceId }],
            trial_period_days: 30, // 30 day trial if they provide card upfront
            payment_settings: {
              payment_method_types: ['card'],
              save_default_payment_method: 'on_subscription',
            },
            metadata: { venue_id: venueId.toString(), tier },
          });
  
          stripeSubscriptionId = subscription.id;
      }

      // ─── 4. Commander subscription record ────────────────────────────
      const { data: existingSub, error: existingSubErr } = preExistingVenueSub
        ? { data: preExistingVenueSub, error: null }
        : await getSupabase()
          .from('commander_subscriptions')
          .select('id, owner_id, status, tier, monthly_price, trial_ends_at, stripe_customer_id, stripe_subscription_id, features, updated_at')
          .eq('venue_id', venueId)
          .maybeSingle();

      if (existingSubErr) {
        console.error('[create-subscription] Existing subscription lookup error:', existingSubErr.message || existingSubErr);
        await doRollback();
        return res.status(500).json({ error: 'Database Error' });
      }

      const dpaAcceptedAt = dpaAccepted ? new Date().toISOString() : null;
      const dpaRecord = dpaAccepted
        ? {
            dpa_accepted_at: dpaAcceptedAt,
            dpa_version: OPERATOR_DPA_VERSION,
            terms_accepted_by: userId,
            tcpa_sms_compliance_accepted: true,
            gov_id_custody_accepted: true,
          }
        : null;

      let subscriptionData;

      if (invited && existingSub) return pending();
      if (existingSub) {
        // Never rewrite the owner of an existing subscription from this route.
        // resolveVenueClaim already required owner_id === userId; a row that
        // appeared since then with another owner is a takeover attempt or a
        // race, and is refused.
        if (!existingSub.owner_id || String(existingSub.owner_id) !== String(userId)) {
          await doRollback();
          return res.status(409).json({ error: VENUE_TAKEN_MESSAGE, code: 'VENUE_ALREADY_CLAIMED' });
        }

        // H-02: Never allow unauthenticated/unpaid overwriting of an existing
        // subscription row back to `status: 'trialing'`, extending `trial_ends_at`
        // to +14 days, or upgrading `tier` (e.g. to 'club') without a verified
        // Stripe subscription. Preserves `past_due` (and its 72h live-shift grace),
        // `canceled`, `expired`, `trialing`, and `active` state as-is.
        const existingTier = existingSub.tier || tier;
        if (
          !stripeSubscriptionId
          && !COMMANDER_FREE_MODE
          && existingSub.tier
          && tier !== existingSub.tier
          && (tier === 'club' || (TIER_PRICES[tier]?.price || 0) > (TIER_PRICES[existingSub.tier]?.price || 0))
        ) {
          await doRollback();
          return res.status(402).json({
            error: 'An Existing Subscription Already Exists For This Venue. Upgrade Your Tier Through Stripe Billing In Settings.',
            code: 'UNPAID_TIER_UPGRADE_REFUSED',
          });
        }

        const existingFeatures = (existingSub.features && typeof existingSub.features === 'object' && !Array.isArray(existingSub.features))
          ? existingSub.features
          : null;
        const mergedFeatures = dpaRecord
          ? { ...(existingFeatures || {}), ...dpaRecord }
          : existingFeatures;

        const preservedUpdate = {
          ...(stripeSubscriptionId ? {
            tier,
            status: 'trialing',
            monthly_price: TIER_PRICES[tier].price,
          } : {
            tier: existingTier,
            status: existingSub.status || 'trialing',
            ...(existingSub.monthly_price !== undefined && existingSub.monthly_price !== null
              ? { monthly_price: existingSub.monthly_price }
              : {}),
          }),
          ...(stripeCustomerId ? { stripe_customer_id: stripeCustomerId } : {}),
          ...(stripeSubscriptionId ? { stripe_subscription_id: stripeSubscriptionId } : {}),
          billing_email: email,
          billing_name: ownerInfo.name,
          ...(mergedFeatures ? { features: mergedFeatures } : {}),
        };

        const { data: updatedSub, error: updatedSubErr } = await getSupabase()
          .from('commander_subscriptions')
          .update(preservedUpdate)
          .eq('id', existingSub.id)
          .eq('owner_id', userId)
          .select()
          .maybeSingle();
        if (updatedSubErr) {
          console.error('[create-subscription] Subscription update error:', updatedSubErr.message || updatedSubErr);
          await doRollback();
          return res.status(500).json({ error: 'Failed To Update Subscription' });
        }
        subscriptionData = updatedSub || { ...existingSub, ...preservedUpdate };
      } else {
        const initialTrialEndsAt = !freePlan && (stripeSubscriptionId || !requiresPaymentNow)
          ? new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString()
          : null;
        const initialStatus = freePlan
          ? 'active'
          : (requiresPaymentNow && !stripeSubscriptionId ? 'past_due' : 'trialing');
        const { data: newSub, error: subError } = await getSupabase()
          .from('commander_subscriptions')
          .insert({
            venue_id: venueId,
            owner_id: userId,
            tier,
            status: initialStatus,
            stripe_customer_id: stripeCustomerId,
            stripe_subscription_id: stripeSubscriptionId,
            monthly_price: TIER_PRICES[tier].price,
            billing_email: email,
            billing_name: ownerInfo.name,
            billing_address: { city: venueCity || '', state: venueState || '', country: 'US' },
            trial_ends_at: initialTrialEndsAt,
            ...(dpaRecord ? { features: {
              ...dpaRecord,
              ...(invited ? { organizer_invite_id: body.organizer } : {}),
            } } : {}),
          })
          .select()
          .maybeSingle();

        if (subError) {
          console.warn('Subscription creation error:', subError);
          await doRollback();
          return res.status(500).json({ error: 'Failed To Create Subscription' });
        }
        if (!newSub) {
          await doRollback();
          return res.status(500).json({ error: 'Subscription Creation Returned No Data' });
        }
        // set_tier_features_on_insert replaces the entire features object.
        // Keep all server-assigned tier entitlements, and compare the fresh
        // row before restoring the receipt. Never update tier in this write.
        if (invited && newSub.features?.organizer_invite_id !== body.organizer) {
          const features = { ...newSub.features, ...dpaRecord, organizer_invite_id: body.organizer };
          const restore = getSupabase().from('commander_subscriptions')
            .update({ features }).eq('id', newSub.id).eq('owner_id', userId)
            .eq('venue_id', venueId).eq('tier', tier);
          if (newSub.updated_at) restore.eq('updated_at', newSub.updated_at);
          const { data: saved, error: receiptError } = await restore.select('features').maybeSingle();
          if (receiptError || saved?.features?.organizer_invite_id !== body.organizer
              || saved.features.dpa_version !== OPERATOR_DPA_VERSION) return pending();
        }
        subscriptionData = newSub;
      }

      // ─── 5. Staff record (owner role) ────────────────────────────────
      // 2026-07-25 audit fix: the previous insert used columns that don't
      // exist on commander_staff (name/status, and permissions as an array),
      // so it silently failed and owners never got a staff row. Write the
      // real columns and populate BOTH user link columns (user_id and
      // linked_user_id) so every auth helper finds the row.
      const { data: existingStaff, error: existingStaffErr } = await getSupabase()
        .from('commander_staff')
        .select('id, linked_user_id')
        .eq('venue_id', venueId)
        .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
        .limit(1)
        .maybeSingle();

      if (existingStaffErr) {
        console.error('[create-subscription] Existing staff lookup failed:', existingStaffErr.message || existingStaffErr);
      } else if (!existingStaff) {
        const { error: staffInsertError } = await getSupabase().from('commander_staff').insert({
          venue_id: venueId,
          user_id: userId,
          linked_user_id: userId,
          display_name: ownerInfo.name,
          email,
          phone: ownerInfo.phone,
          role: 'owner',
          permissions: {},
          is_active: true,
        });
        if (staffInsertError) {
          console.warn('[create-subscription] owner staff insert failed:', staffInsertError.message);
        }
      } else if (!existingStaff.linked_user_id) {
        noteWrite(await getSupabase().from('commander_staff')
          .update({ linked_user_id: userId })
          .eq('id', existingStaff.id), 'create-subscription:commander_staff.update');
      }

      if (invited && !await finishOrganizer(getSupabase(), body.organizer, userId, venueId)) return pending();

      invalidateCommanderStaffCache({
        staffId: existingStaff?.id,
        userId,
        venueId,
      });

      // ─── 5.5 Auto-provision tables ─────────────────────────────────
      const tableCount = parseInt(clubInfo.tables) || 0;
      if (tableCount > 0) {
        try {
          // Check how many tables already exist for this venue
          const { data: existingTables, error: existingTablesErr } = await getSupabase()
            .from('commander_tables')
            .select('table_number')
            .eq('venue_id', venueId)
                .limit(100);
          if (existingTablesErr) throw existingTablesErr;
          const existingNumbers = new Set((existingTables || []).map(t => t.table_number));

          // Create missing tables (default 9-max, available status)
          const tablesToInsert = [];
          for (let i = 1; i <= tableCount; i++) {
            if (!existingNumbers.has(i)) {
              tablesToInsert.push({
                venue_id: venueId,
                table_number: i,
                table_name: `Table ${i}`,
                max_seats: 9,
                status: 'available',
              });
            }
          }
          if (tablesToInsert.length > 0) {
            noteWrite(await getSupabase().from('commander_tables').insert(tablesToInsert), 'create-subscription:commander_tables.insert');
          }
        } catch (e) {
          console.warn('Table auto-provision error (non-critical):', e.message);
        }
      }

      // ─── 5.6 Initial venue appearance / theme preference (best-effort) ──
      // Only seed theme_config when creating or claiming a new room; never
      // overwrite an already-owned room's saved theme/kiosk/display/schedule
      // overrides on re-registration. Writes go through the row-locked atomic
      // fn_commander_desk_patch RPC (setDeskKey) so sibling desk_customization
      // keys (credentials, pins, vault/markers/fills) can never be clobbered.
      const isExistingOwnedVenue = Boolean(existingVenue && claim?.owned);
      const rawDefaultTheme = typeof clubInfo?.defaultTheme === 'string' ? clubInfo.defaultTheme.trim() : '';
      if (!isExistingOwnedVenue && rawDefaultTheme && venueId) {
        try {
          const requestedDefaultTheme = normalizeThemeChoice(rawDefaultTheme);
          const initialThemeConfig = buildInitialVenueThemeConfig(requestedDefaultTheme);
          const themeWriteResult = await setDeskKey(getSupabase(), {
            venueId,
            path: ['tc_config', 'theme_config'],
            value: initialThemeConfig,
            updatedBy: userId,
          });
          noteWrite(themeWriteResult, 'create-subscription:commander_venue_settings.theme_config', { venueId });
        } catch (e) {
          console.warn('[create-subscription] theme_config init failed (non-critical):', e?.message || e);
        }
      }

      if (!isExistingOwnedVenue && dpaRecord && venueId) {
        try {
          const dpaWriteResult = await setDeskKey(getSupabase(), {
            venueId,
            path: ['tc_config', 'operator_dpa'],
            value: dpaRecord,
            updatedBy: userId,
          });
          noteWrite(dpaWriteResult, 'create-subscription:commander_venue_settings.operator_dpa', { venueId });
        } catch (e) {
          console.warn('[create-subscription] operator_dpa init failed (non-critical):', e?.message || e);
        }
      }

      // ─── 5.65 Carry-over tested cash stakes & blind templates handoff (best-effort) ─
      const rawTestedHandoff = body.testedSetupHandoff;
      if (
        !isExistingOwnedVenue
        && venueId
        && rawTestedHandoff
        && typeof rawTestedHandoff === 'object'
        && !Array.isArray(rawTestedHandoff)
      ) {
        const cleanStakesSummary =
          typeof rawTestedHandoff.stakesSummary === 'string' && rawTestedHandoff.stakesSummary.trim()
            ? rawTestedHandoff.stakesSummary.trim().slice(0, 180)
            : '$1/$2 NLH + $2/$5 NLH + $2/$2 PLO + Daily Deepstack';
        const preloadTemplates = rawTestedHandoff.preloadTemplates === true;
        try {
          const handoffWriteRes = await setDeskKey(getSupabase(), {
            venueId,
            path: ['tc_config', 'tested_setup_handoff'],
            value: {
              carry_setup: Boolean(rawTestedHandoff.carrySetup !== false),
              preload_templates: preloadTemplates,
              stakes_summary: cleanStakesSummary,
              applied_at: new Date().toISOString(),
            },
            updatedBy: userId,
          });
          noteWrite(handoffWriteRes, 'create-subscription:commander_venue_settings.tested_setup_handoff', { venueId });
        } catch (e) {
          console.warn('[create-subscription] tested_setup_handoff init failed (non-critical):', e?.message || e);
        }

        if (preloadTemplates) {
          try {
            const { count: existingGtCount, error: existingGtErr } = await getSupabase()
              .from('commander_game_types')
              .select('id', { count: 'exact', head: true })
              .eq('venue_id', venueId);
            if (!existingGtErr && !existingGtCount) {
              const parsedGameTypes = parseTestedStakesSummaryToGameTypes(cleanStakesSummary, venueId);
              const { error: gtInsErr } = await getSupabase()
                .from('commander_game_types')
                .insert(parsedGameTypes);
              if (gtInsErr) {
                console.warn('[create-subscription] default game_types seed warning:', gtInsErr.message || gtInsErr);
              }
            }
          } catch (e) {
            console.warn('[create-subscription] default game_types seed skipped:', e?.message || e);
          }

          try {
            const { count: existingTtCount, error: existingTtErr } = await getSupabase()
              .from('commander_tournament_templates')
              .select('id', { count: 'exact', head: true })
              .eq('venue_id', venueId);
            if (!existingTtErr && !existingTtCount) {
              const baselineTemplates = buildBaselineTestedTournamentTemplates(venueId);
              const { error: ttInsErr } = await getSupabase()
                .from('commander_tournament_templates')
                .insert(baselineTemplates);
              if (ttInsErr) {
                console.warn('[create-subscription] baseline tournament_templates seed warning:', ttInsErr.message || ttInsErr);
              }
            }
          } catch (e) {
            console.warn('[create-subscription] baseline tournament_templates seed skipped:', e?.message || e);
          }
        }
      }
      // ─── 5.7 Opt-in Earned Venue Rewards setup (only when owner opts in) ──
      // Never write a rewards row when the owner declined or skipped setup:
      // absence of a row keeps Earned Venue Rewards hidden until configured.
      let rewardsConfigured = false;
      const initialRewardRules = !isExistingOwnedVenue && rewardsSetup?.wantRewards === true
        ? parseRewardRules({ ...(rewardsSetup.rules || {}), enabled: true })
        : null;
      if (initialRewardRules && venueId) {
        try {
          const rewardsWriteResult = await getSupabase()
            .from('commander_venue_reward_rules')
            .insert({
              venue_id: venueId,
              ...initialRewardRules,
              revision: randomUUID(),
            })
            .select('venue_id')
            .maybeSingle();
          noteWrite(rewardsWriteResult, 'create-subscription:commander_venue_reward_rules.insert', { venueId });
          if (!rewardsWriteResult.error && rewardsWriteResult.data) {
            rewardsConfigured = true;
          }
        } catch (e) {
          console.warn('[create-subscription] reward rules init failed (non-critical):', e?.message || e);
        }
      }

      // ─── 5.8 Paid Membership Plans setup & Day-1 seeding ──────────────
      // Club rooms default to Paid Memberships ON (seeded immediately so even
      // non-manager staff see plans on Day 1); Home Games & Charity rooms
      // default to Paid Memberships OFF unless the owner opts in during setup.
      let paidMembershipsEnabled = typeof membershipPlansSetup?.paidMembershipsEnabled === 'boolean'
        ? membershipPlansSetup.paidMembershipsEnabled
        : (tier === 'club');
      let membershipPlansSeeded = false;
      if (!isExistingOwnedVenue && venueId) {
        // Persist explicit preference when supplied or when opting out (true is the implicit default).
        if (membershipPlansSetup !== null || paidMembershipsEnabled === false) {
          try {
            const paidFlagRes = await setDeskKey(getSupabase(), {
              venueId,
              path: ['tc_config', 'paid_memberships_enabled'],
              value: paidMembershipsEnabled,
              updatedBy: userId,
            });
            noteWrite(paidFlagRes, 'create-subscription:commander_venue_settings.paid_memberships_enabled', { venueId });
          } catch (e) {
            console.warn('[create-subscription] paid_memberships_enabled init failed (non-critical):', e?.message || e);
          }
        }
        if (paidMembershipsEnabled) {
          try {
            const { count: existingPlanCount, error: existingPlanErr } = await getSupabase()
              .from('commander_membership_plans')
              .select('id', { count: 'exact', head: true })
              .eq('venue_id', venueId);
            if (existingPlanErr) {
              console.warn('[create-subscription] existing plans count warning:', existingPlanErr.message || existingPlanErr);
            } else if (!existingPlanCount) {
              const initialPlans = buildDefaultMembershipPlans(venueId, membershipPlansSetup?.prices || {});
              const seedRes = await getSupabase()
                .from('commander_membership_plans')
                .insert(initialPlans);
              noteWrite(seedRes, 'create-subscription:commander_membership_plans.insert', { venueId });
              if (!seedRes?.error) membershipPlansSeeded = true;
            }
          } catch (e) {
            console.warn('[create-subscription] membership plans seed failed (non-critical):', e?.message || e);
          }
        }
      }

      // ─── 6. Social Hub page (best-effort) ────────────────────────────
      let provisionedSocialPage = null;
      if (tier !== 'home_game') {
        try {
          const socialRes = await ensureVenueSocialPage(getSupabase(), {
            venueId,
            venueName: clubInfo.name,
            ownerUserId: userId,
            city: venueCity || null,
            state: venueState || null,
            country: 'US',
            phone: (clubInfo.phone && String(clubInfo.phone).trim())
              ? String(clubInfo.phone).trim()
              : (invited || existingVenue ? null : (ownerInfo.phone || null)),
            website: clubInfo.website || null,
          });
          if (socialRes?.socialPage?.id) {
            provisionedSocialPage = socialRes.socialPage;
          }
          if (!socialRes?.ok) {
            console.warn(
              '[create-subscription] Social page provisioning warning:',
              socialRes?.error?.message || socialRes?.error || socialRes?.action || 'unknown',
            );
          }
        } catch (e) {
          console.warn('[create-subscription] Social page provisioning warning:', e?.message || e);
        }
      }
      void provisionedSocialPage;

      // ─── 7. Welcome email (best-effort) ──────────────────────────────
      try {
        await fetch(`${process.env.NEXT_PUBLIC_APP_URL}/api/email/send-welcome`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-secret': process.env.ADMIN_ROUTE_SECRET || '',
          },
          body: JSON.stringify({
            to: email, name: ownerInfo.name, clubName: clubInfo.name,
            tier, loginUrl: `${process.env.NEXT_PUBLIC_APP_URL}/commander/login`
          })
        });
      } catch (e) { console.warn('[App] Handled exception:', e?.message || e); }

      // ─── 8. Trigger Supabase Email Verification (New Users Only) ─────
      if (createdUser && email) {
        try {
          await getSupabase().auth.resend({ type: 'signup', email });
          console.log(`[create-subscription] Sent verification email to ${email}`);
        } catch (e) {
          console.warn('[create-subscription] Failed to send verification email:', e.message);
        }
      }

      // ─── 9. Stripe Checkout for the plan ($1 first month) ───────────────
      // Best-effort: the room exists either way, and Plan & Billing in
      // Settings opens the same Checkout later.
      let checkoutUrl = null;
      if (!freePlan) try {
        const checkout = await callBilling({ action: 'checkout', venue_id: venueId, tier, email, first_month: true });
        if (checkout.ok) checkoutUrl = checkout.url;
        else console.warn('[create-subscription] checkout not opened:', checkout.error);
      } catch (e) {
        console.warn('[create-subscription] checkout not opened:', e?.message || e);
      }

      const liveShiftAccess = evaluateSubscriptionLiveShiftAccess({
        subscriptionStatus: subscriptionData?.status || 'trialing',
        pastDueSince: subscriptionData?.updated_at || null,
      });

      const rawBodyOutreachToken = typeof req.body?.outreachToken === 'string'
        ? req.body.outreachToken.trim()
        : '';
      const rawCookieHeader = typeof req.headers?.cookie === 'string'
        ? req.headers.cookie
        : Array.isArray(req.headers?.cookie)
          ? req.headers.cookie.join('; ')
          : '';
      const cookieOutreachToken = rawCookieHeader ? readOutreachCookieToken(rawCookieHeader) : '';
      const resolvedOutreachToken =
        rawBodyOutreachToken && JAQK_OUTREACH_TOKEN_RE.test(rawBodyOutreachToken)
          ? rawBodyOutreachToken
          : cookieOutreachToken && JAQK_OUTREACH_TOKEN_RE.test(cookieOutreachToken)
            ? cookieOutreachToken
            : null;
      if (resolvedOutreachToken || venueId) {
        await notifyWorldHubCommanderTrialProvisioned({
          outreachToken: resolvedOutreachToken,
          venueId,
          organizationName: typeof clubInfo.name === 'string' ? clubInfo.name.trim() : null,
          tier,
        }).catch(() => null);
      }

      // ─── Done ────────────────────────────────────────────────────────
      return res.status(200).json({
        checkoutUrl,
        success: true,
        venueId,
        userId,
        subscriptionId: subscriptionData?.id,
        stripeCustomerId,
        stripeSubscriptionId,
        rewardsConfigured,
        paidMembershipsEnabled,
        membershipPlansSeeded,
        liveShiftAccess,
        dpaAcceptedAt: dpaRecord?.dpa_accepted_at || null,
        dpaVersion: dpaRecord?.dpa_version || null,
        trialEndsAt: subscriptionData?.trial_ends_at !== undefined
          ? subscriptionData.trial_ends_at
          : new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString()
      });

    } catch (error) {
      console.warn('Registration error:', error);
      
      // ─── ROLLBACK ORPHANED RECORDS ───
      if (typeof doRollback === 'function') {
        await doRollback();
      }
      
      return res.status(500).json({ error: 'Registration Failed. Please Try Again.' });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
