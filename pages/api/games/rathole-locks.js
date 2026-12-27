/**
 * Automated 2-Hour Rathole Prevention & Minimum Re-Entry Stack Lock API
 * Phase 3 Wave 2 - Item #11
 *
 * GET  /api/commander/games/rathole-locks
 *      Lists active locks for the venue and optionally evaluates a player's
 *      buy-in attempt (`member_id` / `player_id`, `game_type`, `stakes`, `requested_buyin_cents`).
 * POST /api/commander/games/rathole-locks
 *      `record_departure` - creates a `commander_rathole_locks` row using venue `rathole_lock_minutes`.
 *      `manager_override` - requires `SUPERVISOR_ROLES` (`owner`/`manager`/`floor`) and non-empty `override_reason`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import {
  CASHIER_VIEW_ROLES,
  SUPERVISOR_ROLES,
  WAITLIST_ROLES,
  denyUnlessRole,
} from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_RATHOLE_LOCK_MINUTES,
  clampRatholeLockMinutes,
  computeRatholeLockWindow,
  evaluateRatholeBuyinAttempt,
} from '../../../src/lib/commander/ratholeGuard';

const RATHOLE_READ_WRITE_ROLES = Array.from(
  new Set([...SUPERVISOR_ROLES, ...CASHIER_VIEW_ROLES, ...WAITLIST_ROLES]),
);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/rathole-locks');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function loadVenueRatholeMinutes(sb, venueId) {
  try {
    const { data, error } = await sb
      .from('commander_venue_settings')
      .select('rathole_lock_minutes')
      .eq('venue_id', venueId)
      .maybeSingle();
    if (error) return DEFAULT_RATHOLE_LOCK_MINUTES;
    return clampRatholeLockMinutes(data?.rathole_lock_minutes);
  } catch {
    return DEFAULT_RATHOLE_LOCK_MINUTES;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, RATHOLE_READ_WRITE_ROLES, 'Rathole Stack Locks')) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const venueId = Number(rawVenueId ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Rathole Stack Locks')) return;

    const sb = getSupabase();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (req.method === 'GET') {
      const memberId = req.query?.member_id ? String(req.query.member_id).trim() : '';
      const playerId = req.query?.player_id ? String(req.query.player_id).trim() : '';

      let query = sb
        .from('commander_rathole_locks')
        .select('id, venue_id, member_id, player_id, player_name, game_type, stakes, departing_stack_cents, table_number, departed_at, expires_at, override_by_staff_id, override_reason, consumed_at, created_at')
        .eq('venue_id', venueId)
        .gt('expires_at', nowIso)
        .order('expires_at', { ascending: false })
        .limit(500);

      if (memberId) query = query.eq('member_id', memberId);
      else if (playerId) query = query.eq('player_id', playerId);

      const { data: locks, error: readErr } = await query;
      if (readErr) throw readErr;

      const activeLocks = Array.isArray(locks) ? locks : [];
      let evaluation = null;
      if (req.query?.requested_buyin_cents !== undefined || req.query?.game_type) {
        evaluation = evaluateRatholeBuyinAttempt({
          activeLocks,
          gameType: req.query?.game_type || '',
          stakes: req.query?.stakes || '',
          requestedBuyinCents: Number(req.query?.requested_buyin_cents) || 0,
          tableMaxBuyinCents: req.query?.table_max_buyin_cents ? Number(req.query.table_max_buyin_cents) : null,
          nowMs,
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          active_locks: activeLocks,
          evaluation,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (!['record_departure', 'manager_override'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_ACTION', message: 'Action Must Be record_departure Or manager_override' },
      });
    }

    if (action === 'record_departure') {
      const playerName = String(body.player_name || '').trim();
      const gameType = String(body.game_type || '').trim();
      const stakes = String(body.stakes || '').trim();
      const departingStackCents = Math.round(Number(body.departing_stack_cents) || 0);

      if (!playerName || !gameType || !stakes || departingStackCents <= 0) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'player_name, game_type, stakes, And Positive departing_stack_cents Are Required',
          },
        });
      }

      const venueMinutes = await loadVenueRatholeMinutes(sb, venueId);
      const lockMinutes = body.lock_minutes !== undefined ? body.lock_minutes : venueMinutes;
      const windowInfo = computeRatholeLockWindow({
        departedAtIso: body.departed_at || nowIso,
        lockMinutes,
        nowMs,
      });

      const insertRow = {
        venue_id: venueId,
        member_id: body.member_id || null,
        player_id: body.player_id || null,
        player_name: playerName.slice(0, 120),
        game_type: gameType.slice(0, 40),
        stakes: stakes.slice(0, 40),
        departing_stack_cents: departingStackCents,
        table_number: Number.isInteger(Number(body.table_number)) ? Number(body.table_number) : null,
        departed_at: windowInfo.departed_at,
        expires_at: windowInfo.expires_at,
      };

      const { data: created, error: insertErr } = await sb
        .from('commander_rathole_locks')
        .insert(insertRow)
        .select('id, venue_id, member_id, player_id, player_name, game_type, stakes, departing_stack_cents, table_number, departed_at, expires_at, created_at')
        .maybeSingle();

      if (insertErr) throw insertErr;

      return res.status(201).json({
        success: true,
        data: {
          lock: created,
          lock_minutes: windowInfo.lock_minutes,
        },
      });
    }

    if (action === 'manager_override') {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Overriding A 2-Hour Rathole Stack Lock')) return;

      const lockId = String(body.lock_id || '').trim();
      const overrideReason = String(body.override_reason || '').trim();
      if (!lockId || overrideReason.length < 3) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'lock_id And A Non-Empty override_reason (Min 3 Characters) Are Required',
          },
        });
      }

      const { data: existing, error: findErr } = await sb
        .from('commander_rathole_locks')
        .select('id, venue_id')
        .eq('id', lockId)
        .maybeSingle();
      if (findErr) throw findErr;
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Rathole Lock Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, existing, 'Rathole Lock')) return;

      const { data: updated, error: updateErr } = await sb
        .from('commander_rathole_locks')
        .update({
          override_by_staff_id: staff.id,
          override_reason: overrideReason.slice(0, 300),
          consumed_at: nowIso,
        })
        .eq('id', lockId)
        .eq('venue_id', venueId)
        .select('id, venue_id, player_name, game_type, stakes, departing_stack_cents, expires_at, override_by_staff_id, override_reason, consumed_at')
        .maybeSingle();

      if (updateErr) throw updateErr;

      return res.status(200).json({
        success: true,
        data: { lock: updated, message: 'Rathole Lock Cleared With Supervisor Override' },
      });
    }
    return undefined;
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/games/rathole-locks] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
