import { advanceDealerString } from './push-string';
/**
 * Dealer Rotations API
 * POST /api/commander/dealers/rotations - Assign, push, push_string, break, return, clock_off
 * GET  /api/commander/dealers/rotations - Get current (and optional today history) rotations
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff, guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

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

async function getRotations(req, res) {
  const { venue_id } = req.query;

  if (!venue_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  const staff = await guardStaff(req, res);
  if (!staff) return;

  if (denyCrossVenue(res, staff, { venue_id }, 'Dealer Rotations')) return;

  const includeEnded = ['1', 'true'].includes(String(req.query.include_ended))
    || ['1', 'true'].includes(String(req.query.history));
  const todayStart = businessDayStartISO(new Date(), await fetchVenueTimeZone(getSupabase(), venue_id));

  try {
    let rotations = [];
    try {
      let query = getSupabase()
        .from('commander_dealer_rotations')
        .select(`
          id,
          started_at,
          ended_at,
          dealer_name,
          table_id,
          table_number,
          dealer_id,
          commander_dealers:dealer_id (id, name, employee_id, certified_games, current_status),
          commander_tables:table_id (id, table_number, game_type, stakes, status)
        `)
        .eq('venue_id', venue_id);
      query = includeEnded
        ? query.or(`ended_at.is.null,started_at.gte.${todayStart}`)
        : query.is('ended_at', null);
      const result = await query.order('started_at', { ascending: false });

      if (result.error) throw result.error;
      rotations = Array.isArray(result.data) ? result.data : [];
    } catch (joinErr) {
      console.warn('[Rotations] Full FK join failed, falling back:', joinErr?.message || joinErr);
      try {
        let query = getSupabase()
          .from('commander_dealer_rotations')
          .select(`
            id,
            started_at,
            ended_at,
            dealer_name,
            table_id,
            table_number,
            dealer_id,
            commander_dealers:dealer_id (id, name, employee_id)
          `)
          .eq('venue_id', venue_id);
        query = includeEnded
          ? query.or(`ended_at.is.null,started_at.gte.${todayStart}`)
          : query.is('ended_at', null);
        const result = await query.order('started_at', { ascending: false });
        if (result.error) throw result.error;
        rotations = Array.isArray(result.data) ? result.data : [];
      } catch (fallbackErr) {
        console.warn('[Rotations] Secondary join failed, using bare select:', fallbackErr?.message || fallbackErr);
        let query = getSupabase()
          .from('commander_dealer_rotations')
          .select('id, started_at, ended_at, dealer_name, table_id, table_number, dealer_id')
          .eq('venue_id', venue_id);
        query = includeEnded
          ? query.or(`ended_at.is.null,started_at.gte.${todayStart}`)
          : query.is('ended_at', null);
        const result = await query.order('started_at', { ascending: false });
        if (result.error) throw result.error;
        rotations = Array.isArray(result.data) ? result.data : [];
      }
    }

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

    return res.status(200).json({
      success: true,
      data: { rotations },
    });
  } catch (error) {
    console.warn('Get rotations error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Get Rotations' },
    });
  }
}

async function endTableRotations(venueId, tableId, tableNumber, nowIso) {
  const displacedDealerIds = new Set();

  // Discover any active dealer(s) currently assigned to this table so their status can be reset to 'available'
  const { data: openByTableId, error: openIdErr } = await getSupabase()
    .from('commander_dealer_rotations')
    .select('id, dealer_id')
    .eq('venue_id', venueId)
    .eq('table_id', tableId)
    .is('ended_at', null);
  if (openIdErr) {
    console.warn('[Rotations] open rotation lookup by table_id warning:', openIdErr?.message || openIdErr);
  } else if (Array.isArray(openByTableId)) {
    openByTableId.forEach(r => { if (r?.dealer_id) displacedDealerIds.add(r.dealer_id); });
  }

  const { error: endIdErr } = await getSupabase()
    .from('commander_dealer_rotations')
    .update({ ended_at: nowIso })
    .eq('venue_id', venueId)
    .eq('table_id', tableId)
    .is('ended_at', null);
  if (endIdErr) throw endIdErr;

  if (tableNumber !== null && tableNumber !== undefined) {
    const { data: openByNum, error: openNumErr } = await getSupabase()
      .from('commander_dealer_rotations')
      .select('id, dealer_id')
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .is('ended_at', null);
    if (openNumErr) {
      console.warn('[Rotations] open rotation lookup by table_number warning:', openNumErr?.message || openNumErr);
    } else if (Array.isArray(openByNum)) {
      openByNum.forEach(r => { if (r?.dealer_id) displacedDealerIds.add(r.dealer_id); });
    }

    const { error: endNumErr } = await getSupabase()
      .from('commander_dealer_rotations')
      .update({ ended_at: nowIso })
      .eq('venue_id', venueId)
      .eq('table_number', tableNumber)
      .is('ended_at', null);
    if (endNumErr) throw endNumErr;
  }

  return Array.from(displacedDealerIds);
}

async function resetDisplacedDealers(venueId, displacedIds, excludeIds = []) {
  const excluded = new Set(excludeIds.filter(Boolean).map(String));
  const toReset = displacedIds.filter(id => id && !excluded.has(String(id)));
  if (toReset.length === 0) return;

  const { error } = await getSupabase()
    .from('commander_dealers')
    .update({ current_status: 'available', break_started_at: null })
    .eq('venue_id', venueId)
    .in('id', toReset);
  if (error) {
    console.warn('[Rotations] reset displaced dealer status warning:', error?.message || error);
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
    if (!isDealerTabletRotationAction(action, table_id)
        && denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Moving Dealers')) return;

    // Verify dealer belongs to venue and is active
    const { data: dealer, error: dealerError } = await getSupabase()
      .from('commander_dealers')
      .select('id, name')
      .eq('id', dealer_id)
      .eq('venue_id', effectiveVenueId)
      .eq('is_active', true)
      .maybeSingle();

    if (dealerError || !dealer) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Dealer Not Found' },
      });
    }

    // Verify table ownership and resolve table_number if table_id provided
    let resolvedTableNumber = null;
    if (table_id) {
      const { data: tbl, error: tblErr } = await getSupabase()
        .from('commander_tables')
        .select('id, table_number')
        .eq('id', table_id)
        .eq('venue_id', effectiveVenueId)
        .maybeSingle();
      if (tblErr || !tbl) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Table Not Found At This Venue' },
        });
      }
      resolvedTableNumber = tbl.table_number ?? null;
    }

    const nowIso = new Date().toISOString();

    if (action === 'push') {
      // End current active rotation for this dealer
      const { error: endSelfErr } = await getSupabase()
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', effectiveVenueId)
        .eq('dealer_id', dealer_id)
        .is('ended_at', null);
      if (endSelfErr) throw endSelfErr;

      if (table_id) {
        // End any displaced dealer's active rotation on destination table AND reset their status to 'available'
        const displacedDealerIds = await endTableRotations(effectiveVenueId, table_id, resolvedTableNumber, nowIso);
        await resetDisplacedDealers(effectiveVenueId, displacedDealerIds, [dealer_id]);

        const { error: statusErr } = await getSupabase()
          .from('commander_dealers')
          .update({ current_status: 'dealing', break_started_at: null })
          .eq('id', dealer_id)
          .eq('venue_id', effectiveVenueId);
        if (statusErr) {
          console.warn('[Rotations] push dealer status warning:', statusErr?.message || statusErr);
        }

        const { data: assignment, error } = await getSupabase()
          .from('commander_dealer_rotations')
          .insert({
            venue_id: effectiveVenueId,
            dealer_id,
            dealer_name: dealer.name,
            table_id,
            table_number: resolvedTableNumber,
            started_at: nowIso,
          })
          .select()
          .maybeSingle();

        if (error) throw error;

        return res.status(201).json({
          success: true,
          data: {
            assignment,
            message: `${dealer.name} Pushed To Table ${resolvedTableNumber ?? table_id}`,
          },
        });
      }

      const { error: pushOffErr } = await getSupabase()
        .from('commander_dealers')
        .update({ current_status: 'available', break_started_at: null })
        .eq('id', dealer_id)
        .eq('venue_id', effectiveVenueId);
      if (pushOffErr) {
        console.warn('[Rotations] push-off dealer status warning:', pushOffErr?.message || pushOffErr);
      }

      return res.status(200).json({
        success: true,
        data: { message: `${dealer.name} Pushed Off Table` },
      });
    }

    if (action === 'break') {
      const { error: endRotErr } = await getSupabase()
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', effectiveVenueId)
        .eq('dealer_id', dealer_id)
        .is('ended_at', null);
      if (endRotErr) throw endRotErr;

      const { error: breakErr } = await getSupabase()
        .from('commander_dealers')
        .update({
          current_status: 'on_break',
          break_started_at: nowIso,
        })
        .eq('id', dealer_id)
        .eq('venue_id', effectiveVenueId);
      if (breakErr) throw breakErr;

      return res.status(200).json({
        success: true,
        data: { message: `${dealer.name} Is Now On Break` },
      });
    }

    if (action === 'return') {
      const { error: retErr } = await getSupabase()
        .from('commander_dealers')
        .update({
          current_status: 'available',
          break_started_at: null,
        })
        .eq('id', dealer_id)
        .eq('venue_id', effectiveVenueId);
      if (retErr) throw retErr;

      return res.status(200).json({
        success: true,
        data: { message: `${dealer.name} Returned To Available` },
      });
    }

    if (action === 'clock_off') {
      const { error: endRotErr } = await getSupabase()
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('venue_id', effectiveVenueId)
        .eq('dealer_id', dealer_id)
        .is('ended_at', null);
      if (endRotErr) throw endRotErr;

      const { error: clockOffErr } = await getSupabase()
        .from('commander_dealers')
        .update({
          current_status: 'off_duty',
          break_started_at: null,
        })
        .eq('id', dealer_id)
        .eq('venue_id', effectiveVenueId);
      if (clockOffErr) throw clockOffErr;

      return res.status(200).json({
        success: true,
        data: { message: `${dealer.name} Clocked Off` },
      });
    }

    // Default: assign to exact table
    if (!table_id) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Table ID Is Required For Assignment' },
      });
    }

    // End any current assignment for this dealer
    const { error: endSelfErr } = await getSupabase()
      .from('commander_dealer_rotations')
      .update({ ended_at: nowIso })
      .eq('venue_id', effectiveVenueId)
      .eq('dealer_id', dealer_id)
      .is('ended_at', null);
    if (endSelfErr) throw endSelfErr;

    // End any current assignment for this table AND reset displaced dealer's status to 'available'
    const displacedDealerIds = await endTableRotations(effectiveVenueId, table_id, resolvedTableNumber, nowIso);
    await resetDisplacedDealers(effectiveVenueId, displacedDealerIds, [dealer_id]);

    const { error: statusErr } = await getSupabase()
      .from('commander_dealers')
      .update({ current_status: 'dealing', break_started_at: null })
      .eq('id', dealer_id)
      .eq('venue_id', effectiveVenueId);
    if (statusErr) {
      console.warn('[Rotations] assign dealer status warning:', statusErr?.message || statusErr);
    }

    const { data: assignment, error } = await getSupabase()
      .from('commander_dealer_rotations')
      .insert({
        venue_id: effectiveVenueId,
        dealer_id,
        dealer_name: dealer.name,
        table_id,
        table_number: resolvedTableNumber,
        started_at: nowIso,
      })
      .select()
      .maybeSingle();

    if (error) throw error;

    return res.status(201).json({
      success: true,
      data: {
        assignment,
        message: `${dealer.name} Assigned To Table ${resolvedTableNumber ?? table_id}`,
      },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create rotation error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create Rotation' },
    });
  }
}
