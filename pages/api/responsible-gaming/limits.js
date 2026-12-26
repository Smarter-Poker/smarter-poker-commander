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

function formatSynchronizedLimits(base, canonicalId, memberId = null) {
  const sessionVal = base?.session_limit ?? base?.buy_in_limit ?? null;
  const timeVal = base?.time_limit_hours ?? base?.session_duration_limit ?? null;
  const enabledVal = base ? base.enabled !== false : false;
  const alertsVal = base && base.alerts_enabled !== undefined ? Boolean(base.alerts_enabled) : enabledVal;
  return {
    ...(base || {}),
    player_id: base?.player_id || canonicalId,
    member_id: base?.member_id ?? memberId ?? null,
    daily_limit: base?.daily_limit ?? null,
    weekly_limit: base?.weekly_limit ?? null,
    monthly_limit: base?.monthly_limit ?? null,
    session_limit: sessionVal,
    buy_in_limit: sessionVal,
    loss_limit: base?.loss_limit ?? null,
    time_limit_hours: timeVal,
    session_duration_limit: timeVal,
    enabled: enabledVal,
    alerts_enabled: alertsVal,
  };
}

function aggregateLinkedLimitRows(rows, canonicalId, memberId = null) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (list.length === 0) {
    return {
      effective: formatSynchronizedLimits(null, canonicalId, memberId),
      hasActiveRow: false,
      latestChangedMs: NaN,
    };
  }

  const activeRows = list.filter((r) => r.enabled !== false);
  const minPositive = (keys) => {
    const vals = [];
    for (const r of activeRows) {
      for (const k of keys) {
        const n = Number(r[k]);
        if (Number.isFinite(n) && n > 0) vals.push(n);
      }
    }
    return vals.length > 0 ? Math.min(...vals) : null;
  };

  let latestChangedMs = NaN;
  for (const r of list) {
    const ts = r.updated_at || r.created_at;
    if (!ts) continue;
    const ms = new Date(ts).getTime();
    if (Number.isFinite(ms) && (!Number.isFinite(latestChangedMs) || ms > latestChangedMs)) {
      latestChangedMs = ms;
    }
  }

  if (activeRows.length === 0) {
    const seed = list[0];
    return {
      effective: formatSynchronizedLimits({
        ...seed,
        daily_limit: null,
        weekly_limit: null,
        monthly_limit: null,
        session_limit: null,
        loss_limit: null,
        time_limit_hours: null,
        enabled: false,
        alerts_enabled: seed?.alerts_enabled !== undefined ? Boolean(seed.alerts_enabled) : false,
      }, canonicalId, memberId),
      hasActiveRow: false,
      latestChangedMs,
    };
  }

  const sessionLimit = minPositive(['session_limit', 'buy_in_limit']);
  const timeLimit = minPositive(['time_limit_hours', 'session_duration_limit']);
  const alertsEnabled = activeRows.some((r) => r.alerts_enabled !== undefined)
    ? activeRows.some((r) => r.alerts_enabled !== false)
    : true;

  return {
    effective: formatSynchronizedLimits({
      ...activeRows[0],
      player_id: canonicalId,
      member_id: memberId || activeRows[0]?.member_id || null,
      daily_limit: minPositive(['daily_limit']),
      weekly_limit: minPositive(['weekly_limit']),
      monthly_limit: minPositive(['monthly_limit']),
      session_limit: sessionLimit,
      buy_in_limit: sessionLimit,
      loss_limit: minPositive(['loss_limit']),
      time_limit_hours: timeLimit,
      session_duration_limit: timeLimit,
      enabled: true,
      alerts_enabled: alertsEnabled,
    }, canonicalId, memberId),
    hasActiveRow: true,
    latestChangedMs,
  };
}

function isLimitRelaxation(strictestActive, hasActiveRow, nextParsed, nextEnabled) {
  if (!hasActiveRow || !strictestActive || strictestActive.enabled === false) return false;
  if (nextEnabled === false) return true;
  for (const key of LIMIT_FIELDS) {
    const prevVal = Number(strictestActive[key]);
    if (Number.isFinite(prevVal) && prevVal > 0) {
      const nextVal = nextParsed[key];
      if (nextVal === null || nextVal === undefined || Number(nextVal) > prevVal) {
        return true;
      }
    }
  }
  return false;
}

async function fetchLinkedSpendingLimitRows(supabase, candidateIds, linkedMemberIds = []) {
  const allIds = Array.from(new Set([...(candidateIds || []), ...(linkedMemberIds || [])].filter(Boolean).map(String)));
  if (allIds.length === 0) return [];

  const [byPlayerRes, byMemberRes] = await Promise.all([
    supabase.from('commander_spending_limits').select('*').in('player_id', allIds).limit(25),
    supabase.from('commander_spending_limits').select('*').in('member_id', allIds).limit(25),
  ]);

  if (byPlayerRes.error && byPlayerRes.error.code !== 'PGRST116') throw byPlayerRes.error;
  if (
    byMemberRes.error
    && byMemberRes.error.code !== 'PGRST116'
    && String(byMemberRes.error.code || '') !== '42703'
  ) {
    throw byMemberRes.error;
  }

  const seen = new Set();
  const deduped = [];
  for (const row of [...(byPlayerRes.data || []), ...(byMemberRes.data || [])]) {
    if (!row) continue;
    const key = row.id ? `id:${row.id}` : `pm:${row.player_id || ''}:${row.member_id || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }
  return deduped;
}

async function resolvePlayerLinkedMemberIds(supabase, userId) {
  const safeUid = sanitizeId(userId);
  if (!safeUid) return [];
  const { data, error } = await supabase
    .from('commander_members')
    .select('id, user_id, venue_id')
    .eq('user_id', safeUid)
    .limit(50);
  if (error && String(error.code || '') !== '42703') throw error;
  return Array.from(new Set((data || []).map((m) => (m?.id ? String(m.id) : '')).filter(Boolean)));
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
    new Set([
      ...(members || []).flatMap((m) => [m?.id, m?.user_id]),
      safeId,
    ].filter(Boolean).map(String))
  );
  const linkedMemberIds = Array.from(
    new Set((members || []).map((m) => (m?.id ? String(m.id) : '')).filter(Boolean))
  );
  const canonicalId = member.user_id ? String(member.user_id) : String(member.id);

  return { canonicalId, candidateIds, linkedMemberIds, member };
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
    let linkedMemberIds = [];
    let canonicalId = null;
    let primaryMemberId = null;

    if (caller.mode === 'staff') {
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
      linkedMemberIds = resolved.linkedMemberIds || [];
      canonicalId = resolved.canonicalId;
      primaryMemberId = resolved.member.id;
    } else {
      canonicalId = caller.user.id;
      linkedMemberIds = await resolvePlayerLinkedMemberIds(supabase, caller.user.id);
      candidateIds = Array.from(new Set([String(caller.user.id), ...linkedMemberIds]));
      primaryMemberId = linkedMemberIds[0] || null;
    }

    const limitRows = await fetchLinkedSpendingLimitRows(supabase, candidateIds, linkedMemberIds);
    const { effective: effectiveLimits } = aggregateLinkedLimitRows(limitRows, canonicalId, primaryMemberId);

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
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawSessionInput = body.session_limit !== undefined ? body.session_limit : body.buy_in_limit;
    const rawTimeInput = body.time_limit_hours !== undefined ? body.time_limit_hours : body.session_duration_limit;

    // If both aliases were sent simultaneously, validate both and keep the stricter (smaller) cap
    if (body.time_limit_hours !== undefined && body.session_duration_limit !== undefined) {
      const altTime = parseOptionalLimit(body.session_duration_limit, 'Session Duration Limit', MAX_TIME_LIMIT_HOURS);
      if (altTime.error) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_LIMIT', message: altTime.error } });
      }
    }
    if (body.session_limit !== undefined && body.buy_in_limit !== undefined) {
      const altBuyIn = parseOptionalLimit(body.buy_in_limit, 'Buy-In Limit', MAX_MONEY_LIMIT);
      if (altBuyIn.error) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_LIMIT', message: altBuyIn.error } });
      }
    }

    const fieldSpecs = [
      ['daily_limit', 'Daily Limit', body.daily_limit],
      ['weekly_limit', 'Weekly Limit', body.weekly_limit],
      ['monthly_limit', 'Monthly Limit', body.monthly_limit],
      ['session_limit', 'Session Limit', rawSessionInput],
      ['loss_limit', 'Loss Limit', body.loss_limit],
      ['time_limit_hours', 'Time Limit Hours', rawTimeInput]
    ];

    const parsed = {};
    for (const [key, label, rawValue] of fieldSpecs) {
      const check = parseOptionalLimit(rawValue, label, key === 'time_limit_hours' ? MAX_TIME_LIMIT_HOURS : MAX_MONEY_LIMIT);
      if (check.error) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_LIMIT', message: check.error }
        });
      }
      parsed[key] = check.value;
    }

    if (body.time_limit_hours !== undefined && body.session_duration_limit !== undefined) {
      const altVal = parseOptionalLimit(body.session_duration_limit, 'Session Duration Limit', MAX_TIME_LIMIT_HOURS).value;
      if (altVal !== null && (parsed.time_limit_hours === null || altVal < parsed.time_limit_hours)) {
        parsed.time_limit_hours = altVal;
      }
    }
    if (body.session_limit !== undefined && body.buy_in_limit !== undefined) {
      const altVal = parseOptionalLimit(body.buy_in_limit, 'Buy-In Limit', MAX_MONEY_LIMIT).value;
      if (altVal !== null && (parsed.session_limit === null || altVal < parsed.session_limit)) {
        parsed.session_limit = altVal;
      }
    }

    const enabled = body.enabled !== undefined
      ? Boolean(body.enabled)
      : body.alerts_enabled !== undefined
      ? Boolean(body.alerts_enabled)
      : true;
    const alertsEnabled = body.alerts_enabled !== undefined ? Boolean(body.alerts_enabled) : enabled;

    let targetPlayerId = null;
    let targetMemberId = null;
    let candidateIds = [];
    let linkedMemberIds = [];

    if (caller.mode === 'staff') {
      const staffVenueId = caller.staff?.venue_id ?? null;
      if (body.venue_id && denyCrossVenue(res, caller.staff, { venue_id: body.venue_id }, 'Limits')) {
        return;
      }
      if (staffVenueId === null || staffVenueId === undefined || staffVenueId === '') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Valid Venue Session Required' }
        });
      }

      const rawTarget = body.member_id || body.player_id;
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
      linkedMemberIds = resolved.linkedMemberIds || [];
    } else {
      targetPlayerId = caller.user.id;
      linkedMemberIds = await resolvePlayerLinkedMemberIds(supabase, caller.user.id);
      candidateIds = Array.from(new Set([String(caller.user.id), ...linkedMemberIds]));
      targetMemberId = linkedMemberIds[0] || null;
    }

    // Enforce 24-hour cooling-off period across ALL linked rows (user.id AND member.id)
    const existingRows = await fetchLinkedSpendingLimitRows(supabase, candidateIds, linkedMemberIds);
    const { effective: existingStrictest, hasActiveRow, latestChangedMs } = aggregateLinkedLimitRows(
      existingRows,
      targetPlayerId,
      targetMemberId
    );

    if (hasActiveRow && isLimitRelaxation(existingStrictest, hasActiveRow, parsed, enabled)) {
      const coolingMs = LIMIT_RELAXATION_COOLING_HOURS * 60 * 60 * 1000;
      const effectiveChangedMs = Number.isFinite(latestChangedMs) ? latestChangedMs : Date.now();
      if (Date.now() - effectiveChangedMs < coolingMs) {
        const remainingHours = Math.max(1, Math.ceil((coolingMs - (Date.now() - effectiveChangedMs)) / (60 * 60 * 1000)));
        return res.status(400).json({
          success: false,
          error: {
            code: 'COOLING_PERIOD',
            message: `Limit Relaxation Cooling-Off Active (${remainingHours} Hours Remaining)`
          }
        });
      }
    }

    const nowIso = new Date().toISOString();
    // Atomically upsert ALL linked player/member keys so a desk-created member.id row
    // and a linked user.id row can never diverge or bypass each other (C-13).
    const keysToUpsert = [];
    const seenUpsertKeys = new Set();
    const pushKey = (k) => {
      const clean = k ? String(k).trim() : '';
      if (clean && !seenUpsertKeys.has(clean)) {
        seenUpsertKeys.add(clean);
        keysToUpsert.push(clean);
      }
    };
    const requestedMemberFirst = Boolean(caller.mode === 'staff' && body.member_id && targetMemberId);
    if (requestedMemberFirst) {
      pushKey(targetPlayerId);
      for (const mid of linkedMemberIds) {
        if (String(mid) !== String(targetMemberId)) pushKey(mid);
      }
      for (const ex of existingRows) {
        if (ex?.player_id && String(ex.player_id) !== String(targetMemberId)) pushKey(ex.player_id);
      }
      // Remove and re-push targetMemberId at the tail so the primary requested member upsert runs last
      const idx = keysToUpsert.indexOf(String(targetMemberId));
      if (idx >= 0) keysToUpsert.splice(idx, 1);
      keysToUpsert.push(String(targetMemberId));
    } else {
      for (const mid of linkedMemberIds) {
        if (String(mid) !== String(targetPlayerId)) pushKey(mid);
      }
      for (const ex of existingRows) {
        if (ex?.player_id && String(ex.player_id) !== String(targetPlayerId)) pushKey(ex.player_id);
      }
      pushKey(targetPlayerId);
    }

    let limits = null;
    for (const pidKey of keysToUpsert) {
      const { data: savedRow, error: upsertErr } = await supabase
        .from('commander_spending_limits')
        .upsert({
          player_id: pidKey,
          member_id: targetMemberId,
          ...parsed,
          enabled,
          updated_at: nowIso
        }, {
          onConflict: 'player_id'
        })
        .select()
        .maybeSingle();
      if (upsertErr) throw upsertErr;
      limits = savedRow;
    }

    const synchronizedResponse = formatSynchronizedLimits(
      { ...(limits || {}), ...parsed, enabled, alerts_enabled: alertsEnabled },
      targetPlayerId,
      targetMemberId
    );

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

    return res.status(200).json({
      success: true,
      data: { limits: synchronizedResponse }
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
