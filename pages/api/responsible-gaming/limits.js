/**
 * Spending & Time Limits API
 * GET /api/commander/responsible-gaming/limits - Fetch limits (staff for a venue player, or player for self)
 * PUT /api/commander/responsible-gaming/limits - Upsert limits (staff-assisted via PIN/owner session, or player self)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAudit } from '../../../src/lib/commander/audit';

const LIMIT_RELAXATION_COOLING_HOURS = 24;
const LIMIT_FIELDS = [
  'daily_limit',
  'weekly_limit',
  'monthly_limit',
  'session_limit',
  'loss_limit',
  'time_limit_hours'
];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('responsible-gaming/limits');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sanitizeId(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

// 2026-12-10 (CMD-J): limit values had no upper bound. Money limits stop at
// 10,000,000 (the cage's largest single amount is 100,000) and the time limit
// at one month of hours.
// The Responsible Gaming page's manager test (owner, manager, platform admins).
const LIMIT_READER_ROLES = [...MANAGER_ROLES, 'super_admin', 'platform_admin'];

export const MAX_MONEY_LIMIT = 10000000;
export const MAX_TIME_LIMIT_HOURS = 744;

function parseOptionalLimit(value, fieldLabel, max = MAX_MONEY_LIMIT) {
  if (value === undefined || value === null || value === '') return { value: null };
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return { error: `${fieldLabel} Must Be A Non-Negative Number` };
  }
  if (num > max) {
    return { error: `${fieldLabel} Must Be At Most ${max.toLocaleString()}` };
  }
  return { value: num === 0 ? null : num };
}

function isLimitRelaxation(existing, nextParsed, nextEnabled) {
  if (!existing || existing.enabled === false) return false;
  if (nextEnabled === false) return true;
  for (const key of LIMIT_FIELDS) {
    const prevVal = Number(existing[key]);
    if (Number.isFinite(prevVal) && prevVal > 0) {
      const nextVal = nextParsed[key];
      if (nextVal === null || nextVal === undefined || Number(nextVal) > prevVal) {
        return true;
      }
    }
  }
  return false;
}

async function resolveCaller(req, res, { requireManager = false } = {}) {
  // PIN-authenticated and owner staff sessions authenticate through guardStaff/guardManager
  // without requiring a redundant Bearer JWT.
  if (req.headers['x-staff-session']) {
    const staff = requireManager ? await guardManager(req, res) : await guardStaff(req, res);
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

  const isUuidTarget = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(safeId);
  let memberQuery = supabase
    .from('commander_members')
    .select('id, user_id, venue_id')
    .limit(5);
  memberQuery = isUuidTarget
    ? memberQuery.or(`id.eq.${safeId},user_id.eq.${safeId}`)
    : memberQuery.eq('id', safeId);

  if (venueId !== null && venueId !== undefined) {
    memberQuery = memberQuery.eq('venue_id', venueId);
  }

  const { data: members, error } = await memberQuery;
  if (error) throw error;

  const member = (members || []).find((m) => String(m.id) === safeId)
    || (members || []).find((m) => m.user_id && String(m.user_id) === safeId)
    || (members || [])[0]
    || null;

  if (!member) {
    return { canonicalId: null, candidateIds: [], member: null };
  }

  const candidateIds = Array.from(
    new Set([member.id, member.user_id, safeId].filter(Boolean).map(String))
  );
  const canonicalId = member.id;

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
      // 2026-12-10 route audit (CMD-J): a member's limits answered any staff
      // session (a dealer or cashier tablet). The Responsible Gaming page is
      // the only staff reader and opens for owner and manager; updates
      // already need a manager. The cage's buy-in check reads the verdict
      // from responsible-gaming/check, not from here.
      if (denyUnlessRole(res, caller.staff, LIMIT_READER_ROLES, 'Reading Responsible Gaming Limits')) return;
      const staffVenueId = caller.staff?.venue_id ?? null;
      if (req.query.venue_id && denyCrossVenue(res, caller.staff, { venue_id: req.query.venue_id }, 'Venue')) {
        return;
      }
      if (staffVenueId === null || staffVenueId === undefined || staffVenueId === '') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Valid Venue Session Required' }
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
      if (!resolved.member || !resolved.canonicalId) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' }
        });
      }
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
    const baseLimits = limits || {
      player_id: canonicalId,
      daily_limit: null,
      weekly_limit: null,
      monthly_limit: null,
      session_limit: null,
      loss_limit: null,
      time_limit_hours: null,
      enabled: false
    };
    const timeHours = Number(baseLimits.time_limit_hours);
    const effectiveLimits = {
      ...baseLimits,
      session_duration_limit:
        Number.isFinite(timeHours) && timeHours > 0 ? Math.round(timeHours * 60) : null,
      alerts_enabled: Boolean(baseLimits.enabled),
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
  const caller = await resolveCaller(req, res, { requireManager: true });
  if (!caller) return;

  const supabase = getSupabase();

  try {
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
      let rawVal = req.body?.[key];
      // Cross-origin World Hub RG parity: convert `session_duration_limit` (minutes) -> `time_limit_hours`
      if (
        key === 'time_limit_hours' &&
        (rawVal === undefined || rawVal === null || rawVal === '') &&
        req.body?.session_duration_limit !== undefined &&
        req.body?.session_duration_limit !== null &&
        req.body?.session_duration_limit !== ''
      ) {
        const mins = Number(req.body.session_duration_limit);
        rawVal = Number.isFinite(mins) ? Math.round((mins / 60) * 100) / 100 : req.body.session_duration_limit;
      }
      const check = parseOptionalLimit(rawVal, label, key === 'time_limit_hours' ? MAX_TIME_LIMIT_HOURS : MAX_MONEY_LIMIT);
      if (check.error) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_LIMIT', message: check.error }
        });
      }
      parsed[key] = check.value;
    }

    const enabled =
      req.body?.enabled !== undefined
        ? Boolean(req.body.enabled)
        : req.body?.alerts_enabled !== undefined
          ? Boolean(req.body.alerts_enabled)
          : true;

    let targetPlayerId = null;
    let targetMemberId = null;
    let candidateIds = [];

    if (caller.mode === 'staff') {
      const staffVenueId = caller.staff?.venue_id ?? null;
      if (req.body?.venue_id && denyCrossVenue(res, caller.staff, { venue_id: req.body.venue_id }, 'Limits')) {
        return;
      }
      if (staffVenueId === null || staffVenueId === undefined || staffVenueId === '') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Valid Venue Session Required' }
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
      if (!resolved.member || !resolved.canonicalId) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' }
        });
      }
      targetPlayerId = resolved.canonicalId;
      targetMemberId = resolved.member.id;
      candidateIds = resolved.candidateIds;
    } else {
      targetPlayerId = caller.user.id;
      candidateIds = [caller.user.id];
    }

    // Enforce 24-hour cooling-off period on any limit increase or disabling
    const { data: existingRows, error: existingErr } = await supabase
      .from('commander_spending_limits')
      .select('*')
      .in('player_id', candidateIds)
      .limit(5);

    if (existingErr && existingErr.code !== 'PGRST116') throw existingErr;

    const existing = Array.isArray(existingRows) ? existingRows[0] || null : (existingRows || null);
    if (existing && isLimitRelaxation(existing, parsed, enabled)) {
      const lastChangedIso = existing.updated_at || existing.created_at;
      const lastChangedMs = lastChangedIso ? new Date(lastChangedIso).getTime() : NaN;
      const coolingMs = LIMIT_RELAXATION_COOLING_HOURS * 60 * 60 * 1000;
      if (Number.isFinite(lastChangedMs) && Date.now() - lastChangedMs < coolingMs) {
        const remainingHours = Math.max(1, Math.ceil((coolingMs - (Date.now() - lastChangedMs)) / (60 * 60 * 1000)));
        return res.status(400).json({
          success: false,
          error: {
            code: 'COOLING_PERIOD',
            message: `Limit Relaxation Cooling-Off Active (${remainingHours} Hours Remaining)`
          }
        });
      }
    }

    const { data: limits, error } = await supabase
      .from('commander_spending_limits')
      .upsert({
        player_id: targetPlayerId,
        // Room members have no platform profile; the row is tied to the member
        // (migration 20261207210000_commander_rg_rows_for_room_members.sql).
        member_id: targetMemberId,
        ...parsed,
        enabled,
        updated_at: new Date().toISOString()
      }, {
        onConflict: 'player_id'
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    await logAudit({
      venue_id: caller.mode === 'staff' ? caller.staff?.venue_id || null : null,
      staff_id: caller.mode === 'staff' ? caller.staff?.id || null : null,
      user_id: caller.mode === 'player' ? caller.user?.id : caller.staff?.user_id || null,
      action: 'responsible_gaming_limits_updated',
      category: 'compliance',
      target_type: 'spending_limits',
      target_id: targetPlayerId,
      details: { enabled, has_daily: Boolean(parsed.daily_limit), has_time: Boolean(parsed.time_limit_hours) },
    }).catch(() => {});

    const updatedHours = Number(limits?.time_limit_hours);
    return res.status(200).json({
      success: true,
      data: {
        limits: limits
          ? {
              ...limits,
              session_duration_limit:
                Number.isFinite(updatedHours) && updatedHours > 0 ? Math.round(updatedHours * 60) : null,
              alerts_enabled: Boolean(limits.enabled),
            }
          : limits,
      }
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
