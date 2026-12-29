// @ts-check
/**
 * Unified Online-To-Live Club Arena <-> Club Commander Loyalty & Comp Tier Flywheel API (P3-24 / P9-07)
 * GET /api/commander/loyalty/arena-flywheel
 *
 * Supports dual authentication:
 *   1. Player Bearer session (`guardUser`) -> strictly scoped to caller's own `user.id`
 *   2. Venue Staff session (`guardStaff` + `denyCrossVenue` with `?member_id=...` or `?user_id=...`)
 *
 * Aggregates live `commander_table_sessions` hours across partnered venues (`1 live hour = 25 pts`)
 * via paged reads (`readAllPages`) so prolific players with > 1,000 lifetime sessions never lose points,
 * plus linked online `profiles` volume metrics (falling back cleanly to `0` if none exist),
 * computes unified VIP Tier (`Bronze` 0+, `Silver` 250+, `Gold` 1000+, `Platinum` 2500+, `Diamond` 5000+),
 * lists unlocked cross-platform benefits, and hard-enforces strict venue real-money ring-fencing.
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { extractCommanderApiKey, guardStaff, guardUser } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

export const RING_FENCE_NOTICE =
  'VIP Tier Progression Only: Real-Money Cage Funds Remain Strictly Ring-Fenced Per Venue';
export const POINTS_PER_LIVE_HOUR = 25;
export const ONLINE_HANDS_PER_POINT = 20;

export const FLYWHEEL_VIP_TIERS = Object.freeze([
  {
    tier: 'Bronze',
    min_points: 0,
    benefits: [
      'Digital Smarter.Poker Club Card & Mobile Waitlist Check-In',
      'Live Session Tracking Across Partnered Club Commander Rooms',
    ],
  },
  {
    tier: 'Silver',
    min_points: 250,
    benefits: [
      'Digital Smarter.Poker Club Card & Mobile Waitlist Check-In',
      'Live Session Tracking Across Partnered Club Commander Rooms',
      'Priority Mobile Waitlist Call-In Extension (+5 Minutes)',
      'Club Arena Silver Profile Emblem & Freeroll Qualifier Access',
    ],
  },
  {
    tier: 'Gold',
    min_points: 1000,
    benefits: [
      'Digital Smarter.Poker Club Card & Mobile Waitlist Check-In',
      'Live Session Tracking Across Partnered Club Commander Rooms',
      'Priority Mobile Waitlist Call-In Extension (+10 Minutes)',
      'Club Arena Gold Table Frame & Monthly VIP Freeroll Ticket',
      '1.15x Venue Non-Cash Comp Multiplier Eligibility (Subject To Venue Rules)',
    ],
  },
  {
    tier: 'Platinum',
    min_points: 2500,
    benefits: [
      'Digital Smarter.Poker Club Card & Mobile Waitlist Check-In',
      'Live Session Tracking Across Partnered Club Commander Rooms',
      'Priority Waitlist Seating Queue & Reserved Feature-Table Eligibility',
      'Club Arena Platinum Aura & Championship Series Satellite Entry',
      '1.25x Venue Non-Cash Comp Multiplier Eligibility (Subject To Venue Rules)',
    ],
  },
  {
    tier: 'Diamond',
    min_points: 5000,
    benefits: [
      'Digital Smarter.Poker Club Card & Mobile Waitlist Check-In',
      'Live Session Tracking Across Partnered Club Commander Rooms',
      'Top-Priority VIP Concierge Seating & Dedicated Safe-Locker Eligibility',
      'Club Arena Diamond Sovereign Crest & All-Access Invitational Entry',
      '1.50x Venue Non-Cash Comp Multiplier Eligibility (Subject To Venue Rules)',
    ],
  },
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
/**
 * @returns {any}
 */
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('loyalty/arena-flywheel');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {unknown} val
 * @returns {number}
 */
function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * @param {{ liveHours?: number, onlineHandsPlayed?: number, onlineBonusPoints?: number }} [params]
 */
export function computeArenaFlywheelTier({
  liveHours = 0,
  onlineHandsPlayed = 0,
  onlineBonusPoints = 0,
} = {}) {
  const safeHours = round2(liveHours);
  const safeHands = Math.max(0, Math.trunc(Number(onlineHandsPlayed) || 0));
  const safeBonus = Math.max(0, Math.trunc(Number(onlineBonusPoints) || 0));

  const liveTierPoints = Math.round(safeHours * POINTS_PER_LIVE_HOUR);
  const onlineHandPoints = Math.floor(safeHands / ONLINE_HANDS_PER_POINT);
  const onlineTierPoints = onlineHandPoints + safeBonus;
  const totalTierPoints = liveTierPoints + onlineTierPoints;

  let currentIdx = 0;
  for (let i = 0; i < FLYWHEEL_VIP_TIERS.length; i += 1) {
    if (totalTierPoints >= FLYWHEEL_VIP_TIERS[i].min_points) {
      currentIdx = i;
    }
  }

  const currentMeta = FLYWHEEL_VIP_TIERS[currentIdx];
  const nextMeta = currentIdx + 1 < FLYWHEEL_VIP_TIERS.length
    ? FLYWHEEL_VIP_TIERS[currentIdx + 1]
    : null;

  const pointsToNextTier = nextMeta
    ? Math.max(0, nextMeta.min_points - totalTierPoints)
    : 0;

  const span = nextMeta ? (nextMeta.min_points - currentMeta.min_points) : 0;
  const progressPct = nextMeta && span > 0
    ? Math.min(100, Math.max(0, Math.round(((totalTierPoints - currentMeta.min_points) / span) * 100)))
    : 100;

  return {
    vip_tier: currentMeta.tier,
    total_tier_points: totalTierPoints,
    live_hours: safeHours,
    live_tier_points: liveTierPoints,
    online_hands_played: safeHands,
    online_tier_points: onlineTierPoints,
    points_per_live_hour: POINTS_PER_LIVE_HOUR,
    next_tier: nextMeta ? nextMeta.tier : null,
    points_to_next_tier: pointsToNextTier,
    tier_progress_pct: progressPct,
    unlocked_benefits: [...currentMeta.benefits],
    real_money_ring_fenced: true,
    cross_venue_cash_transfer_allowed: false,
    ring_fence_notice: RING_FENCE_NOTICE,
  };
}

/**
 * @param {Record<string, any> | null | undefined} sessionRow
 * @returns {number}
 */
function computeSessionMinutes(sessionRow) {
  if (!sessionRow || typeof sessionRow !== 'object') return 0;
  const direct = Number(sessionRow.duration_minutes);
  if (Number.isFinite(direct) && direct > 0) {
    return Math.min(1440, direct);
  }
  if (sessionRow.started_at && sessionRow.ended_at) {
    const startMs = Date.parse(String(sessionRow.started_at));
    const endMs = Date.parse(String(sessionRow.ended_at));
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      return Math.min(1440, (endMs - startMs) / 60000);
    }
  }
  return 0;
}

/**
 * @param {import('next').NextApiRequest} req
 * @param {import('next').NextApiResponse} res
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const sb = getSupabase();
    const hasStaffHeader = Boolean(req.headers?.['x-staff-session'] || extractCommanderApiKey(req));

    let authMode = 'player';
    /** @type {string | null} */
    let targetUserId = null;
    /** @type {number | null} */
    let scopedVenueId = null;
    /** @type {Array<Record<string, any>>} */
    let memberRows = [];

    if (hasStaffHeader) {
      authMode = 'staff';
      const staff = await guardStaff(req, res);
      if (!staff) return;

      const rawVenueId = req.query?.venue_id ?? staff.venue_id;
      const venueId = Number(rawVenueId);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Arena Loyalty Flywheel')) return;
      scopedVenueId = venueId;

      const queryMemberId = req.query?.member_id ? String(req.query.member_id).trim() : '';
      const queryUserId = req.query?.user_id ? String(req.query.user_id).trim() : '';

      if (!queryMemberId && !queryUserId) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_SUBJECT', message: 'Member ID Or User ID Is Required For Staff Lookup' },
        });
      }
      if (queryMemberId && !UUID_RE.test(queryMemberId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_MEMBER_ID', message: 'Valid Member UUID Is Required' },
        });
      }
      if (queryUserId && !UUID_RE.test(queryUserId)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_USER_ID', message: 'Valid User UUID Is Required' },
        });
      }

      if (queryMemberId) {
        const { data: venueMember, error: vmErr } = await sb
          .from('commander_members')
          .select('id, venue_id, user_id, member_number, membership_tier, total_hours_played, total_visits')
          .eq('id', queryMemberId)
          .maybeSingle();
        if (vmErr) throw vmErr;
        if (!venueMember || String(venueMember.venue_id) !== String(venueId)) {
          return res.status(404).json({
            success: false,
            error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' },
          });
        }
        targetUserId = venueMember.user_id ? String(venueMember.user_id) : (queryUserId || null);
        memberRows = [venueMember];
      } else {
        const { data: linkedAtVenue, error: lvErr } = await sb
          .from('commander_members')
          .select('id, venue_id, user_id, member_number, membership_tier, total_hours_played, total_visits')
          .eq('venue_id', venueId)
          .eq('user_id', queryUserId)
          .limit(5);
        if (lvErr) throw lvErr;
        if (!Array.isArray(linkedAtVenue) || linkedAtVenue.length === 0) {
          return res.status(404).json({
            success: false,
            error: { code: 'MEMBER_NOT_FOUND', message: 'Linked Member Not Found At This Venue' },
          });
        }
        targetUserId = queryUserId;
        memberRows = linkedAtVenue;
      }

      // Include partnered-venue memberships linked to the same verified Smarter.Poker user_id
      if (targetUserId && UUID_RE.test(String(targetUserId))) {
        const { data: allLinkedMembers, error: almErr } = await sb
          .from('commander_members')
          .select('id, venue_id, user_id, member_number, membership_tier, total_hours_played, total_visits')
          .eq('user_id', targetUserId)
          .limit(50);
        if (!almErr && Array.isArray(allLinkedMembers) && allLinkedMembers.length > 0) {
          const byId = new Map(memberRows.map((m) => [m.id, m]));
          for (const m of allLinkedMembers) {
            if (m?.id && !byId.has(m.id)) byId.set(m.id, m);
          }
          memberRows = [...byId.values()];
        }
      }
    } else {
      const user = await guardUser(req, res);
      if (!user) return;

      const queryUserId = req.query?.user_id ? String(req.query.user_id).trim() : '';
      if (queryUserId && String(queryUserId) !== String(user.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Players May Only View Their Own Loyalty Flywheel' },
        });
      }
      targetUserId = String(user.id);

      const { data: linkedMembers, error: lmErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, member_number, membership_tier, total_hours_played, total_visits')
        .eq('user_id', targetUserId)
        .limit(50);
      if (!lmErr && Array.isArray(linkedMembers)) {
        memberRows = linkedMembers;
      }
    }

    const memberIds = [...new Set(memberRows.map((m) => m?.id).filter(Boolean))];
    /** @type {Array<Record<string, any>>} */
    let sessionRows = [];
    if (memberIds.length > 0) {
      try {
        const paged = await readAllPages(
          () =>
            sb
              .from('commander_table_sessions')
              .select('id, venue_id, member_id, duration_minutes, started_at, ended_at, status')
              .in('member_id', memberIds),
          { keyColumn: 'id' },
        );
        if (Array.isArray(paged?.rows)) {
          sessionRows = paged.rows;
        }
      } catch (_sessErr) {
        /* Fallback to memberRecordedHours if paged session read encounters an unexpected query error */
        sessionRows = [];
      }
    }

    const sessionMinutesTotal = sessionRows.reduce((sum, s) => sum + computeSessionMinutes(s), 0);
    const sessionHoursFromLogs = round2(sessionMinutesTotal / 60);
    const memberRecordedHours = round2(
      memberRows.reduce((sum, m) => sum + Math.max(0, Number(m?.total_hours_played) || 0), 0),
    );
    const effectiveLiveHours = Math.max(sessionHoursFromLogs, memberRecordedHours);

    const partneredVenueIds = [
      ...new Set([
        ...memberRows.map((m) => Number(m?.venue_id)).filter((v) => Number.isInteger(v) && v > 0),
        ...sessionRows.map((s) => Number(s?.venue_id)).filter((v) => Number.isInteger(v) && v > 0),
      ]),
    ];

    let onlineHandsPlayed = 0;
    /** @type {string | null} */
    let onlineProfileTier = null;
    if (targetUserId && UUID_RE.test(String(targetUserId))) {
      const { data: profileRow, error: profErr } = await sb
        .from('profiles')
        .select('id, display_name, username, total_hands_played, diamonds, diamond_balance, vip_tier, tier, level, is_vip')
        .eq('id', targetUserId)
        .maybeSingle();
      if (!profErr && profileRow) {
        onlineHandsPlayed = Math.max(0, Math.trunc(Number(profileRow.total_hands_played) || 0));
        onlineProfileTier = profileRow.vip_tier || profileRow.tier || null;
      }
    }

    const tierReport = computeArenaFlywheelTier({
      liveHours: effectiveLiveHours,
      onlineHandsPlayed,
    });

    return res.status(200).json({
      success: true,
      data: {
        auth_mode: authMode,
        venue_id: scopedVenueId,
        user_id: targetUserId,
        linked_member_count: memberIds.length,
        partnered_venue_count: partneredVenueIds.length,
        live_sessions_count: sessionRows.length,
        online_profile_tier: onlineProfileTier,
        ...tierReport,
        tier_ladder: FLYWHEEL_VIP_TIERS.map((t) => ({
          tier: t.tier,
          min_points: t.min_points,
        })),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore telemetry reporting error */ }
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[loyalty/arena-flywheel] error:', msg);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
