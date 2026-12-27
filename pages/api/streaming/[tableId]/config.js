/**
 * Streaming Config API
 * PATCH /api/commander/streaming/[tableId]/config - Update stream configuration
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyUnlessRole, hasRole, MANAGER_ROLES, SUPERVISOR_ROLES } from '../../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { verifyDualCustody } from '../../../../src/lib/commander/dualCustody';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/[tableId]/config');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const OVERLAY_SECRET_KEY_RE = /(?:stream[_-]?key|rtmp[_-]?key|rtmp[_-]?url|ingest[_-]?url|ingest[_-]?key|api[_-]?key|access[_-]?token|refresh[_-]?token|bearer|secret|password|private[_-]?key|auth[_-]?token|webhook[_-]?secret|whip[_-]?token)/i;

export function stripOverlaySecrets(input, depth = 0) {
  if (depth > 4 || !input || typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((v) => stripOverlaySecrets(v, depth + 1));
  }
  const clean = {};
  for (const [key, val] of Object.entries(input)) {
    if (OVERLAY_SECRET_KEY_RE.test(key)) continue;
    if (typeof val === 'string' && /^(?:rtmps?:\/\/|srt:\/\/)/i.test(val.trim())) {
      continue;
    }
    clean[key] = typeof val === 'object' && val !== null
      ? stripOverlaySecrets(val, depth + 1)
      : val;
  }
  return clean;
}

// Auth: STAFF - requires valid staff session scoped to table's venue
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Auth guard: require staff auth
    const _staff = await guardStaff(req, res);
    if (!_staff) return;
    // 2026-12-10 route audit: any staff session could start, stop or
    // reconfigure a table stream (hole-card display included). The Streaming
    // screen is open to owner, manager, dual rate and floor only.
    if (denyUnlessRole(res, _staff, SUPERVISOR_ROLES, 'Stream Settings')) return;

    if (req.method !== 'PATCH') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const { tableId } = req.query;
    const { venue_id, platforms, delay_minutes, overlay_config } = req.body || {};

    if (!tableId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Table ID Required' }
      });
    }

    // Reject explicit cross-venue body parameter immediately (ST-P0-1)
    if (venue_id !== undefined && venue_id !== null && venue_id !== '') {
      if (denyCrossVenue(res, _staff, { venue_id }, 'Stream Configuration')) return;
    }

    // Preserve explicit 0-minute delay using nullish coalescing (ST-P0-5)
    const parsedDelay = delay_minutes !== undefined && delay_minutes !== null && delay_minutes !== ''
      ? Number(delay_minutes)
      : 15;

    if (!Number.isFinite(parsedDelay) || parsedDelay < 0 || parsedDelay > 120) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Stream Delay Must Be Between 0 And 120 Minutes' }
      });
    }

    if (
      overlay_config !== undefined &&
      overlay_config !== null &&
      (typeof overlay_config !== 'object' || Array.isArray(overlay_config) || JSON.stringify(overlay_config).length > 8000)
    ) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Overlay Configuration' }
      });
    }

    // M-25: Strip / redact any stream keys, RTMP ingest URLs, or secrets from overlay_config
    let safeOverlay = overlay_config && typeof overlay_config === 'object' && !Array.isArray(overlay_config)
      ? stripOverlaySecrets(overlay_config)
      : {};

    // Restrict disabling hole-card security lock to owners and managers.
    // 2026-12-10 (CMD-J): the test was `=== false`, so a value such as 0 or
    // "off" skipped the role check, and `admin` (a manager everywhere else)
    // was refused. Any value other than true now means "off", needs a manager
    // role, and is stored as the boolean false.
    const lockSent = safeOverlay.holeCardSecurityLock !== undefined;
    const lockOff = lockSent && safeOverlay.holeCardSecurityLock !== true;
    if (lockSent) safeOverlay = { ...safeOverlay, holeCardSecurityLock: !lockOff };
    if (lockOff && !hasRole(_staff, MANAGER_ROLES)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Owner Or Manager Role Required To Disable Hole-Card Security Lock'
        }
      });
    }

    // Hole-card security lock enforcement (ST-P1-2)
    if ((safeOverlay.showHoleCards || safeOverlay.rfidEnabled) && safeOverlay.holeCardSecurityLock !== false && parsedDelay < 15) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'SECURITY_DELAY_REQUIRED',
          message: 'Hole-Card Security Lock Requires At Least 15 Minutes Delay'
        }
      });
    }

    try {
      // Load table by id first and enforce fail-closed venue ownership (ST-P0-1)
      const { data: table, error: tableError } = await getSupabase()
        .from('commander_tables')
        .select('id, venue_id')
        .eq('id', tableId)
        .maybeSingle();

      if (tableError) throw tableError;
      if (!table) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found' }
        });
      }

      if (denyCrossVenue(res, _staff, table, 'Table')) return;
      const targetVenueId = table.venue_id;

      // Update or insert stream config scoped to verified table + venue
      const { data: existingStream, error: existingErr } = await getSupabase()
        .from('commander_streams')
        .select('id, overlay_config')
        .eq('table_id', tableId)
        .eq('venue_id', targetVenueId)
        .maybeSingle();

      if (existingErr) throw existingErr;

      // P2-11: Disabling an armed hole-card security lock on an existing stream
      // or with RFID explicitly enabled requires TWO-PERSON manager dual custody
      const wasArmedLock = Boolean(existingStream && existingStream.overlay_config?.holeCardSecurityLock !== false);
      if (lockOff && (wasArmedLock || safeOverlay.rfidEnabled === true)) {
        const hasSecondFactor = Boolean(
          req.body?.dual_custody_pin
          || req.body?.second_manager_pin
          || req.body?.approver_pin
          || req.body?.manager_pin
          || req.body?.second_staff_session
          || req.body?.approver_session
          || req.headers?.['x-approver-pin']
          || req.headers?.['x-manager-pin']
          || req.headers?.['x-second-staff-session']
          || req.headers?.['x-approver-session']
        );
        if (!hasSecondFactor) {
          return res.status(403).json({
            success: false,
            code: 'DUAL_CUSTODY_REQUIRED',
            error: {
              code: 'DUAL_CUSTODY_REQUIRED',
              message: 'Two-Person Manager Approval Required To Disable Hole-Card Security Lock',
            },
          });
        }
        const dualCheck = await verifyDualCustody(getSupabase(), {
          venueId: targetVenueId,
          actorStaff: _staff,
          terminalStaff: _staff,
          req,
          forceDualCustody: true,
          what: 'Disabling Hole-Card Security Lock',
        });
        if (!dualCheck.verified) {
          return res.status(dualCheck.status || 403).json({
            success: false,
            code: 'DUAL_CUSTODY_REQUIRED',
            error: {
              code: 'DUAL_CUSTODY_REQUIRED',
              message: 'Two-Person Manager Approval Required To Disable Hole-Card Security Lock',
            },
          });
        }
      }

      const safePlatforms = Array.isArray(platforms) ? platforms : [];

      let result;
      if (existingStream) {
        const { data, error } = await getSupabase()
          .from('commander_streams')
          .update({
            platforms: safePlatforms,
            delay_minutes: parsedDelay,
            overlay_config: safeOverlay
          })
          .eq('id', existingStream.id)
          .eq('venue_id', targetVenueId)
          .select()
          .maybeSingle();

        if (error) throw error;
        result = data;
      } else {
        const { data, error } = await getSupabase()
          .from('commander_streams')
          .insert({
            table_id: tableId,
            venue_id: targetVenueId,
            platforms: safePlatforms,
            delay_minutes: parsedDelay,
            overlay_config: safeOverlay,
            status: 'offline'
          })
          .select()
          .maybeSingle();

        if (error) throw error;
        result = data;
      }

      const safeResult = result && typeof result === 'object'
        ? { ...result, overlay_config: stripOverlaySecrets(result.overlay_config || {}) }
        : result;

      return res.status(200).json({
        success: true,
        data: { stream: safeResult }
      });
    } catch (error) {
      console.warn('Update stream config error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Update Stream Config' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
