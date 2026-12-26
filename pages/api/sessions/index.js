/**
 * Commander Sessions API - GET/POST /api/commander/sessions
 * List sessions or check in a player
 * Reference: Phase 2 - Session Tracking
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { captureException } from '../../../src/lib/commander/errorMonitoring';
// 2026-07-25 audit fix: per-identity auth (staff session OR Bearer player) replaces
// guardWriteStaff, whose public GET returned venue-wide sessions to anyone.
import { verifyStaffSession, getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveMemberUserId } from '../../../src/lib/commander/resolveMemberUserId';
import {
  checkPlayerSelfExclusion,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('sessions/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const rateTier = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? LIMITS.write : LIMITS.read;
    if (!applyRateLimit(req, res, rateTier)) return;

    // 2026-07-25 audit fix: resolve identity - verified staff session first,
    // then authenticated player (Bearer/cookie). Anonymous callers get 401.
    const staffResult = await verifyStaffSession(req);
    const staff = staffResult.error ? null : staffResult.staff;
    const user = staff ? null : await getUser(req, res);

    if (!staff && !user) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
      });
    }

    switch (req.method) {
      case 'GET':
        return handleGet(req, res, staff, user);
      case 'POST':
        return handlePost(req, res, staff, user);
      default:
        return res.status(405).json({
          success: false,
          error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
        });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, staff, user) {
  try {
    const { player_id, status = 'active', limit = 50 } = req.query;

    let query = getSupabase()
      .from('commander_player_sessions')
      .select(`
        *,
        profiles (
          id,
          display_name,
          avatar_url
        )
      `)
      .order('check_in_at', { ascending: false })
      .limit(Math.min(parseInt(limit) || 50, 500));

    // 2026-07-25 audit fix: scope by verified identity, never client input.
    if (staff) {
      // Staff see their own venue only (venue_id forced to the session's venue).
      query = query.eq('venue_id', staff.venue_id);
      if (player_id) {
        query = query.eq('player_id', player_id);
      }
    } else {
      // Authenticated player: their own sessions across venues, ignore client player_id.
      query = query.eq('player_id', user.id);
    }

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }

    const { data, error } = await query;

    if (error) {
      console.warn('Commander sessions query error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Sessions' }
      });
    }

    return res.status(200).json({
      success: true,
      data: { sessions: data || [] }
    });
  } catch (error) {
    captureException(error, { action: 'sessions_list', endpoint: '/api/commander/sessions', venue_id: req.query?.venue_id });
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePost(req, res, staff, user) {
  try {
    const safeBody = req.body && typeof req.body === 'object' ? req.body : {};
    let { venue_id, player_id, member_id, player_name } = safeBody;
    // 2026-07-25 audit fix: allow authenticated player self-check-in when there
    // is no staff session (World Hub posts {venue_id, check_in_type:'self_service'}
    // with a Bearer token). Player identity comes from the verified token only.
    const isSelfService = !staff;

    if (!venue_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'venue_id is required' }
      });
    }

    // 2026-12-08: a staff session checked a player in at whatever room the
    // request named. Staff create sessions in their own room only.
    if (staff && denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

    if (isSelfService) {
      player_id = user.id; // ignore any client-supplied player_id
      player_name = null;

      // Validate the venue exists
      const { data: venue, error: venueErr } = await getSupabase()
        .from('poker_venues')
        .select('id')
        .eq('id', venue_id)
        .maybeSingle();
      if (venueErr) throw venueErr;
      if (!venue) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Venue Not Found' }
        });
      }
    } else if (!player_id && (member_id || player_name)) {
      // Staff seating/check-in by member_id or unambiguous roster name: propagate linked user_id
      const resolvedMember = await resolveMemberUserId(getSupabase(), {
        venueId: venue_id,
        memberId: member_id || null,
        playerName: player_name || null,
      });
      if (resolvedMember.playerId) {
        player_id = resolvedMember.playerId;
      }
      if (!player_name && resolvedMember.member) {
        player_name = `${resolvedMember.member.first_name || ''} ${resolvedMember.member.last_name || ''}`.trim() || null;
      }
    }

    if (!player_id && !player_name) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Either player_id Or player_name Is Required' }
      });
    }

    // Fail-closed Responsible Gaming self-exclusion gate on BOTH self-service and staff check-ins
    if (player_id || member_id) {
      const exclusion = await checkPlayerSelfExclusion(getSupabase(), {
        venueId: venue_id,
        playerId: player_id || null,
        memberId: member_id || null,
      });
      if (!exclusion || exclusion.unavailable) {
        return res.status(503).json({
          success: false,
          error: {
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          },
        });
      }
      if (exclusion.excluded) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'SELF_EXCLUDED',
            message: 'Session Check-In Blocked By Active Responsible Gaming Self-Exclusion',
          },
        });
      }
    }

    // Check if player already has an active session at this venue
    if (player_id) {
      const { data: existing, error: existingErr } = await getSupabase()
        .from('commander_player_sessions')
        .select('id')
        .eq('venue_id', venue_id)
        .eq('player_id', player_id)
        .eq('status', 'active')
        .maybeSingle();
      if (existingErr) throw existingErr;

      if (existing) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Player Already Has An Active Session' }
        });
      }
    }

    const insertRow = {
      venue_id,
      player_id: player_id || null,
      player_name: player_name || null,
      status: 'active',
      check_in_at: new Date().toISOString()
    };
    // 2026-07-25 audit fix: tag self-service check-ins (metadata column exists; see waitlist XP flow)
    if (isSelfService) {
      insertRow.metadata = { check_in_type: 'self_service' };
    }

    const { data: session, error } = await getSupabase()
      .from('commander_player_sessions')
      .insert(insertRow)
      .select()
      .maybeSingle();

    if (error) {
      console.warn('Commander session create error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Create Session' }
      });
    }

    return res.status(201).json({
      success: true,
      data: { session }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    captureException(error, { action: 'session_checkin', endpoint: '/api/commander/sessions', venue_id: req.body?.venue_id });
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
