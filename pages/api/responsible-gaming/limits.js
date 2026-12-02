/**
 * Spending & Time Limits API
 * GET /api/commander/responsible-gaming/limits - Fetch limits (staff for a venue player, or player for self)
 * PUT /api/commander/responsible-gaming/limits - Upsert limits (staff-assisted via PIN/owner session, or player self)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';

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

function parseOptionalLimit(value, fieldLabel) {
  if (value === undefined || value === null || value === '') return { value: null };
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return { error: `${fieldLabel} Must Be A Non-Negative Number` };
  }
  return { value: num === 0 ? null : num };
}

async function resolveCaller(req, res) {
  // PIN-authenticated and owner staff sessions authenticate through guardStaff
  // without requiring a redundant Bearer JWT.
  if (req.headers['x-staff-session']) {
    const staff = await guardStaff(req, res);
    if (!staff) return null;
    return { mode: 'staff', staff };
  }

  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({
      success: false,
      error: { code: 'AUTH_REQUIRED', message: 'Authentication Required' }
    });
    return null;
  }

  const token = authHeader.replace(/^Bearer\s+/i, '');
  const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
  const user = authData?.user;

  if (authError || !user) {
    res.status(401).json({
      success: false,
      error: { code: 'AUTH_REQUIRED', message: 'Invalid Token' }
    });
    return null;
  }

  return { mode: 'player', user };
}

async function resolveTargetPlayerIds(supabase, rawTargetId, venueId) {
  const safeId = sanitizeId(rawTargetId);
  if (!safeId) return { canonicalId: null, candidateIds: [], member: null };

  let memberQuery = supabase
    .from('commander_members')
    .select('id, user_id, venue_id')
    .or(`id.eq.${safeId},user_id.eq.${safeId}`)
    .limit(5);

  if (venueId !== null && venueId !== undefined) {
    memberQuery = memberQuery.eq('venue_id', venueId);
  }

  const { data: members, error } = await memberQuery;
  if (error) throw error;

  const member = (members || []).find((m) => String(m.id) === safeId)
    || (members || []).find((m) => String(m.user_id) === safeId)
    || (members || [])[0]
    || null;

  const candidateIds = Array.from(
    new Set([safeId, member?.id, member?.user_id].filter(Boolean).map(String))
  );
  const canonicalId = member?.user_id || member?.id || safeId;

  return { canonicalId, candidateIds, member };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return handleGet(req, res);
    }

    if (req.method === 'PUT' || req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      return handleUpdate(req, res);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
    });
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

async function handleGet(req, res) {
  const caller = await resolveCaller(req, res);
  if (!caller) return;

  const supabase = getSupabase();

  try {
    let candidateIds = [];
    let canonicalId = null;

    if (caller.mode === 'staff') {
      const staffVenueId = caller.staff?.venue_id ?? null;
      if (req.query.venue_id && staffVenueId !== null && String(req.query.venue_id) !== String(staffVenueId)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' }
        });
      }

      const rawTarget = req.query.player_id || req.query.member_id;
      if (!rawTarget) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Player ID Required' }
        });
      }

      const resolved = await resolveTargetPlayerIds(supabase, rawTarget, staffVenueId);
      candidateIds = resolved.candidateIds;
      canonicalId = resolved.canonicalId;
    } else {
      canonicalId = caller.user.id;
      candidateIds = [caller.user.id];
    }

    const { data: limitRows, error } = await supabase
      .from('commander_spending_limits')
      .select('*')
      .in('player_id', candidateIds)
      .limit(5);

    if (error && error.code !== 'PGRST116') throw error;

    const limits = (limitRows || [])[0] || null;
    const effectiveLimits = limits || {
      player_id: canonicalId,
      daily_limit: null,
      weekly_limit: null,
      monthly_limit: null,
      session_limit: null,
      loss_limit: null,
      time_limit_hours: null,
      enabled: false
    };

    return res.status(200).json({
      success: true,
      data: { limits: effectiveLimits }
    });
  } catch (error) {
    console.warn('Get limits error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Limits' }
    });
  }
}

async function handleUpdate(req, res) {
  const caller = await resolveCaller(req, res);
  if (!caller) return;

  const supabase = getSupabase();

  try {
    let targetPlayerId = null;

    if (caller.mode === 'staff') {
      const staffVenueId = caller.staff?.venue_id ?? null;
      if (req.body?.venue_id && staffVenueId !== null && String(req.body.venue_id) !== String(staffVenueId)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Cannot Update Limits For Another Venue' }
        });
      }

      const rawTarget = req.body?.member_id || req.body?.player_id;
      if (!rawTarget) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Player Or Member Selection Required' }
        });
      }

      const resolved = await resolveTargetPlayerIds(supabase, rawTarget, staffVenueId);
      targetPlayerId = resolved.canonicalId;
    } else {
      targetPlayerId = caller.user.id;
    }

    const fieldSpecs = [
      ['daily_limit', 'Daily Limit'],
      ['weekly_limit', 'Weekly Limit'],
      ['monthly_limit', 'Monthly Limit'],
      ['session_limit', 'Session Limit'],
      ['loss_limit', 'Loss Limit'],
      ['time_limit_hours', 'Time Limit Hours']
    ];

    const parsed = {};
    for (const [key, label] of fieldSpecs) {
      const check = parseOptionalLimit(req.body?.[key], label);
      if (check.error) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_LIMIT', message: check.error }
        });
      }
      parsed[key] = check.value;
    }

    const enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : true;

    const { data: limits, error } = await supabase
      .from('commander_spending_limits')
      .upsert({
        player_id: targetPlayerId,
        ...parsed,
        enabled,
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'player_id'
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(200).json({
      success: true,
      data: { limits }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Update limits error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Update Limits' }
    });
  }
}
