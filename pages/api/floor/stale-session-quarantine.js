/**
 * Overnight Ghost-Seat & Stale Time-Session (>18h) Auto-Quarantine API (P4-06)
 * GET  /api/commander/floor/stale-session-quarantine?venue_id=...&max_hours=18
 *      Runs `p_dry_run: true` preview via `public.commander_quarantine_stale_sessions`.
 * POST /api/commander/floor/stale-session-quarantine
 *      Runs `p_dry_run: false` quarantine, records staff audit action, and broadcasts
 *      server venue pulses for `['tables', 'waitlist', 'time_billing']`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

const DEFAULT_MAX_HOURS = 18;
const MIN_MAX_HOURS = 6;
const MAX_MAX_HOURS = 168;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/stale-session-quarantine');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseMaxHours(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_MAX_HOURS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(MIN_MAX_HOURS, Math.min(MAX_MAX_HOURS, Math.trunc(n)));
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

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const terminalStaff = await guardStaff(req, res);
    if (!terminalStaff) return;

    let actorStaff = terminalStaff;
    if (req.method === 'POST') {
      const resolved = await resolveApprovingStaff(req, terminalStaff);
      if (resolved.error) {
        return res.status(resolved.error.status).json({
          success: false,
          error: { code: 'STAFF_OVERRIDE_REFUSED', message: resolved.error.message },
        });
      }
      actorStaff = resolved.staff;
    }

    if (denyUnlessRole(res, actorStaff, SUPERVISOR_ROLES, 'Stale Session Quarantine')) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? terminalStaff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }

    if (denyCrossVenue(res, terminalStaff, { venue_id: venueId }, 'Stale Session Quarantine')) return;

    const rawHours = req.method === 'GET' ? req.query?.max_hours : req.body?.max_hours;
    const maxHours = parseMaxHours(rawHours);
    if (maxHours === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_MAX_HOURS', message: 'max_hours Must Be A Valid Integer' },
      });
    }

    const isDryRun = req.method === 'GET' ? true : Boolean(req.body?.dry_run === true);
    const sb = getSupabase();

    const { data: rpcData, error: rpcErr } = await sb.rpc('commander_quarantine_stale_sessions', {
      p_venue_id: venueId,
      p_max_hours: maxHours,
      p_dry_run: isDryRun,
    });

    if (rpcErr) {
      console.warn('[floor/stale-session-quarantine] RPC error:', rpcErr.message || rpcErr);
      return res.status(500).json({
        success: false,
        error: { code: 'QUARANTINE_RPC_FAILED', message: 'Unable To Run Stale Session Quarantine' },
      });
    }

    const payload = rpcData && typeof rpcData === 'object'
      ? rpcData
      : {
          venue_id: venueId,
          max_hours: maxHours,
          cutoff_at: new Date(Date.now() - maxHours * 3600 * 1000).toISOString(),
          dry_run: isDryRun,
          stale_seats_count: 0,
          stale_time_sessions_count: 0,
          stale_seats: [],
          stale_time_sessions: [],
        };

    const staleSeatsCount = Math.max(0, Number(payload.stale_seats_count) || 0);
    const staleSessionsCount = Math.max(0, Number(payload.stale_time_sessions_count) || 0);

    if (!isDryRun) {
      const quarantineMoves = [];
      const seenVacatedKeys = new Set();
      for (const item of [
        ...(Array.isArray(payload.stale_seats) ? payload.stale_seats : []),
        ...(Array.isArray(payload.stale_time_sessions) ? payload.stale_time_sessions : []),
      ]) {
        const tNum = Number(item?.table_number);
        if (!Number.isInteger(tNum) || tNum <= 0) continue;
        const sRaw = Number(item?.seat_number);
        const sNum = Number.isInteger(sRaw) && sRaw > 0 ? sRaw : null;
        const dedupeKey = `${tNum}:${sNum ?? 'all'}:${item?.player_id || item?.member_id || ''}`;
        if (seenVacatedKeys.has(dedupeKey)) continue;
        seenVacatedKeys.add(dedupeKey);
        quarantineMoves.push({
          fromTableNumber: tNum,
          fromSeatNumber: sNum,
          toTableNumber: null,
          toSeatNumber: null,
          playerId: item?.player_id || null,
          memberId: item?.member_id || null,
          playerName: item?.player_name || null,
        });
      }
      if (quarantineMoves.length > 0) {
        await rerouteOpenServiceRequestsOnSeatMove(sb, {
          venueId,
          moves: quarantineMoves,
          reason: 'stale_session_quarantine',
        });
      }

      await recordStaffAction({
        staff: { ...actorStaff, venue_id: venueId },
        req,
        category: 'floor',
        action: 'quarantine_stale_sessions',
        targetType: 'poker_venues',
        targetId: String(venueId),
        targetName: `Venue #${venueId}`,
        changes: {
          max_hours: maxHours,
          stale_seats_count: staleSeatsCount,
          stale_time_sessions_count: staleSessionsCount,
        },
        message: `Quarantined ${staleSeatsCount} Stale Seat(s) And ${staleSessionsCount} Stale Time Session(s) (>${maxHours}h)`,
      });

      await fireServerVenuePulse(venueId, ['tables', 'waitlist', 'time_billing']);
    }

    return res.status(200).json({
      success: true,
      data: {
        venue_id: Number(payload.venue_id ?? venueId),
        max_hours: Number(payload.max_hours ?? maxHours),
        cutoff_at: payload.cutoff_at || null,
        dry_run: Boolean(payload.dry_run ?? isDryRun),
        stale_seats_count: staleSeatsCount,
        stale_time_sessions_count: staleSessionsCount,
        stale_seats: Array.isArray(payload.stale_seats) ? payload.stale_seats : [],
        stale_time_sessions: Array.isArray(payload.stale_time_sessions) ? payload.stale_time_sessions : [],
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[floor/stale-session-quarantine] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
