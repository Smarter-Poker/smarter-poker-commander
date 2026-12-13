/**
 * Staff PIN Lockouts API - GET/DELETE/POST /api/commander/staff/pin-lockouts
 *
 * Lets venue Owners, Managers, and Admins view active Staff PIN lockouts for
 * their own venue and clear either a single lockout or all active lockouts.
 *
 * Security invariants:
 *  - Guarded by guardStaff + denyUnlessRole(MANAGER_ROLES).
 *  - Strictly filtered to caller's staff.venue_id before returning or deleting.
 *  - Never exposes raw IP addresses, device tokens, or internal identifiers.
 *  - Every clear action is recorded in the Commander audit log.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { logAction, AuditActions } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

export const PIN_LOCKOUT_ENDPOINTS = Object.freeze([
  'staff/verify-pin',
  'staff/verify-pin:fail',
  'staff/verify-pin:fail:hour',
  'staff/verify-pin:fail:day',
  'staff/verify-pin:known-fail',
  'staff/verify-pin:known-fail:day',
]);

const IPV4_RE = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const IPV6_RE = /[0-9a-f]{0,4}:[0-9a-f]{0,4}:[0-9a-f]{0,4}/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('staff/pin-lockouts');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function belongsToVenue(identifier, venueId) {
  if (typeof identifier !== 'string' || !identifier) return false;
  const vid = String(venueId ?? '').trim();
  if (!vid) return false;
  return identifier === `venue:${vid}` || identifier.endsWith(`:${vid}`);
}

export function classifyLockoutScope(identifier, venueId) {
  const vid = String(venueId ?? '').trim();
  if (identifier === `venue:${vid}`) {
    return { scope: 'venue', label: 'Venue-Wide PIN Lockout' };
  }
  if (typeof identifier === 'string' && identifier.startsWith('staff:') && identifier.endsWith(`:${vid}`)) {
    return { scope: 'staff', label: 'Staff Session' };
  }
  if (typeof identifier === 'string' && identifier.startsWith('device:') && identifier.endsWith(`:${vid}`)) {
    return { scope: 'device', label: 'Enrolled Terminal' };
  }
  return { scope: 'terminal', label: 'Terminal Rate Limit' };
}

function sanitizeBlockReason(rawReason) {
  if (typeof rawReason !== 'string') return 'Too Many Failed PIN Attempts';
  const trimmed = rawReason.trim();
  if (!trimmed || IPV4_RE.test(trimmed) || IPV6_RE.test(trimmed)) {
    return 'Too Many Failed PIN Attempts';
  }
  return trimmed;
}

function sanitizeLockoutRow(row, venueId, nowMs) {
  const blockedMs = row?.blocked_until ? new Date(row.blocked_until).getTime() : 0;
  if (!Number.isFinite(blockedMs) || blockedMs <= nowMs) return null;
  const { scope, label } = classifyLockoutScope(row.identifier, venueId);
  return {
    id: row.id,
    scope,
    label,
    endpoint: row.endpoint,
    request_count: Number(row.request_count) || 0,
    max_requests: Number(row.max_requests) || 0,
    blocked_until: row.blocked_until,
    remaining_seconds: Math.max(1, Math.ceil((blockedMs - nowMs) / 1000)),
    block_reason: sanitizeBlockReason(row.block_reason),
  };
}

function auditClearAction() {
  if (AuditActions && AuditActions.SETTINGS_UPDATE && typeof AuditActions.SETTINGS_UPDATE === 'object') {
    return AuditActions.SETTINGS_UPDATE;
  }
  return { action: 'pin_lockout_cleared', category: 'settings' };
}

async function handleGet(req, res, staff, vid) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: rows, error } = await getSupabase()
    .from('commander_rate_limits')
    .select('id, identifier, identifier_type, endpoint, request_count, max_requests, is_blocked, blocked_until, block_reason')
    .in('endpoint', PIN_LOCKOUT_ENDPOINTS)
    .gt('blocked_until', nowIso);

  if (error) {
    console.warn('[staff/pin-lockouts] list error:', error.message || error);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load PIN Lockouts' },
    });
  }

  const lockouts = (rows || [])
    .filter((row) => belongsToVenue(row.identifier, vid))
    .map((row) => sanitizeLockoutRow(row, vid, nowMs))
    .filter(Boolean)
    .sort((a, b) => b.remaining_seconds - a.remaining_seconds);

  return res.status(200).json({
    success: true,
    data: {
      lockouts,
      count: lockouts.length,
    },
  });
}

async function handleClear(req, res, staff, vid) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (req.method === 'POST' && body.action !== 'clear') {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Clear Lockout Action' },
    });
  }

  const rawId = req.query?.id !== undefined && req.query?.id !== '' ? req.query.id : body.id;
  const hasTargetId = rawId !== undefined && rawId !== null && String(rawId).trim() !== '';

  const db = getSupabase();

  if (hasTargetId) {
    const targetId = String(rawId).trim();
    if (targetId.length > 128) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Lockout ID' },
      });
    }

    const { data: row, error: fetchError } = await db
      .from('commander_rate_limits')
      .select('id, identifier, endpoint, blocked_until')
      .eq('id', targetId)
      .maybeSingle();

    if (fetchError) {
      console.warn('[staff/pin-lockouts] lookup error:', fetchError.message || fetchError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load PIN Lockout' },
      });
    }

    if (!row || !PIN_LOCKOUT_ENDPOINTS.includes(row.endpoint) || !belongsToVenue(row.identifier, vid)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'PIN Lockout Not Found' },
      });
    }

    const { error: deleteError } = await db
      .from('commander_rate_limits')
      .delete()
      .eq('id', row.id);

    if (deleteError) {
      console.warn('[staff/pin-lockouts] delete error:', deleteError.message || deleteError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Clear PIN Lockout' },
      });
    }

    const classified = classifyLockoutScope(row.identifier, vid);
    try {
      await logAction(auditClearAction(), {
        venueId: staff.venue_id,
        staffId: staff.id || null,
        userId: staff.user_id || null,
        targetType: 'commander_rate_limits',
        targetId: String(row.id),
        targetName: classified.label,
        metadata: {
          action_detail: 'pin_lockout_cleared',
          scope: classified.scope,
          endpoint: row.endpoint,
          cleared_count: 1,
        },
        req,
      });
    } catch (auditErr) {
      console.warn('[staff/pin-lockouts] audit error:', auditErr?.message || auditErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        cleared: 1,
        cleared_ids: [row.id],
      },
    });
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: rows, error: listError } = await db
    .from('commander_rate_limits')
    .select('id, identifier, endpoint, blocked_until')
    .in('endpoint', PIN_LOCKOUT_ENDPOINTS)
    .gt('blocked_until', nowIso);

  if (listError) {
    console.warn('[staff/pin-lockouts] clear-all list error:', listError.message || listError);
    return res.status(500).json({
      success: false,
      error: { code: 'DATABASE_ERROR', message: 'Failed To Load PIN Lockouts' },
    });
  }

  const ownedRows = (rows || []).filter((row) => {
    if (!belongsToVenue(row.identifier, vid)) return false;
    const blockedMs = row.blocked_until ? new Date(row.blocked_until).getTime() : 0;
    return Number.isFinite(blockedMs) && blockedMs > nowMs;
  });

  const clearedIds = ownedRows.map((row) => row.id);

  if (clearedIds.length > 0) {
    const { error: deleteError } = await db
      .from('commander_rate_limits')
      .delete()
      .in('id', clearedIds);

    if (deleteError) {
      console.warn('[staff/pin-lockouts] clear-all delete error:', deleteError.message || deleteError);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Clear PIN Lockouts' },
      });
    }
  }

  const clearedScopes = [...new Set(ownedRows.map((row) => classifyLockoutScope(row.identifier, vid).scope))];
  try {
    await logAction(auditClearAction(), {
      venueId: staff.venue_id,
      staffId: staff.id || null,
      userId: staff.user_id || null,
      targetType: 'commander_rate_limits',
      targetId: `venue:${vid}`,
      targetName: 'All Active PIN Lockouts',
      metadata: {
        action_detail: 'pin_lockout_cleared',
        scopes: clearedScopes,
        cleared_count: clearedIds.length,
      },
      req,
    });
  } catch (auditErr) {
    console.warn('[staff/pin-lockouts] audit error:', auditErr?.message || auditErr);
  }

  return res.status(200).json({
    success: true,
    data: {
      cleared: clearedIds.length,
      cleared_ids: clearedIds,
    },
  });
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET' && req.method !== 'DELETE' && req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const limit = req.method === 'GET' ? LIMITS.read : LIMITS.write;
    if (!applyRateLimit(req, res, limit)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'PIN Lockout Controls')) return;

    const vid = String(staff.venue_id ?? '').trim();
    if (!vid) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Venue Scope Required' },
      });
    }

    if (req.method === 'GET') {
      return await handleGet(req, res, staff, vid);
    }
    return await handleClear(req, res, staff, vid);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] staff/pin-lockouts:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
