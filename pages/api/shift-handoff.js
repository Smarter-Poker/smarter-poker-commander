/**
 * Shift Handoff API
 * POST  /api/commander/shift-handoff - Create new handoff (outgoing floor) with live floor, cage, promos & incidents snapshot
 * GET   /api/commander/shift-handoff - List handoffs for venue (+ optional live_preview & staff_roster)
 * PATCH /api/commander/shift-handoff - Acknowledge handoff (with optional 4-digit PIN counter-signature; 409 on duplicate)
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, verifyPin } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { openPinGate, sendPinRefusal } from '../../src/lib/commander/pinGuessBudget';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../src/lib/commander/staffAudit';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange } from '../../src/lib/commander/businessDate';
import { fetchVenueTimeZone } from '../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('shift-handoff');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function buildCageSnapshot(rows) {
  const active = (rows || []).filter((t) => !t.voided_at && t.type !== 'void');
  const buyIns = active.filter((t) => ['buy_in', 'add_on', 'time_purchase', 'membership'].includes(t.type));
  const cashOuts = active.filter((t) => t.type === 'cash_out');
  const sum = (list) => roundMoney(list.reduce((s, t) => s + (parseFloat(t.amount) || 0), 0));
  const totalBuyIns = sum(buyIns);
  const totalCashOuts = sum(cashOuts);

  let cashIn = 0;
  for (const t of buyIns) {
    if (String(t.payment_method || 'cash').toLowerCase() === 'cash') cashIn += parseFloat(t.amount) || 0;
  }
  let cashOutCash = 0;
  for (const t of cashOuts) {
    if (String(t.payment_method || 'cash').toLowerCase() === 'cash') cashOutCash += parseFloat(t.amount) || 0;
  }

  return {
    total_buy_ins: totalBuyIns,
    total_cash_outs: totalCashOuts,
    net_drop: roundMoney(totalBuyIns - totalCashOuts),
    expected_cash_drawer: roundMoney(cashIn - cashOutCash),
    buy_in_count: buyIns.length,
    cash_out_count: cashOuts.length,
  };
}

export function normalizeHandoff(row) {
  if (!row) return null;
  const raw = row.table_snapshot;
  if (Array.isArray(raw)) {
    return {
      ...row,
      table_snapshot: raw,
      cage_snapshot: null,
      active_promotions: [],
      open_incidents_snapshot: [],
      pending_floor_calls_snapshot: [],
    };
  }
  if (raw && typeof raw === 'object') {
    return {
      ...row,
      table_snapshot: Array.isArray(raw.tables) ? raw.tables : [],
      cage_snapshot: raw.cage_snapshot || null,
      active_promotions: Array.isArray(raw.active_promotions) ? raw.active_promotions : [],
      open_incidents_snapshot: Array.isArray(raw.open_incidents) ? raw.open_incidents : [],
      pending_floor_calls_snapshot: Array.isArray(raw.pending_floor_calls) ? raw.pending_floor_calls : [],
    };
  }
  return {
    ...row,
    table_snapshot: [],
    cage_snapshot: null,
    active_promotions: [],
    open_incidents_snapshot: [],
    pending_floor_calls_snapshot: [],
  };
}

async function fetchLiveFloorSnapshot(supabase, venueId, timeZone) {
  const todayKey = businessDateKey(new Date(), timeZone);
  const range = businessDayRange(todayKey, timeZone);

  const [tablesRes, waitlistRes, incidentsRes, gamesRes, promosRes, floorCallsRes, cashRes] = await Promise.all([
    supabase.from('commander_tables').select('id, table_number, table_name, status, game_type, stakes, max_seats').eq('venue_id', venueId).eq('status', 'in_use').limit(100),
    supabase.from('commander_waitlist').select('id, status').eq('venue_id', venueId).in('status', ['waiting', 'called']).limit(300),
    supabase.from('commander_incidents').select('id, incident_type, severity, description, created_at').eq('venue_id', venueId).eq('incident_status', 'open').order('created_at', { ascending: false }).limit(25),
    supabase.from('commander_games').select('id, table_id, game_type, stakes, current_players, max_players, status').eq('venue_id', venueId).in('status', ['waiting', 'running']).limit(100),
    supabase.from('commander_promotions').select('id, name, promotion_type, prize_value').eq('venue_id', venueId).eq('is_active', true).limit(30),
    supabase.from('commander_floor_calls').select('id, table_number, reason, priority, status, created_at').eq('venue_id', venueId).in('status', ['pending', 'acknowledged', 'en_route']).order('created_at', { ascending: false }).limit(25),
    supabase.from('commander_cash_transactions').select('type, amount, payment_method, voided_at').eq('venue_id', venueId).gte('created_at', range.start).lt('created_at', range.end).limit(2000),
  ]);

  const tables = tablesRes.data || [];
  const waitlist = waitlistRes.data || [];
  const incidents = incidentsRes.data || [];
  const games = gamesRes.data || [];
  const activePromos = promosRes.data || [];
  const floorCalls = floorCallsRes.data || [];
  const cageSummary = buildCageSnapshot(cashRes.data || []);

  const totalPlayers = games.reduce((sum, g) => sum + (g.current_players || 0), 0);
  const tableSnapshot = tables.map((t) => {
    const game = games.find((g) => String(g.table_id) === String(t.id));
    return {
      table_number: t.table_number,
      table_name: t.table_name,
      game: game ? `${String(game.game_type || '').toUpperCase()} ${game.stakes || ''}`.trim() : (t.game_type ? `${String(t.game_type).toUpperCase()} ${t.stakes || ''}`.trim() : 'No Game'),
      players: game ? (game.current_players || 0) : 0,
      max_seats: game ? (game.max_players || t.max_seats || 9) : (t.max_seats || 9),
    };
  });

  return {
    tables_count: tables.length,
    total_players: totalPlayers,
    waitlist_count: waitlist.length,
    incidents_count: incidents.length,
    table_snapshot: tableSnapshot,
    cage_summary: cageSummary,
    active_promotions: activePromos.map((p) => ({
      id: p.id,
      name: p.name,
      promotion_type: p.promotion_type || null,
      prize_amount: p.prize_value ?? null,
    })),
    open_incidents: incidents.map((i) => ({
      id: i.id,
      incident_type: i.incident_type,
      severity: i.severity,
      description: i.description,
    })),
    pending_floor_calls: floorCalls.map((fc) => ({
      id: fc.id,
      table_number: fc.table_number,
      reason: fc.reason,
      priority: fc.priority,
      status: fc.status,
    })),
  };
}

/**
 * The incoming staff member a caller names (2026-12-09). The id was stored as
 * given, so a handoff could name a staff member of another room, a removed
 * one, or anyone at all. It must be an active staff row of this room; the
 * name is taken from that row. Returns { staff }, { refused } or { error }.
 */
async function resolveIncomingStaff(supabase, venueId, incomingStaffId) {
  const id = String(incomingStaffId || '').trim();
  if (!id || id.length > 64) return { refused: true };
  const { data, error } = await supabase
    .from('commander_staff')
    .select('id, venue_id, is_active, display_name, role')
    .eq('id', id)
    .maybeSingle();
  if (error) return { error };
  if (!data || data.is_active === false || data.venue_id === null || data.venue_id === undefined
    || String(data.venue_id) !== String(venueId)) {
    return { refused: true };
  }
  return { staff: data };
}

const MAX_HANDOFF_NAME = 120;
const MAX_HANDOFF_TEXT = 4000;

const INCOMING_REFUSED = { code: 'INVALID_INCOMING_STAFF', message: 'Incoming Staff Must Be Active Staff Of This Room' };
const INCOMING_UNAVAILABLE = { code: 'STAFF_CHECK_UNAVAILABLE', message: 'Could Not Verify The Incoming Staff Member, Try Again' };

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _g = await guardStaff(req, res);
    if (!_g) return;
    // Shift Handoff is a floor/manager screen and carries the cage snapshot:
    // cashier and dealer sessions are refused (wave-2 QA D-4).
    if (denyUnlessRole(res, _g, SUPERVISOR_ROLES, 'Shift Handoff')) return;

    if (req.method === 'POST') return createHandoff(req, res, _g);
    if (req.method === 'GET') return listHandoffs(req, res, _g);
    if (req.method === 'PATCH') return acknowledgeHandoff(req, res, _g);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function createHandoff(req, res, staff) {
  const {
    venue_id,
    notes,
    issues,
    vip_alerts,
    pending_actions,
    incoming_staff_name,
    incoming_staff_id,
    cash_drawer_count,
    chip_rack_count,
  } = req.body || {};

  const effectiveVenueId = venue_id ?? staff.venue_id;
  if (!effectiveVenueId) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }
  // 2026-12-10 route audit (CMD-J): the outgoing name came from the body, so
  // a handoff could be filed under another person's name (the id beside it
  // was already the session's). The name is the signed session's staff row
  // (guardStaff re-reads it); the body's staff_name is no longer read.
  const outgoingName = String(
    staff.display_name || staff.name || 'Floor Staff'
  ).trim().slice(0, MAX_HANDOFF_NAME) || 'Floor Staff';
  for (const [label, value] of [['Notes', notes], ['Issues', issues], ['VIP Alerts', vip_alerts], ['Pending Actions', pending_actions]]) {
    if (value !== undefined && value !== null && String(value).length > MAX_HANDOFF_TEXT) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: `${label} Must Be At Most ${MAX_HANDOFF_TEXT} Characters` } });
    }
  }

  if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();

    // SH-P0-5: Always use verified staff session UUID (works for PIN terminals AND owner logins) — NEVER zero-UUID!
    const outgoingStaffId = staff.id || staff.user_id || staff.linked_user_id || null;

    // shift_date is the venue's business date (preserves businessDate.law.test.js regex!)
    const handoffTimeZone = await fetchVenueTimeZone(getSupabase(), effectiveVenueId);
    const live = await fetchLiveFloorSnapshot(supabase, effectiveVenueId, handoffTimeZone);

    const parsedDrawer = (cash_drawer_count !== undefined && cash_drawer_count !== null && cash_drawer_count !== '')
      ? roundMoney(cash_drawer_count)
      : null;
    const parsedChipRack = (chip_rack_count !== undefined && chip_rack_count !== null && chip_rack_count !== '')
      ? roundMoney(chip_rack_count)
      : null;
    const cashVariance = parsedDrawer !== null
      ? roundMoney(parsedDrawer - (live.cage_summary.expected_cash_drawer || 0))
      : null;

    const packedSnapshot = {
      tables: live.table_snapshot,
      cage_snapshot: {
        ...live.cage_summary,
        cash_drawer_count: parsedDrawer,
        chip_rack_count: parsedChipRack,
        cash_variance: cashVariance,
      },
      active_promotions: live.active_promotions,
      open_incidents: live.open_incidents,
      pending_floor_calls: live.pending_floor_calls,
    };

    let incomingStaffRow = null;
    if (incoming_staff_id !== undefined && incoming_staff_id !== null && incoming_staff_id !== '') {
      const incoming = await resolveIncomingStaff(supabase, effectiveVenueId, incoming_staff_id);
      if (incoming.error) {
        console.error('[shift-handoff] incoming staff lookup error:', incoming.error.message || incoming.error);
        return res.status(503).json({ success: false, error: INCOMING_UNAVAILABLE });
      }
      if (incoming.refused) return res.status(400).json({ success: false, error: INCOMING_REFUSED });
      incomingStaffRow = incoming.staff;
    }

    const insertRow = {
      venue_id: effectiveVenueId,
      outgoing_staff_id: outgoingStaffId,
      outgoing_staff_name: outgoingName,
      incoming_staff_name: incomingStaffRow
        ? (incomingStaffRow.display_name || 'Floor Staff')
        : (incoming_staff_name ? String(incoming_staff_name).trim().slice(0, MAX_HANDOFF_NAME) : null),
      shift_date: businessDateKey(new Date(), handoffTimeZone),
      open_tables_count: live.tables_count,
      active_players_count: live.total_players,
      waitlist_count: live.waitlist_count,
      open_incidents_count: live.incidents_count,
      notes: notes ? String(notes).trim() : null,
      issues: issues ? String(issues).trim() : null,
      vip_alerts: vip_alerts ? String(vip_alerts).trim() : null,
      pending_actions: pending_actions ? String(pending_actions).trim() : null,
      table_snapshot: packedSnapshot,
    };
    if (incomingStaffRow) insertRow.incoming_staff_id = incomingStaffRow.id;

    const { data: handoff, error } = await supabase
      .from('commander_shift_handoffs')
      .insert(insertRow)
      .select()
      .maybeSingle();

    if (error) throw error;

    await recordStaffAction({
      staff,
      req,
      category: 'shift_handoff',
      action: 'create',
      targetType: 'commander_shift_handoffs',
      targetId: handoff?.id,
      targetName: 'Shift Handoff',
      changes: { outgoing: insertRow.outgoing_staff_name, incoming: insertRow.incoming_staff_name, cash_drawer_count: parsedDrawer },
      message: `Shift Handoff Filed By ${insertRow.outgoing_staff_name}`,
      detail: insertRow.incoming_staff_name ? `To ${insertRow.incoming_staff_name}` : '',
    });

    return res.status(201).json({ success: true, data: { handoff: normalizeHandoff(handoff) } });
  } catch (error) {
    console.warn('Create handoff error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function listHandoffs(req, res, staff) {
  const { venue_id, limit = 30, status: filterStatus, include_live } = req.query;

  const effectiveVenueId = venue_id ?? staff.venue_id;
  if (!effectiveVenueId) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
  }

  if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Venue')) return;

  try {
    const supabase = getSupabase();
    let query = supabase
      .from('commander_shift_handoffs')
      .select('*')
      .eq('venue_id', effectiveVenueId)
      .order('created_at', { ascending: false })
      .limit(Math.min(parseInt(limit, 10) || 30, 500));

    if (filterStatus && filterStatus !== 'all') query = query.eq('status', filterStatus);

    const { data: handoffs, error } = await query;
    if (error) throw error;

    const payload = {
      handoffs: (handoffs || []).map(normalizeHandoff),
    };

    if (include_live === '1' || include_live === 'true') {
      const tz = await fetchVenueTimeZone(supabase, effectiveVenueId);
      const [livePreview, rosterRes] = await Promise.all([
        fetchLiveFloorSnapshot(supabase, effectiveVenueId, tz),
        supabase
          .from('commander_staff')
          .select('id, display_name, role')
          .eq('venue_id', effectiveVenueId)
          .eq('is_active', true)
          .in('role', ['owner', 'manager', 'dualrate', 'floor'])
          .order('display_name', { ascending: true })
          .limit(100),
      ]);

      if (rosterRes.error) throw rosterRes.error;

      payload.live_preview = livePreview;
      payload.staff_roster = (rosterRes.data || []).map((s) => ({
        id: s.id,
        display_name: s.display_name || 'Floor Staff',
        role: s.role || 'floor',
      }));
    }

    const responseBody = { success: true, data: payload };
    return res.status(200).json(responseBody);
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('List handoffs error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function acknowledgeHandoff(req, res, staff) {
  const { handoff_id, staff_name, pin_code, incoming_staff_id } = req.body || {};

  if (!handoff_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Handoff ID Required' } });
  }

  const supabase = getSupabase();
  const { data: target, error: targetErr } = await supabase
    .from('commander_shift_handoffs')
    .select('id, venue_id, status')
    .eq('id', handoff_id)
    .maybeSingle();

  if (targetErr) {
    console.error('[shift-handoff] Handoff lookup error:', targetErr.message || targetErr);
    return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
  }

  if (!target) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Handoff Not Found' } });
  }

  if (denyCrossVenue(res, staff, target, 'Shift Handoff')) return;

  // SH-P0-4: Explicitly reject duplicate Acknowledge with 409 Conflict
  if (target.status !== 'pending') {
    return res.status(409).json({
      success: false,
      error: { code: 'ALREADY_ACKNOWLEDGED', message: 'Handoff Already Acknowledged' },
    });
  }

  try {
    // SH-P0-5 + SH-P1-2: the acknowledger is the PIN counter-signer when a PIN
    // is given, else the verified session itself. 2026-12-09: the request may
    // no longer name who acknowledged: without a PIN the id and the name come
    // from the session, and naming a different staff member needs that
    // member's PIN.
    const sessionStaffId = staff.id || staff.user_id || staff.linked_user_id || null;
    let verifiedIncomingId = sessionStaffId;
    let verifiedIncomingName = String(staff.display_name || staff.name || staff_name || '').trim();
    const hasPin = pin_code !== undefined && pin_code !== null && String(pin_code).trim() !== '';

    if (!hasPin && incoming_staff_id !== undefined && incoming_staff_id !== null && incoming_staff_id !== ''
      && String(incoming_staff_id) !== String(sessionStaffId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'PIN_REQUIRED', message: 'Their PIN Is Required To Acknowledge For Another Staff Member' },
      });
    }

    if (hasPin) {
      // 2026-12-08 (wave 2): wrong counter-sign PINs draw on the session's guess budget.
      const pinGate = await openPinGate(supabase, { staff, venueId: target.venue_id, tag: 'shift-handoff' });
      if (pinGate.refusal) return sendPinRefusal(res, pinGate.refusal);
      const pinStaff = await verifyPin(target.venue_id, String(pin_code).trim());
      if (!pinStaff) {
        const down = await pinGate.fail();
        if (down) return sendPinRefusal(res, down);
        return res.status(401).json({
          success: false,
          error: { code: 'INVALID_PIN', message: 'Invalid Staff PIN. Please Try Again.' },
        });
      }
      verifiedIncomingId = pinStaff.id;
      verifiedIncomingName = pinStaff.display_name || pinStaff.name || verifiedIncomingName || 'Floor Staff';
    }

    if (!verifiedIncomingName) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Incoming Staff Name Or PIN Required' },
      });
    }

    const { data: handoff, error } = await supabase
      .from('commander_shift_handoffs')
      .update({
        incoming_staff_id: verifiedIncomingId,
        incoming_staff_name: verifiedIncomingName,
        acknowledged_at: new Date().toISOString(),
        status: 'acknowledged',
      })
      .eq('id', handoff_id)
      .eq('venue_id', target.venue_id)
      .eq('status', 'pending')
      .select()
      .maybeSingle();

    if (error) throw error;

    // Atomic race protection: if another terminal acknowledged simultaneously, return 409 (never fake 200!)
    if (!handoff) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_ACKNOWLEDGED', message: 'Handoff Already Acknowledged' },
      });
    }

    await recordStaffAction({
      staff,
      req,
      category: 'shift_handoff',
      action: 'acknowledge',
      targetType: 'commander_shift_handoffs',
      targetId: handoff_id,
      targetName: 'Shift Handoff',
      changes: { incoming: verifiedIncomingName },
      message: `Shift Handoff Acknowledged By ${verifiedIncomingName}`,
    });

    return res.status(200).json({ success: true, data: { handoff: normalizeHandoff(handoff) } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Acknowledge handoff error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
