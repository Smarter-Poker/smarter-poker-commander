/**
 * Check Player Exclusion & Spending Limit Status API
 * GET /api/commander/responsible-gaming/check/:playerId
 *
 * Compliance guarantees (fail-closed):
 *  - Resolves BOTH auth user_id and commander_members.id so club-only members
 *    and World Hub linked accounts are both checked against commander_self_exclusions
 *    and commander_spending_limits.
 *  - Also checks venue-level bans on commander_members (membership_status === 'banned').
 *  - Any database lookup error returns HTTP 500 (never fails open as "clear").
 *  - Evaluates daily, weekly, monthly, session, and time spending limits accurately.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sanitizeId(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function isExclusionActiveForVenue(exclusion, safeVenueId, nowMs) {
  if (!exclusion) return false;
  if (exclusion.lifted_at) return false;
  if (exclusion.exclusion_status === 'lifted' || exclusion.exclusion_status === 'expired') return false;
  if (exclusion.expires_at) {
    const expMs = new Date(exclusion.expires_at).getTime();
    if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  }
  if (!safeVenueId) return true;
  if (exclusion.venue_id === null || exclusion.venue_id === undefined) return true;
  if (exclusion.scope === 'network') return true;
  return String(exclusion.venue_id) === String(safeVenueId);
}

// Auth: STAFF on EVERY method, reads included.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const safePlayerId = sanitizeId(req.query.playerId);
    if (!safePlayerId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_PLAYER_ID', message: 'Player ID Required' }
      });
    }

    const staffVenueId = (staff && staff !== true && staff.venue_id !== undefined && staff.venue_id !== null)
      ? staff.venue_id
      : null;

    if (req.query.venue_id && staffVenueId !== null && String(req.query.venue_id) !== String(staffVenueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' }
      });
    }

    const venueId = staffVenueId !== null ? staffVenueId : req.query.venue_id || null;
    const safeVenueId = sanitizeId(venueId);
    const supabase = getSupabase();

    try {
      // 1. Resolve member record at this venue so BOTH commander_members.id and
      //    auth user_id are checked (RG-P0-1: /api/members/search omits user_id).
      let memberRecord = null;
      let memberQuery = supabase
        .from('commander_members')
        .select('id, user_id, first_name, last_name, membership_status, venue_id')
        .or(`id.eq.${safePlayerId},user_id.eq.${safePlayerId}`)
        .limit(5);

      if (venueId !== null && venueId !== undefined) {
        memberQuery = memberQuery.eq('venue_id', venueId);
      }

      const { data: matchedMembers, error: memberErr } = await memberQuery;
      if (memberErr) throw memberErr;

      if (Array.isArray(matchedMembers) && matchedMembers.length > 0) {
        memberRecord = matchedMembers.find((m) => String(m.id) === safePlayerId)
          || matchedMembers.find((m) => String(m.user_id) === safePlayerId)
          || matchedMembers[0];
      }

      const candidateIds = Array.from(
        new Set(
          [safePlayerId, memberRecord?.id, memberRecord?.user_id]
            .filter(Boolean)
            .map((v) => String(v))
        )
      );

      // 2. Query commander_self_exclusions across ALL candidate IDs (fail closed on error).
      const { data: rawExclusions, error: exclusionErr } = await supabase
        .from('commander_self_exclusions')
        .select('*')
        .in('player_id', candidateIds)
        .is('lifted_at', null)
        .limit(100);

      if (exclusionErr) throw exclusionErr;

      const nowMs = Date.now();
      const activeExclusions = (rawExclusions || []).filter((ex) =>
        isExclusionActiveForVenue(ex, safeVenueId, nowMs)
      );

      // Sort permanent exclusions first, then latest expiry
      activeExclusions.sort((a, b) => {
        if (!a.expires_at && b.expires_at) return -1;
        if (a.expires_at && !b.expires_at) return 1;
        const aTime = a.expires_at ? new Date(a.expires_at).getTime() : 0;
        const bTime = b.expires_at ? new Date(b.expires_at).getTime() : 0;
        return bTime - aTime;
      });

      const isSelfExcluded = activeExclusions.length > 0;
      const isVenueBanned = memberRecord?.membership_status === 'banned';
      const isExcluded = isSelfExcluded || isVenueBanned;
      const activeExclusion = activeExclusions[0] || (isVenueBanned
        ? {
            id: `venue-ban-${memberRecord.id}`,
            player_id: memberRecord.user_id || memberRecord.id,
            exclusion_type: 'venue_ban',
            scope: 'venue',
            venue_id: memberRecord.venue_id,
            expires_at: null,
            reason: 'Venue Membership Banned',
            exclusion_status: 'active'
          }
        : null);

      // 3. Query spending limits across ALL candidate IDs (fail closed on error).
      const { data: limitRows, error: limitsErr } = await supabase
        .from('commander_spending_limits')
        .select('*')
        .in('player_id', candidateIds)
        .limit(10);

      if (limitsErr) throw limitsErr;

      const activeLimits = (limitRows || []).find((l) => l && l.enabled !== false) || null;

      // 4. Evaluate spending & time limits accurately (daily, weekly, monthly, session, time).
      let limitReached = false;
      let limitType = null;
      let dailyTotal = 0;
      let weeklyTotal = 0;
      let monthlyTotal = 0;
      let latestSessionBuyin = 0;
      let dailyMinutes = 0;

      if (activeLimits) {
        const thirtyDaysAgo = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
        const oneDayMs = 24 * 60 * 60 * 1000;
        const sevenDaysMs = 7 * oneDayMs;

        const { data: sessions, error: sessionsErr } = await supabase
          .from('commander_player_sessions')
          .select('total_buyin, check_in_at, check_out_at, duration_minutes')
          .in('player_id', candidateIds)
          .gte('check_in_at', thirtyDaysAgo)
          .order('check_in_at', { ascending: false })
          .limit(500);

        if (sessionsErr) throw sessionsErr;

        const rows = sessions || [];
        if (rows.length > 0) {
          latestSessionBuyin = Number(rows[0].total_buyin) || 0;
        }

        for (const s of rows) {
          const buyin = Number(s.total_buyin) || 0;
          const checkInMs = s.check_in_at ? new Date(s.check_in_at).getTime() : 0;
          const ageMs = nowMs - checkInMs;

          monthlyTotal += buyin;
          if (ageMs <= sevenDaysMs) weeklyTotal += buyin;
          if (ageMs <= oneDayMs) {
            dailyTotal += buyin;
            if (Number.isFinite(Number(s.duration_minutes)) && Number(s.duration_minutes) > 0) {
              dailyMinutes += Number(s.duration_minutes);
            } else if (checkInMs > 0) {
              const endMs = s.check_out_at ? new Date(s.check_out_at).getTime() : nowMs;
              if (endMs > checkInMs) {
                dailyMinutes += Math.round((endMs - checkInMs) / 60000);
              }
            }
          }
        }

        if (Number(activeLimits.daily_limit) > 0 && dailyTotal >= Number(activeLimits.daily_limit)) {
          limitReached = true;
          limitType = 'daily';
        } else if (Number(activeLimits.weekly_limit) > 0 && weeklyTotal >= Number(activeLimits.weekly_limit)) {
          limitReached = true;
          limitType = 'weekly';
        } else if (Number(activeLimits.monthly_limit) > 0 && monthlyTotal >= Number(activeLimits.monthly_limit)) {
          limitReached = true;
          limitType = 'monthly';
        } else if (Number(activeLimits.session_limit) > 0 && latestSessionBuyin >= Number(activeLimits.session_limit)) {
          limitReached = true;
          limitType = 'session';
        } else if (Number(activeLimits.time_limit_hours) > 0 && dailyMinutes >= Number(activeLimits.time_limit_hours) * 60) {
          limitReached = true;
          limitType = 'time';
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          player_id: safePlayerId,
          resolved_member_id: memberRecord?.id || null,
          resolved_user_id: memberRecord?.user_id || null,
          member_status: memberRecord?.membership_status || null,
          is_excluded: isExcluded,
          is_self_excluded: isSelfExcluded,
          is_venue_banned: isVenueBanned,
          exclusion: activeExclusion,
          exclusions: activeExclusions,
          limit_reached: limitReached,
          limit_type: limitType,
          limits: activeLimits,
          spending: {
            daily_total: dailyTotal,
            weekly_total: weeklyTotal,
            monthly_total: monthlyTotal,
            latest_session_buyin: latestSessionBuyin,
            daily_hours: Math.round((dailyMinutes / 60) * 100) / 100
          },
          can_play: !isExcluded && !limitReached
        }
      });
    } catch (error) {
      console.warn('Check exclusion error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'EXCLUSION_CHECK_FAILED', message: 'Failed To Verify Exclusion Status' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' }
      });
    }
  }
}
