/**
 * Service Request API
 * POST /api/commander/services/request - Submit a service request
 */
import { tabletRequestId } from '../../../src/lib/commander/tabletRequestId';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DEVICE_CREDENTIAL_HEADER, checkDeviceCredential } from '../../../src/lib/commander/deviceCredential';
import {
  buildServiceRequestDetailsJson,
  normalizeServiceRequestRecord,
} from '@smarter-poker/commander-shared/lib/commander/playerApiContracts';

// 2026-12-10 route audit (CMD-F). A request that said source 'table_tablet'
// and named a room and a table needed nothing else, so anyone could send
// floor, chip and cash-out calls to any room, slowed only by a per-instance
// counter. A paired tablet now proves its room and table with its floor
// device credential, and the room and table are taken from the credential.
// A tablet that no staff member has paired yet holds no credential (pairing
// began on 2026-12-08 and needs a staff PIN on the tablet), so it still
// works, on a budget counted in Postgres per table and per room; when that
// counter cannot be read the request is refused, never waved through.
export const UNPAIRED_TABLET_LIMITS = Object.freeze({
  table: { endpoint: 'services/request:unpaired:table', max: 12, windowMinutes: 10, lockoutMinutes: 10 },
  venue: { endpoint: 'services/request:unpaired:venue', max: 90, windowMinutes: 10, lockoutMinutes: 10 },
});
// What the two tablet pages send. Cash-out calls come from the dealer tablet
// (staff session) and the player's own app, never from a table tablet.
const TABLET_REQUEST_TYPES = ['food', 'drink', 'chips', 'table_change', 'floor'];

/** { ok: true } | { ok: false, retry } | { unavailable: true } */
async function unpairedTabletBudget(supabase, venueId, tableNumber) {
  try {
    const checks = [
      [`venue:${venueId}:table:${tableNumber}`, UNPAIRED_TABLET_LIMITS.table],
      [`venue:${venueId}`, UNPAIRED_TABLET_LIMITS.venue],
    ];
    let worst = 0;
    for (const [identifier, limit] of checks) {
      const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_endpoint: limit.endpoint,
        p_max_requests: limit.max,
        p_window_minutes: limit.windowMinutes,
        p_lockout_minutes: limit.lockoutMinutes,
        p_identifier_type: 'venue',
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[services/request] tablet budget unavailable:', error?.message || error || 'no answer');
        return { unavailable: true };
      }
      if (data.allowed === false) worst = Math.max(worst, Number(data.retry_after) || limit.lockoutMinutes * 60);
    }
    return worst > 0 ? { ok: false, retry: worst } : { ok: true };
  } catch (e) {
    console.error('[services/request] tablet budget unavailable:', e?.message || e);
    return { unavailable: true };
  }
}

export async function verifyActiveVenueTablePresence(supabase, userId, venueId) {
  try {
    const uid = String(userId);
    const [playerSessRes, gamesRes, membersRes, tournRes] = await Promise.all([
      supabase
        .from('commander_player_sessions')
        .select('id, check_out_at, status')
        .eq('venue_id', venueId)
        .eq('player_id', uid)
        .eq('status', 'active')
        .limit(5),
      supabase
        .from('commander_games')
        .select('id')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'running', 'breaking']),
      supabase
        .from('commander_members')
        .select('id')
        .eq('venue_id', venueId)
        .eq('user_id', uid),
      supabase
        .from('commander_tournaments')
        .select('id')
        .eq('venue_id', venueId)
        .in('status', ['running', 'paused', 'final_table']),
    ]);

    if (playerSessRes.error || gamesRes.error || membersRes.error || tournRes.error) {
      return { error: playerSessRes.error || gamesRes.error || membersRes.error || tournRes.error };
    }

    if ((playerSessRes.data || []).some((s) => !s.check_out_at)) {
      return { seated: true };
    }

    const gameIds = (gamesRes.data || []).map((g) => g.id).filter(Boolean);
    if (gameIds.length > 0) {
      const { data: seats, error: seatErr } = await supabase
        .from('commander_seats')
        .select('id')
        .in('game_id', gameIds)
        .eq('player_id', uid)
        .in('status', ['occupied', 'away'])
        .limit(1);
      if (seatErr) return { error: seatErr };
      if (Array.isArray(seats) && seats.length > 0) return { seated: true };
    }

    const memberIds = (membersRes.data || []).map((m) => m.id).filter(Boolean);
    if (memberIds.length > 0) {
      const [tblSessRes, tblSeatRes] = await Promise.all([
        supabase
          .from('commander_table_sessions')
          .select('id')
          .eq('venue_id', venueId)
          .in('member_id', memberIds)
          .in('status', ['active', 'paused', 'meal_break'])
          .limit(1),
        supabase
          .from('commander_table_seats')
          .select('seat_number')
          .eq('venue_id', venueId)
          .in('member_id', memberIds)
          .in('status', ['occupied', 'away'])
          .limit(1),
      ]);
      if (tblSessRes.error || tblSeatRes.error) {
        return { error: tblSessRes.error || tblSeatRes.error };
      }
      if ((tblSessRes.data || []).length > 0 || (tblSeatRes.data || []).length > 0) {
        return { seated: true };
      }
    }

    const tournIds = (tournRes.data || []).map((t) => t.id).filter(Boolean);
    if (tournIds.length > 0) {
      const { data: entries, error: entErr } = await supabase
        .from('commander_tournament_entries')
        .select('id')
        .in('tournament_id', tournIds)
        .eq('player_id', uid)
        .in('status', ['seated', 'active'])
        .limit(1);
      if (entErr) return { error: entErr };
      if (Array.isArray(entries) && entries.length > 0) return { seated: true };
    }

    return { seated: false };
  } catch (err) {
    return { error: err };
  }
}

/** A tablet sends a short note and how the player wants to pay; nothing else is stored for it. */
function tabletDetails(details) {
  const d = details && typeof details === 'object' && !Array.isArray(details) ? details : {};
  const out = {};
  if (typeof d.notes === 'string' && d.notes.trim()) out.notes = d.notes.trim().slice(0, 300);
  if (typeof d.pay_with_comps === 'boolean') out.pay_with_comps = d.pay_with_comps;
  if (d.payment_preference === 'comps' || d.payment_preference === 'cash') out.payment_preference = d.payment_preference;
  return out;
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('services/request');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: PLAYER (Bearer), STAFF (x-staff-session dealer tablet), OR verified TABLET kiosk
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    const body = req.body || {};
    const {
      venue_id,
      request_type,
      details,
      table_id,
      table_number,
      seat_number,
      player_name,
      source
    } = body;

    // Resolve caller: staff tablet, authenticated player, or verified table-tablet kiosk
    let staff = null;
    let user = null;
    try {
      const staffRes = await verifyStaffSession(req);
      if (!staffRes.error && staffRes.staff) staff = staffRes.staff;
    } catch { /* check user/tablet */ }

    // A paired table tablet: the credential names the room and the table.
    let device = null;
    const rawCredential = req.headers?.[DEVICE_CREDENTIAL_HEADER];
    const credentialToken = Array.isArray(rawCredential) ? (rawCredential[0] || '') : (typeof rawCredential === 'string' ? rawCredential.trim() : '');
    if (!staff && credentialToken) {
      const checked = await checkDeviceCredential(credentialToken, getSupabase());
      if (checked.error) {
        return res.status(checked.error.status).json({
          success: false,
          error: { code: checked.error.code, message: checked.error.message }
        });
      }
      if (checked.device.kind !== 'tablet') {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'This Device Is Not Paired To A Table' }
        });
      }
      if (venue_id !== undefined && venue_id !== null && venue_id !== '' && String(venue_id) !== String(checked.device.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'This Tablet Is Paired To Another Room' }
        });
      }
      if (table_number !== undefined && table_number !== null && String(table_number).trim() !== ''
        && parseInt(table_number, 10) !== checked.device.table_number) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'This Tablet Is Paired To Another Table' }
        });
      }
      device = checked.device;
    }

    if (!staff && !device) {
      try {
        user = await getUser(req, res);
      } catch { /* check tablet */ }
    }

    const tabletTableNumber = parseInt(table_number, 10);
    const isUnpairedTablet = !staff && !device && !user && source === 'table_tablet'
      && !!venue_id && Number.isInteger(tabletTableNumber) && tabletTableNumber >= 1 && tabletTableNumber <= 9999;
    if (!staff && !device && !user && !isUnpairedTablet) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Authentication Or Paired Table Tablet Credential Is Required' }
      });
    }
    const isTablet = Boolean(device) || isUnpairedTablet;

    if (isTablet && request_type && !TABLET_REQUEST_TYPES.includes(request_type)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'This Request Cannot Be Sent From A Table Tablet' }
      });
    }

    if (isTablet) {
      const tabletVenue = device ? device.venue_id : venue_id;
      const tabletTable = device ? device.table_number : tabletTableNumber;
      // Verify the table actually exists at this venue
      const { data: tableRow, error: tableErr } = await getSupabase()
        .from('commander_tables')
        .select('id')
        .eq('venue_id', tabletVenue)
        .eq('table_number', tabletTable)
        .maybeSingle();
      if (tableErr) {
        console.error('[services/request] table lookup error:', tableErr.message || tableErr);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Verify Table' }
        });
      }
      if (!tableRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found At This Venue' }
        });
      }
    }

    if (isUnpairedTablet) {
      const budget = await unpairedTabletBudget(getSupabase(), venue_id, tabletTableNumber);
      if (budget.unavailable) {
        return res.status(503).json({
          success: false,
          error: { code: 'SERVICE_UNAVAILABLE', message: 'Service Requests Are Briefly Unavailable - Try Again' }
        });
      }
      if (!budget.ok) {
        res.setHeader('Retry-After', String(budget.retry));
        return res.status(429).json({
          success: false,
          error: { code: 'RATE_LIMITED', message: 'Too Many Service Requests From This Table. A Staff Member Can Pair This Tablet To Lift The Limit.' }
        });
      }
    }

    if (staff && venue_id !== undefined && venue_id !== null && venue_id !== '') {
      if (denyCrossVenue(res, staff, { venue_id }, 'Service Request')) return;
    }

    const effectiveVenueId = (staff && staff.venue_id) ? staff.venue_id : device ? device.venue_id : venue_id;

    try {
      if (!effectiveVenueId || !request_type) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Venue ID And Request Type Are Required' }
        });
      }

      // M-15: For player-authenticated callers (!staff && !device) requesting in-seat table service
      // (non-cashout), verify the player has an active table session or occupied seat at effectiveVenueId.
      if (!staff && !device && user?.id && request_type !== 'cashout') {
        const hasActiveSeat = await verifyActiveVenueTablePresence(getSupabase(), user.id, effectiveVenueId);
        if (hasActiveSeat.error) {
          return res.status(503).json({
            success: false,
            error: { code: 'SEAT_CHECK_UNAVAILABLE', message: 'Could Not Verify Table Session Right Now' }
          });
        }
        if (!hasActiveSeat.seated) {
          return res.status(403).json({
            success: false,
            error: { code: 'ACTIVE_SEAT_REQUIRED', message: 'You Must Have An Active Table Session At This Venue To Request In-Seat Service' }
          });
        }
      }

      // Validate request type
      const validTypes = ['food', 'drink', 'chips', 'table_change', 'cashout', 'floor'];
      if (!validTypes.includes(request_type)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_TYPE', message: 'Invalid Request Type' }
        });
      }

      // Check for existing pending request of same type for authenticated player
      if (user?.id) {
        const { data: existingRequest, error: existingErr } = await getSupabase()
          .from('commander_service_requests')
          .select('id')
          .eq('player_id', user.id)
          .eq('venue_id', effectiveVenueId)
          .eq('request_type', request_type)
          .in('status', ['pending', 'in_progress'])
          .maybeSingle();

        if (existingErr) {
          console.error('[services/request] existing request check error:', existingErr.message || existingErr);
          return res.status(500).json({
            success: false,
            error: { code: 'SERVER_ERROR', message: 'Failed To Check Existing Requests' }
          });
        }

        if (existingRequest) {
          return res.status(400).json({
            success: false,
            error: { code: 'DUPLICATE_REQUEST', message: 'You Already Have A Pending Request Of This Type' }
          });
        }
      }

      // Preserve UUID/string table_id verbatim (never parseInt a UUID!)
      const cleanTableId = typeof table_id === 'string' && table_id.trim()
        ? table_id.trim().slice(0, 128)
        : (typeof table_id === 'number' && Number.isInteger(table_id) ? String(table_id) : null);
      const parsedTableNumber = device
        ? device.table_number
        : table_number !== undefined && table_number !== null && String(table_number).trim() !== ''
          ? parseInt(table_number, 10)
          : null;
      const parsedSeatNumber = seat_number !== undefined && seat_number !== null && String(seat_number).trim() !== ''
        ? parseInt(seat_number, 10)
        : null;

      // An interrupted tablet request replays the same key from its offline queue.
      // The row's primary key is the atomic duplicate guard across server instances.
      const key = req.headers?.['x-idempotency-key'];
      const keyedTablet = source === 'table_tablet' && typeof key === 'string' && key.length > 0;
      if (keyedTablet && key.length > 160) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_KEY', message: 'Invalid Request Key' } });
      }
      const rowId = keyedTablet ? tabletRequestId(key, effectiveVenueId, parsedTableNumber, 'tablet-service') : null;
      const normalizedDetailsPayload = isTablet
        ? {
            ...tabletDetails(details),
            table_id: null,
            table_number: Number.isInteger(parsedTableNumber) && parsedTableNumber > 0 ? parsedTableNumber : null,
            seat_number: Number.isInteger(parsedSeatNumber) && parsedSeatNumber > 0 ? parsedSeatNumber : null,
            source: 'table_tablet',
          }
        : {
            ...buildServiceRequestDetailsJson({
              details,
              notes: body.notes,
              tableNumber: Number.isInteger(parsedTableNumber) && parsedTableNumber > 0 ? parsedTableNumber : null,
              seatNumber: Number.isInteger(parsedSeatNumber) && parsedSeatNumber > 0 ? parsedSeatNumber : null,
            }),
            table_id: cleanTableId,
            ...(player_name ? { player_name } : {}),
            ...(source ? { source } : staff ? { source: 'dealer_tablet' } : {}),
          };

      // Create the service request
      let { data: request, error } = await getSupabase()
        .from('commander_service_requests')
        .insert({
          ...(rowId ? { id: rowId } : {}),
          player_id: user?.id || null,
          venue_id: effectiveVenueId,
          request_type,
          details: normalizedDetailsPayload,
          status: 'pending'
        })
        .select()
        .maybeSingle();

      let replay = false;
      if (error?.code === '23505' && rowId) {
        const existing = await getSupabase().from('commander_service_requests')
          .select('id,request_type,status,details').eq('venue_id', effectiveVenueId).eq('id', rowId).maybeSingle();
        if (existing.error || !existing.data) throw existing.error || new Error('Request Readback Failed');
        if (existing.data.request_type !== request_type || (existing.data.details?.seat_number ?? null) !== (parsedSeatNumber || null)
            || (existing.data.details?.notes || '') !== (tabletDetails(details).notes || '')) {
          return res.status(409).json({ success: false, error: { code: 'REQUEST_CHANGED', message: 'Request Key Already Used For Different Details' } });
        }
        request = existing.data;
        error = null;
        replay = true;
      }
      if (error || !request) throw error || new Error('Missing Request Receipt');

      return res.status(replay ? 200 : 201).json({
        success: true,
        data: {
          request: normalizeServiceRequestRecord({
            ...request,
            table_number: parsedTableNumber ?? table_number ?? null,
            seat_number: parsedSeatNumber ?? seat_number ?? null,
          })
        }
      });
    } catch (error) {
      console.warn('Create service request error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Create Service Request' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
