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
import { checkPlayerSelfExclusion, EXCLUSION_CHECK_UNAVAILABLE_MESSAGE } from '../../../src/lib/commander/selfExclusionGuard';
import { kioskMembershipNeedsPayment } from '../../../src/lib/commander/kioskMembership';
import { tableMembershipFields } from '../../../src/lib/commander/tableVenuePolicy';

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

    const sessions = staff
      ? (data || [])
      : (data || []).map((row) => {
          if (!row || typeof row !== 'object') return row;
          const { notes: _staffNotes, ...playerSafe } = row;
          return playerSafe;
        });

    return res.status(200).json({
      success: true,
      data: { sessions }
    });
  } catch (error) {
    captureException(error, { action: 'sessions_list', endpoint: '/api/commander/sessions', venue_id: req.query?.venue_id });
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

export async function enforceVenueAdmissionGates(
  supabase,
  res,
  { venueId, playerId = null, memberId = null, playerPhone = null, playerEmail = null } = {}
) {
  const exclusionCheck = await checkPlayerSelfExclusion(supabase, {
    venueId,
    playerId,
    memberId,
    playerPhone,
    playerEmail,
  });
  if (exclusionCheck && exclusionCheck.excluded) {
    res.status(403).json({
      success: false,
      code: 'SELF_EXCLUDED',
      error: {
        code: 'SELF_EXCLUDED',
        message: 'Player Has An Active Self-Exclusion And Cannot Check In At This Time.',
        exclusion_type: exclusionCheck.exclusion_type,
        expires_at: exclusionCheck.expires_at,
      },
    });
    return true;
  }
  if (!exclusionCheck || exclusionCheck.unavailable) {
    res.status(503).json({
      success: false,
      code: 'EXCLUSION_CHECK_UNAVAILABLE',
      error: { code: 'EXCLUSION_CHECK_UNAVAILABLE', message: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE },
    });
    return true;
  }

  const [venueRes, settingsRes] = await Promise.all([
    supabase.from('poker_venues').select('id, venue_type, state').eq('id', venueId).maybeSingle(),
    supabase
      .from('commander_venue_settings')
      .select('venue_id, venue_type, time_billing_rate, desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle(),
  ]);
  if (venueRes.error || settingsRes.error) {
    res.status(503).json({
      success: false,
      code: 'TABLE_POLICY_UNAVAILABLE',
      error: { code: 'TABLE_POLICY_UNAVAILABLE', message: 'Unable To Check Venue Membership And Time Policy' },
    });
    return true;
  }

  const venueRow = venueRes.data || null;
  const settingsRow = settingsRes.data || null;
  const rawType = String(venueRow?.venue_type || settingsRow?.venue_type || '')
    .trim()
    .toLowerCase()
    .replace(/[ -]/g, '_');
  const tc =
    settingsRow?.desk_customization?.tc_config &&
    typeof settingsRow.desk_customization.tc_config === 'object'
      ? settingsRow.desk_customization.tc_config
      : {};
  const isPaidClubType = Boolean(rawType) && kioskMembershipNeedsPayment(rawType);
  const membershipRequired = tc.require_active_membership === true || isPaidClubType;
  const prepaidTimeRequired =
    tc.require_prepaid_time === true ||
    ((rawType === 'texas' ||
      rawType === 'texas_club' ||
      String(venueRow?.state || '').trim().toUpperCase() === 'TX' ||
      Number(settingsRow?.time_billing_rate) > 0) &&
      (rawType ? isPaidClubType : Number(settingsRow?.time_billing_rate) > 0));

  if (!membershipRequired && !prepaidTimeRequired) {
    return false;
  }

  const memberCols =
    'id, user_id, phone, time_balance_minutes, membership_tier, membership_status, membership_active, membership_expires';
  let memberRow = null;
  if (memberId) {
    const { data, error } = await supabase
      .from('commander_members')
      .select(memberCols)
      .eq('venue_id', venueId)
      .eq('id', String(memberId).trim())
      .maybeSingle();
    if (error) {
      res.status(503).json({
        success: false,
        code: 'MEMBERSHIP_CHECK_UNAVAILABLE',
        error: { code: 'MEMBERSHIP_CHECK_UNAVAILABLE', message: 'Unable To Check Membership Status' },
      });
      return true;
    }
    memberRow = data || null;
  }
  if (!memberRow && playerId) {
    const { data, error } = await supabase
      .from('commander_members')
      .select(memberCols)
      .eq('venue_id', venueId)
      .eq('user_id', String(playerId).trim())
      .limit(1)
      .maybeSingle();
    if (error) {
      res.status(503).json({
        success: false,
        code: 'MEMBERSHIP_CHECK_UNAVAILABLE',
        error: { code: 'MEMBERSHIP_CHECK_UNAVAILABLE', message: 'Unable To Check Membership Status' },
      });
      return true;
    }
    memberRow = data || null;
  }
  if (!memberRow && playerPhone) {
    const digits = String(playerPhone).replace(/\D/g, '').slice(-10);
    if (digits.length === 10) {
      const { data: candidates, error } = await supabase
        .from('commander_members')
        .select(memberCols)
        .eq('venue_id', venueId)
        .limit(500);
      if (error) {
        res.status(503).json({
          success: false,
          code: 'MEMBERSHIP_CHECK_UNAVAILABLE',
          error: { code: 'MEMBERSHIP_CHECK_UNAVAILABLE', message: 'Unable To Check Membership Status' },
        });
        return true;
      }
      memberRow =
        (candidates || []).find(
          (m) => String(m?.phone || '').replace(/\D/g, '').slice(-10) === digits
        ) || null;
    }
  }

  if (membershipRequired) {
    const verdict = tableMembershipFields(memberRow, { membership_required: true });
    if (verdict.membership_valid !== true) {
      res.status(403).json({
        success: false,
        code: 'MEMBERSHIP_NOT_ACTIVE',
        error: {
          code: 'MEMBERSHIP_NOT_ACTIVE',
          message: 'Active Club Membership Is Required At This Venue',
          membership_status: verdict.membership_status,
        },
      });
      return true;
    }
  }

  if (prepaidTimeRequired) {
    const timeBalance = Number(memberRow?.time_balance_minutes || 0);
    if (!Number.isFinite(timeBalance) || timeBalance <= 0) {
      res.status(403).json({
        success: false,
        code: 'PREPAID_TIME_REQUIRED',
        error: {
          code: 'PREPAID_TIME_REQUIRED',
          message: 'Positive Prepaid Card Time Balance Is Required At This Venue',
          time_balance_minutes: Number.isFinite(timeBalance) ? timeBalance : 0,
        },
      });
      return true;
    }
  }

  return false;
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

    // Responsible Gaming + Membership / Texas Prepaid Card-Time Admission Gate (H-29)
    const gateBlocked = await enforceVenueAdmissionGates(getSupabase(), res, {
      venueId: venue_id,
      playerId: player_id || null,
      memberId: member_id || null,
      playerPhone: safeBody.player_phone || (isSelfService ? user?.phone || null : null),
      playerEmail: isSelfService ? user?.email || null : null,
    });
    if (gateBlocked) return;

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
