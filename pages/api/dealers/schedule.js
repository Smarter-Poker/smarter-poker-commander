/**
 * Dealer Schedule API - GET/POST /api/commander/dealers/schedule
 * View and create dealer rotation assignments
 * Reference: ENHANCEMENTS.md - Dealer Management Suite
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, requireStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDayRange } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/schedule');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function authenticateScheduleStaff(req, res, venueId, allowedRoles = null) {
  if (req.headers['x-staff-session']) {
    const staff = await guardStaff(req, res);
    if (!staff) return null;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Schedule')) return null;
    if (allowedRoles && !allowedRoles.includes(staff.role)) {
      res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Insufficient Staff Role' },
      });
      return null;
    }
    return staff;
  }
  return requireStaff(req, res, venueId, allowedRoles);
}

export default async function handler(req, res) {
  try {
    // Venue-scoped staff schedule: never cache at CDN edge
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'GET') {
      return handleList(req, res);
    } else if (req.method === 'POST') {
      return handleCreate(req, res);
    }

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

async function handleList(req, res) {
  const { venue_id, dealer_id, date, active_only } = req.query;

  if (!venue_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
    });
  }

  const staff = await authenticateScheduleStaff(req, res, venue_id);
  if (!staff) return;

  try {
    let query = getSupabase()
      .from('commander_dealer_rotations')
      .select(`
        *,
        commander_tables (id, table_number, status)
      `)
      .eq('venue_id', venue_id)
      .order('started_at', { ascending: false });

    if (dealer_id) {
      query = query.eq('dealer_id', dealer_id);
    }

    if (date) {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
      const day = businessDayRange(String(date), timeZone, rolloverHour);
      if (day) query = query.gte('started_at', day.start).lt('started_at', day.end);
    }

    if (active_only === 'true') {
      query = query.is('ended_at', null);
    }

    const { data: rotations, error } = await query;

    if (error) throw error;

    return res.status(200).json({
      success: true,
      data: { rotations: rotations || [] },
    });
  } catch (error) {
    console.warn('List dealer schedule error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Fetch Dealer Schedule' },
    });
  }
}

async function handleCreate(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { venue_id, dealer_id, table_id } = body;

  if (!venue_id || !dealer_id || !table_id) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_FIELDS', message: 'Venue ID, Dealer ID, And Table ID Are Required' },
    });
  }

  const staff = await authenticateScheduleStaff(req, res, venue_id, ['owner', 'manager', 'dualrate', 'floor']);
  if (!staff) return;

  try {
    const { data: dealer, error: dealerError } = await getSupabase()
      .from('commander_dealers')
      .select('id, name, is_active')
      .eq('id', dealer_id)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (dealerError || !dealer) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Dealer Not Found At This Venue' },
      });
    }

    if (dealer.is_active === false) {
      return res.status(400).json({
        success: false,
        error: { code: 'DEALER_INACTIVE', message: 'Cannot Assign An Archived Or Inactive Dealer' },
      });
    }

    const { data: table, error: tableError } = await getSupabase()
      .from('commander_tables')
      .select('id, table_number')
      .eq('id', table_id)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (tableError || !table) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found At This Venue' },
      });
    }

    const nowIso = new Date().toISOString();

    // Find displaced dealer(s) currently dealing at this table (by table_id or table_number)
    const displacedIds = new Set();
    const { data: openById, error: openIdErr } = await getSupabase()
      .from('commander_dealer_rotations')
      .select('dealer_id')
      .eq('venue_id', venue_id)
      .eq('table_id', table_id)
      .is('ended_at', null);
    if (openIdErr) console.warn('[schedule] open rotation lookup warning:', openIdErr?.message || openIdErr);
    (openById || []).forEach(r => { if (r?.dealer_id) displacedIds.add(r.dealer_id); });

    if (table.table_number != null) {
      const { data: openByNum, error: openNumErr } = await getSupabase()
        .from('commander_dealer_rotations')
        .select('dealer_id')
        .eq('venue_id', venue_id)
        .eq('table_number', table.table_number)
        .is('ended_at', null);
      if (openNumErr) console.warn('[schedule] open rotation lookup by number warning:', openNumErr?.message || openNumErr);
      (openByNum || []).forEach(r => { if (r?.dealer_id) displacedIds.add(r.dealer_id); });
    }

    const { error: endSelfErr } = await getSupabase()
      .from('commander_dealer_rotations')
      .update({ ended_at: nowIso })
      .eq('dealer_id', dealer_id)
      .eq('venue_id', venue_id)
      .is('ended_at', null);
    if (endSelfErr) throw endSelfErr;

    const { error: endTblIdErr } = await getSupabase()
      .from('commander_dealer_rotations')
      .update({ ended_at: nowIso })
      .eq('table_id', table_id)
      .eq('venue_id', venue_id)
      .is('ended_at', null);
    if (endTblIdErr) throw endTblIdErr;

    if (table.table_number != null) {
      const { error: endTblNumErr } = await getSupabase()
        .from('commander_dealer_rotations')
        .update({ ended_at: nowIso })
        .eq('table_number', table.table_number)
        .eq('venue_id', venue_id)
        .is('ended_at', null);
      if (endTblNumErr) throw endTblNumErr;
    }

    // Reset displaced dealer(s) back to 'available'
    const toReset = Array.from(displacedIds).filter(id => String(id) !== String(dealer_id));
    if (toReset.length > 0) {
      const { error: resetErr } = await getSupabase()
        .from('commander_dealers')
        .update({ current_status: 'available', break_started_at: null })
        .eq('venue_id', venue_id)
        .in('id', toReset);
      if (resetErr) console.warn('[schedule] reset displaced dealer status warning:', resetErr?.message || resetErr);
    }

    const { data: rotation, error: insertError } = await getSupabase()
      .from('commander_dealer_rotations')
      .insert({
        venue_id,
        dealer_id,
        table_id,
        dealer_name: dealer.name,
        table_number: table.table_number,
        started_at: nowIso,
      })
      .select(`
        *,
        commander_tables (id, table_number)
      `)
      .maybeSingle();

    if (insertError) throw insertError;

    // Mark incoming dealer as dealing
    const { error: statusErr } = await getSupabase()
      .from('commander_dealers')
      .update({ current_status: 'dealing', break_started_at: null })
      .eq('id', dealer_id)
      .eq('venue_id', venue_id);
    if (statusErr) console.warn('[schedule] dealer status update warning:', statusErr?.message || statusErr);

    await broadcastDealerRotationSync({ venueId: venue_id, reason: 'dealer_schedule_assign' });
    return res.status(201).json({
      success: true,
      data: { rotation },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create dealer rotation error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Create Dealer Rotation' },
    });
  }
}
