/**
 * Self-Service Public "Check My Rewards" API
 * GET  /api/commander/memberships/public-rewards?venue_id=...
 *      Returns venue name and active tier ladder ONLY when Earned Rewards is
 *      configured and enabled (zero member data, zero PII).
 * POST /api/commander/memberships/public-rewards  { venue_id, code }
 *      Looks up a member's own earned rewards ONLY via their card secret
 *      (`CMD-<venue_id>-<code>`) or a verified linked Smarter.Poker session.
 *      Never accepts bare member numbers or phone numbers (no enumeration).
 *      Per-venue wrong-code lockout fails closed via fn_rate_limit_blocked.
 *      The verified member's recent points activity (sessions, tournament
 *      entries, bonus adjustments, store redemptions) rides along; no staff names.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { getUser } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { parseScanPayload, escapeIlikeExact } from '../../../src/lib/commander/memberQrLookup';
import { DEFAULT_REWARD_RULES, getActiveRewardTierFields } from '../../../src/lib/commander/venueRewards';
import { normalizeSdColor } from '../../../src/lib/commander/sdPaletteRuntime';
import { nextSeasonReset } from '../../../src/lib/commander/loyaltyAwards';
import { readMemberPlayRewards } from '../../../src/lib/commander/sisterClubs';
import { loadPlayerRewardActivity } from '../../../src/lib/commander/playerRewardActivity';
import { checkRgSuppression, stripRewardsEncouragement, stripLadderEncouragement } from '../../../src/lib/commander/rgSuppression';
import { isLawfullyErasedMember } from '../../../src/lib/commander/publicMemberPassLookup';

const CARD_QR = /^CMD-(\d{1,10})-([A-Za-z0-9]{6,64})$/i;
const MISS_ENDPOINT = 'public-rewards:fail';
const MISS_MAX = 20;
const MISS_WINDOW_MINUTES = 5;
const MISS_LOCKOUT_MINUTES = 5;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('memberships/public-rewards');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function formatPublicLadder(rulesRow) {
  if (!rulesRow || !rulesRow.enabled) return null;
  const merged = { ...DEFAULT_REWARD_RULES, ...rulesRow };
  const fields = getActiveRewardTierFields(merged.tier_count);
  return {
    program_name: merged.program_name,
    points_per_hour: merged.points_per_hour,
    points_per_tournament: merged.points_per_tournament || 0,
    promo_multiplier: Number(merged.promo_multiplier || 1),
    promo_multiplier_label: merged.promo_multiplier_label || '',
    reset_cadence: merged.reset_cadence || 'lifetime',
    // Phase 3 loyalty (2026-12-14): published so players can plan around them.
    bonus_windows: Array.isArray(rulesRow.promo_schedule) ? rulesRow.promo_schedule : [],
    game_multipliers: Array.isArray(rulesRow.game_multipliers) ? rulesRow.game_multipliers : [],
    streak_days: Number(rulesRow.streak_days || 0),
    streak_bonus: Number(rulesRow.streak_bonus || 0),
    referral_bonus: Number(rulesRow.referral_bonus || 0),
    birthday_bonus: Number(rulesRow.birthday_bonus || 0),
    tier_count: merged.tier_count || 4,
    tiers: fields.map((f) => ({
      tier: f.tier,
      label: merged[f.labelKey] || f.defaultLabel,
      points: f.pointsKey ? Number(merged[f.pointsKey]) : 0,
      perk: merged[f.perkKey] || '',
      color: normalizeSdColor(merged[f.colorKey], '#1054AE'),
      comp_multiplier: f.compMultKey ? Number(merged[f.compMultKey] || 1) : 1,
      seat_fee_discount_pct: f.seatDiscKey ? Number(merged[f.seatDiscKey] || 0) : 0,
      priority_waitlist: f.priorityKey ? Boolean(merged[f.priorityKey]) : false,
    })),
  };
}

async function cardLockoutSeconds(venueId) {
  try {
    const { data, error } = await getSupabase().rpc('fn_rate_limit_blocked', {
      p_identifier: `venue:${venueId}`,
      p_endpoint: MISS_ENDPOINT,
      p_identifier_type: 'venue',
    });
    if (error) return null;
    const seconds = Number(data);
    return Number.isFinite(seconds) ? Math.max(0, seconds) : null;
  } catch {
    return null;
  }
}

async function recordCardMiss(venueId) {
  try {
    const { error } = await getSupabase().rpc('fn_rate_limit_hit', {
      p_identifier: `venue:${venueId}`,
      p_endpoint: MISS_ENDPOINT,
      p_max_requests: MISS_MAX,
      p_window_minutes: MISS_WINDOW_MINUTES,
      p_lockout_minutes: MISS_LOCKOUT_MINUTES,
      p_identifier_type: 'venue',
    });
    if (error) console.warn('[public-rewards] miss counter warning:', error.message || error);
  } catch { /* non-fatal */ }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;

  const ip = trustedClientAddress(req);
  const rl = checkMemoryRateLimit(`pubrew:${ip}`, 20, 60000);
  if (!rl?.allowed) {
    return res.status(429).json({ success: false, error: 'Too Many Requests' });
  }

  try {
    const venueIdRaw = req.method === 'GET' ? req.query?.venue_id : (req.body?.venue_id ?? req.query?.venue_id);
    const venueIdStr = String(venueIdRaw ?? '');
    if (!/^[1-9]\d{0,15}$/.test(venueIdStr) || !Number.isSafeInteger(Number(venueIdStr))) {
      return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    }
    const venueId = Number(venueIdStr);
    const db = getSupabase();

    const [{ data: venueRow, error: venueErr }, { data: rulesRow, error: rulesErr }] = await Promise.all([
      db.from('poker_venues').select('id, name, city, state, is_active, canonical_venue_id').eq('id', venueId).maybeSingle(),
      db.from('commander_venue_reward_rules').select('*').eq('venue_id', venueId).maybeSingle(),
    ]);
    if (venueErr) throw venueErr;
    if (rulesErr) throw rulesErr;
    const isJaqkDirectVenue = Number(venueRow?.id) === 1996 && venueRow?.canonical_venue_id == null;
    if (!venueRow || (venueRow.is_active === false && !isJaqkDirectVenue) || venueRow.canonical_venue_id != null) {
      return res.status(404).json({ success: false, error: 'Venue Not Found' });
    }

    const ladder = formatPublicLadder(rulesRow);
    if (ladder) {
      const zone = (await db.from('poker_venues').select('timezone').eq('id', venueId).maybeSingle()).data?.timezone || 'America/Chicago';
      ladder.season_reset = nextSeasonReset(ladder.reset_cadence, zone);
    }

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          venue: { id: venueRow.id, name: venueRow.name, city: venueRow.city || '', state: venueRow.state || '' },
          configured: Boolean(rulesRow),
          enabled: Boolean(ladder),
          ladder,
        },
      });
    }

    // POST - Member lookup via card QR secret OR signed-in linked account.
    if (!ladder) {
      return res.status(404).json({ success: false, error: 'Earned Rewards Program Is Not Active At This Venue' });
    }

    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    let member = null;

    if (rawCode) {
      const lookupCode = parseScanPayload(rawCode);
      const cardMatch = CARD_QR.exec(lookupCode || '');
      if (!cardMatch || Number(cardMatch[1]) !== venueId) {
        return res.status(401).json({
          success: false,
          error: 'Scan Your Club Member Card QR Code Or Sign In To Check Your Rewards',
        });
      }
      const locked = await cardLockoutSeconds(venueId);
      if (locked === null) {
        return res.status(503).json({ success: false, error: 'Rewards Lookup Is Temporarily Unavailable' });
      }
      if (locked > 0) {
        res.setHeader('Retry-After', String(Math.ceil(locked)));
        return res.status(429).json({ success: false, error: 'Too Many Requests' });
      }
      const { data: rows, error: qrErr } = await db
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, notes')
        .eq('venue_id', venueId)
        .ilike('qr_code', escapeIlikeExact(lookupCode))
        .limit(1);
      if (qrErr) throw qrErr;
      member = rows?.[0] || null;
      if (!member || isLawfullyErasedMember(member)) {
        await recordCardMiss(venueId);
        return res.status(404).json({ success: false, error: 'Member Card Not Recognized' });
      }
    } else {
      const user = await getUser(req, res);
      if (!user?.id) {
        return res.status(401).json({
          success: false,
          error: 'Scan Your Club Member Card QR Code Or Sign In To Check Your Rewards',
        });
      }
      const { data: rows, error: userErr } = await db
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, notes')
        .eq('venue_id', venueId)
        .eq('user_id', user.id)
        .limit(1);
      if (userErr) throw userErr;
      member = rows?.[0] || null;
      if (!member || isLawfullyErasedMember(member)) {
        return res.status(404).json({ success: false, error: 'No Linked Membership Found At This Venue' });
      }
    }

    const [{ data: rewardRow, error: rewardErr }, activity] = await Promise.all([
      readMemberPlayRewards(db, venueId, member.id),
      // Phase 4: how the balance was built, only for the member just verified.
      loadPlayerRewardActivity(db, {
        venueId,
        member,
        pointsPerTournament: rulesRow?.points_per_tournament,
        maxSessionHours: rulesRow?.max_session_hours,
      }),
    ]);
    if (rewardErr) throw rewardErr;
    const earned = Array.isArray(rewardRow) ? rewardRow[0] : rewardRow;
    // Responsible Gaming (Phase 5): a member who may not be encouraged sees
    // their own tier and points, never a next-tier nudge, promo or bonus prompt.
    // Fails closed.
    const rg = await checkRgSuppression(db, { venueId, memberId: member.id });
    const suppressed = rg.suppressed;

    return res.status(200).json({
      success: true,
      data: {
        venue: { id: venueRow.id, name: venueRow.name, city: venueRow.city || '', state: venueRow.state || '' },
        member_first_name: member.first_name || 'Member',
        rewards: earned ? (suppressed ? stripRewardsEncouragement(earned) : earned) : null,
        activity: activity.items,
        activity_unavailable: activity.unavailable,
        ladder: suppressed ? stripLadderEncouragement(ladder) : ladder,
        encouragement_suppressed: suppressed,
      },
    });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Could Not Look Up Venue Rewards' });
  }
}
