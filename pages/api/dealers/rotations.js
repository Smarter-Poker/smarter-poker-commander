import { floorTransaction } from '../../../src/lib/commander/floorOperationServer';
import { advanceDealerString, loadRoomDownMinutes } from './push-string';
/**
 * Dealer Rotations API
 * POST /api/commander/dealers/rotations - Assign, push, push_string, break, return, clock_off
 * GET  /api/commander/dealers/rotations - Get current (and optional today history) rotations
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { denyUnlessRole, hasRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { staffByRosterRow } from '../../../src/lib/commander/dealerRosterSync';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { dealerPortraits } from '../../../src/lib/commander/dealerPortrait';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';
import { broadcastTvDealerRotation } from '../../../src/lib/commander/dealerRotationSync';
import { BREAK_TABLE_BREAK_MINUTES, isBreakTable, sendRelievedDealerToBreak } from '../../../src/lib/commander/dealerBreakTable';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/rotations');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'GET') {
      return getRotations(req, res);
    }

    if (req.method === 'POST') {
      return createRotation(req, res);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

/**
 * Put each rotation's roster row on it as `commander_dealers`. The rotation
 * already carries the dealer's name, so a failed read costs only the details.
 */
async function attachDealerDetails(db, venueId, rotations) {
  const ids = [...new Set(rotations.map((r) => r.dealer_id).filter(Boolean).map(String))];
  if (ids.length === 0) return rotations;
  const { data, error } = await db
    .from('commander_dealers')
    .select('id, name, employee_id, certified_games, current_status')
    .eq('venue_id', venueId)
    .in('id', ids);
  if (error) {
    console.warn('[Rotations] Dealer details read failed:', error.message || error);
    return rotations;
  }
  const byId = new Map((Array.isArray(data) ? data : []).map((d) => [String(d.id), d]));
  return rotations.map((r) => {
    const dealer = r.dealer_id ? byId.get(String(r.dealer_id)) : null;
    return dealer ? { ...r, commander_dealers: dealer } : r;
  });
}

async function getRotations(req, res) {
  const { venue_id } = req.query;

  if (!venue_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  const staff = await guardStaffOrTvRead(req, res, getSupabase);
  if (!staff) return;

  if (denyCrossVenue(res, staff, { venue_id }, 'Dealer Rotations')) return;

  const includeEnded = ['1', 'true'].includes(String(req.query.include_ended))
    || ['1', 'true'].includes(String(req.query.history));
  // Rotation History covers the room's business day, which starts at its
  // configured rollover hour, not at midnight: an 8 PM to 4 AM shift kept its
  // pre-midnight rotations only until 12:00 AM before (2026-12-11).
  const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
  const todayStart = businessDayStartISO(new Date(), timeZone, rolloverHour);

  try {
    // dealer_id has no foreign key (60 old rows point at deleted dealers), so the
    // database cannot embed the dealer: asking it to failed on every request, cost
    // two extra reads and dropped the dealer's details. They are attached below.
    const readRotations = async (columns) => {
      let query = getSupabase().from('commander_dealer_rotations').select(columns).eq('venue_id', venue_id);
      query = includeEnded
        ? query.or(`ended_at.is.null,started_at.gte.${todayStart}`)
        : query.is('ended_at', null);
      const { data, error } = await query.order('started_at', { ascending: false });
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    };
    const ROTATION_COLUMNS = 'id, started_at, ended_at, dealer_name, table_id, table_number, dealer_id';
    let rotations;
    try {
      rotations = await readRotations(
        `${ROTATION_COLUMNS}, commander_tables:table_id (id, table_number, game_type, stakes, status)`
      );
    } catch (joinErr) {
      console.warn('[Rotations] Table join failed, using bare select:', joinErr?.message || joinErr);
      rotations = await readRotations(ROTATION_COLUMNS);
    }

    rotations = await attachDealerDetails(getSupabase(), venue_id, rotations);

    // Ensure every rotation carries commander_tables & table_id when matching venue table exists
    const needsTableEnrichment = rotations.some(r => !r.commander_tables || !r.table_id);
    if (needsTableEnrichment && rotations.length > 0) {
      try {
        const { data: venueTables, error: venueTablesErr } = await getSupabase()
          .from('commander_tables')
          .select('id, table_number, game_type, stakes, status')
          .eq('venue_id', venue_id);
        if (venueTablesErr) console.error('[dealers/rotations] venue tables enrichment failed:', venueTablesErr.message || venueTablesErr);
        if (Array.isArray(venueTables) && venueTables.length > 0) {
          const byId = new Map(venueTables.map(t => [String(t.id), t]));
          const byNum = new Map(venueTables.map(t => [String(t.table_number), t]));
          rotations = rotations.map(r => {
            const matched = (r.table_id ? byId.get(String(r.table_id)) : null)
              || (r.table_number != null ? byNum.get(String(r.table_number)) : null);
            if (!matched) return r;
            return {
              ...r,
              table_id: r.table_id || matched.id,
              table_number: r.table_number ?? matched.table_number,
              commander_tables: r.commander_tables || matched,
            };
          });
        }
      } catch (enrichErr) {
        console.warn('[Rotations] Table enrichment warning (non-critical):', enrichErr?.message || enrichErr);
      }
    }

    // Table Tablets draws the dealer from this feed, so an open down carries the
    // dealer's picture (2026-12-22: it asked for a photo column that does not
    // exist and always showed the placeholder). Not sent to a TV, which draws none.
    if (!staff.isTvDevice) {
      const pictures = await dealerPortraits(getSupabase(), {
        venueId: venue_id,
        dealerIds: rotations.filter((r) => !r.ended_at).map((r) => r.dealer_id),
      });
      rotations = rotations.map((r) => (
        !r.ended_at && r.dealer_id ? { ...r, dealer_photo_url: pictures.get(String(r.dealer_id)) || null } : r
      ));
    }

    const sanitizedRotations = staff.isTvDevice
      ? rotations.map((r) => {
          if (!r?.commander_dealers || typeof r.commander_dealers !== 'object') return r;
          const { employee_id: _stripEmpId, ...safeDealer } = r.commander_dealers;
          return { ...r, commander_dealers: safeDealer };
        })
      : rotations;

    return res.status(200).json({
      success: true,
      data: { rotations: sanitizedRotations,
        // The room's saved down length, for the pit wallboard.
        down_minutes: await loadRoomDownMinutes(getSupabase(), venue_id), },
    });
  } catch (error) {
    console.warn('Get rotations error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Get Rotations' },
    });
  }
}

export function isDealerTabletRotationAction(action, tableId) {
  if (action === 'break' || action === 'return') return true;
  return action === 'push' && !tableId;
}

async function createRotation(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { venue_id, dealer_id, table_id, action } = body;

  const staff = await guardWriteStaff(req, res);
  if (!staff) return;

  const effectiveVenueId = venue_id || staff.venue_id;
  if (!effectiveVenueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Dealer Rotations')) return;

  try {
    // Atomic String Push (does not require a single dealer_id)
    if (action === 'push_string') {
      // 2026-12-10 route audit (CMD-F): pushing the whole string moves every
      // dealer on it and stopped at a staff session. Only the Dealer Rotation
      // page sends it (owner, manager, dual rate, floor). The single-dealer
      // actions below are sent by dealer tablets and are unchanged.
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Pushing The Dealer String')) return;
      return await advanceDealerString(req, res, effectiveVenueId, staff);
    }

    if (!dealer_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Dealer ID Is Required' },
      });
    }

    // 2026-12-10 route audit (CMD-J): assigning a dealer to a table, pushing
    // one onto a table and clocking one off answered any staff session
    // (cashier and security included), while the screens that send them are
    // the Dealers page (owner, manager), Dealer Rotation and the Floor (dual
    // rate, floor). Those moves are floor and above. A dealer tablet still
    // sends break, return and a push OFF its own table (no table_id), so
    // those stay open to the tablet's session.
    if (!isDealerTabletRotationAction(action, table_id)) {
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Moving Dealers')) return;
    } else if (!hasRole(staff, SUPERVISOR_ROLES)) {
      // M-12: Non-supervisor callers may only push/break/return their OWN verified dealer identity or badge.
      const { data: dealerRow, error: dealerReadErr } = await getSupabase()
        .from('commander_dealers')
        .select('id, venue_id, name, user_id, employee_id, is_active')
        .eq('id', dealer_id)
        .eq('venue_id', effectiveVenueId)
        .maybeSingle();
      if (dealerReadErr) {
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Verify Dealer Identity' },
        });
      }
      if (!dealerRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Dealer Not Found In This Venue' },
        });
      }

      const staffUserIds = [staff.user_id, staff.linked_user_id].filter(Boolean).map(String);
      let isOwnDealer =
        (staff.id && String(staff.id) === String(dealerRow.id)) ||
        (dealerRow.user_id && staffUserIds.includes(String(dealerRow.user_id)));

      if (!isOwnDealer) {
        const mapped = staffByRosterRow([staff], [dealerRow]).get(String(dealerRow.id));
        if (mapped && staff.id && String(mapped.id) === String(staff.id)) {
          isOwnDealer = true;
        }
      }

      // Shared dealer-tablet session (no conflicting linked user_id on staff or dealerRow)
      if (!isOwnDealer && staffUserIds.length === 0 && !dealerRow.user_id) {
        isOwnDealer = true;
      }

      const rawBadge = typeof (body.dealer_badge ?? body.badge_code ?? body.qr_code) === 'string'
        ? String(body.dealer_badge ?? body.badge_code ?? body.qr_code).trim()
        : '';
      if (!isOwnDealer && rawBadge) {
        const { data: badgeStaff, error: badgeErr } = await getSupabase()
          .from('commander_staff')
          .select('id, user_id, linked_user_id, display_name, role, is_active, qr_code')
          .eq('venue_id', effectiveVenueId)
          .eq('qr_code', rawBadge)
          .eq('is_active', true)
          .maybeSingle();
        if (!badgeErr && badgeStaff) {
          const badgeUsers = [badgeStaff.user_id, badgeStaff.linked_user_id].filter(Boolean).map(String);
          const badgeMapped = staffByRosterRow([badgeStaff], [dealerRow]).get(String(dealerRow.id));
          if (
            String(badgeStaff.id) === String(dealerRow.id) ||
            (dealerRow.user_id && badgeUsers.includes(String(dealerRow.user_id))) ||
            (badgeMapped && String(badgeMapped.id) === String(badgeStaff.id))
          ) {
            isOwnDealer = true;
          }
        }
      }

      if (!isOwnDealer) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Supervisor Permission Or Verified Own Dealer Badge Is Required For Break Actions',
          },
        });
      }
    }

    const change = { dealer_id, table_id: table_id || null, action: action || 'assign' };
    for (const field of ['expected_rotation', 'expected_status', 'expected_target_rotation']) {
      if (Object.hasOwn(body, field)) change[field] = body[field];
    }
    // Seating a dealer at a break table relieves whoever is there: remember
    // who that is, so they can be sent on their timed break once the move is
    // written (src/lib/commander/dealerBreakTable.js). A failed read relieves nobody.
    let relievedAtBreakTable = null;
    if (table_id && ['assign', 'push'].includes(change.action)) {
      try {
        const { data: target, error: targetErr } = await getSupabase()
          .from('commander_tables')
          .select('id, table_number, features')
          .eq('id', table_id)
          .eq('venue_id', effectiveVenueId)
          .maybeSingle();
        if (targetErr) throw targetErr;
        if (target && isBreakTable(target)) {
          const { data: seated, error: seatedErr } = await getSupabase()
            .from('commander_dealer_rotations')
            .select('id, dealer_id, dealer_name, table_id, table_number')
            .eq('venue_id', effectiveVenueId)
            .is('ended_at', null)
            .or(`table_id.eq.${target.id},table_number.eq.${Number(target.table_number)}`)
            .order('started_at', { ascending: false })
            .limit(1);
          if (seatedErr) throw seatedErr;
          const current = Array.isArray(seated) ? seated[0] : null;
          if (current?.dealer_id && String(current.dealer_id) !== String(dealer_id)) relievedAtBreakTable = current;
        }
      } catch (readErr) {
        console.warn('[dealers/rotations] break table read warning:', readErr?.message || readErr);
      }
    }
    let committed = false;
    let syncedTableNumber = null;
    const result = await floorTransaction(
      res,
      body.request_id,
      async (p_key) => {
        const rpcRes = await getSupabase().rpc('commander_floor_dealer', {
          p_key,
          p_venue: effectiveVenueId,
          p_change: change,
        });
        if (!rpcRes?.error) {
          committed = true;
          const tNum = rpcRes?.data?.table_number ?? rpcRes?.data?.rotation?.table_number ?? null;
          syncedTableNumber = Number.isInteger(Number(tNum)) && Number(tNum) > 0 ? Number(tNum) : null;
        }
        return rpcRes;
      },
      table_id && ['assign', 'push'].includes(change.action) ? 201 : 200,
      async (data) => {
        if (!relievedAtBreakTable) return;
        const rest = await sendRelievedDealerToBreak(getSupabase(), {
          venueId: effectiveVenueId,
          dealerId: relievedAtBreakTable.dealer_id,
          rotationId: relievedAtBreakTable.id,
        });
        if (rest.onBreak && data && typeof data === 'object') {
          data.sent_to_break = {
            id: relievedAtBreakTable.dealer_id,
            name: relievedAtBreakTable.dealer_name || 'Dealer',
            break_minutes: BREAK_TABLE_BREAK_MINUTES,
            break_ends_at: rest.break_ends_at,
          };
        }
      }
    );
    if (committed) {
      broadcastTableSync({
        venueId: effectiveVenueId,
        tableNumber: syncedTableNumber,
        reason: `dealer_rotation_${change.action}`,
        event_type: 'dealer_rotation',
      });
      // Wall TVs: the same change, on the channel they listen to. Awaited (2 s cap):
      // a serverless function can stop as soon as its handler returns.
      await broadcastTvDealerRotation({ venueId: effectiveVenueId, reason: `dealer_rotation_${change.action}` });
    }
    return result;
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create rotation error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create Rotation' },
    });
  }
}
