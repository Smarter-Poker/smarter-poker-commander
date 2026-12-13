/**
 * Needs Attention API (2026-12-11)
 * GET /api/commander/floor/attention[?handoff=1]
 *
 * Every Needs Attention feed for the caller's room in one answer:
 *   { success: true, feeds: { calls, dealers, moves, tablets, clocks }, maintenance_alerts?, overdue_hold_alerts?, overdue_fill_alerts?, unverified_tournament_alerts?, alert_thresholds?, unverified_alert_minutes?, anomaly_alerts?, system_alerts?, generated_at }
 * where each feed present is { rows } or { unavailable: true }. The `tablets` feed
 * includes stale heartbeat, low-battery (`tablet_low_battery`), and offline sync
 * (`tablet_sync_degraded`) alerts on open tables. A feed is present only when the
 * caller's role and the room's plan may open its pages (the filter the launcher
 * applied client-side) and the room has not switched it off in Settings. Manager /
 * GM / owner / admin sessions also receive real-time high-severity anomaly alerts
 * and missed-heartbeat critical alerts. handoff=1 is the Shift Handoff view
 * (every open call, not only unclaimed urgent ones).
 *
 * Auth: STAFF or paired TV display (`guardStaffOrTvRead` + venue scoping). Read-only.
 * When called by a paired TV display (`isTvDevice === true`), returns a strictly
 * TV-safe redacted wallboard payload (no anomaly/system alerts, no member/staff PII).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { guardStaffOrTvRead, shortDisplayName } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { buildFloorAttention, dismissFloorAttentionAlerts } from '../../../src/lib/commander/floorAttentionServer';
import { readPushStringForStaff } from '../dealers/push-string';
import { readMustMoveStatusForStaff } from '../games/must-move-status';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/attention');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function redactAttentionForTv(result, now) {
  const rawCalls = Array.isArray(result?.feeds?.calls?.rows) ? result.feeds.calls.rows : [];
  const safeCalls = rawCalls.map((row) => {
    const safeResponder = row.responded_by_name
      ? shortDisplayName(row.responded_by_name, 'Floor Staff')
      : null;
    const sinceMs = Number.isFinite(row.since) ? row.since : (row.created_at ? Date.parse(row.created_at) : NaN);
    const minutes = Number.isFinite(sinceMs) ? Math.max(0, Math.floor((now - sinceMs) / 60000)) : null;
    const ageSuffix = minutes !== null ? ` · ${minutes} Min` : '';
    return {
      id: row.id ?? null,
      table_number: row.table_number ?? null,
      priority: row.priority || 'normal',
      reason: row.reason || null,
      status: row.status || 'pending',
      created_at: row.created_at || null,
      responded_by_name: safeResponder,
      label: row.label || null,
      detail: `${safeResponder || 'Unclaimed'}${ageSuffix}`,
      rank: row.rank ?? 2,
      since: Number.isFinite(sinceMs) ? sinceMs : 0,
    };
  });

  const rawHolds = Array.isArray(result?.overdue_hold_alerts?.rows) ? result.overdue_hold_alerts.rows : [];
  const safeHolds = rawHolds.map((row) => {
    const safePlayer = shortDisplayName(row.playerName || row.player_name, 'Player');
    const tNum = row.tableNumber ?? row.table_number ?? null;
    const sNum = row.seatNumber ?? row.seat_number ?? null;
    const holdType = row.holdType || row.hold_type || 'seat_hold';
    const elapsedMinutes = Number(row.elapsedMinutes ?? row.elapsed_minutes) || 0;
    return {
      id: row.id ?? null,
      tableNumber: tNum,
      table_number: tNum,
      seatNumber: sNum,
      seat_number: sNum,
      playerName: safePlayer,
      holdType,
      elapsedMinutes,
      label: row.label || 'Overdue Seat Hold',
      detail: `${safePlayer} · ${elapsedMinutes} Min`,
      severity: row.severity || 'high',
    };
  });

  const rawFills = Array.isArray(result?.overdue_fill_alerts?.rows) ? result.overdue_fill_alerts.rows : [];
  const safeFills = rawFills.map((row) => {
    const safeRunner = row.runnerName || row.runner_name
      ? shortDisplayName(row.runnerName || row.runner_name, 'Runner')
      : null;
    const tNum = row.tableNumber ?? row.table_number ?? null;
    const elapsedMinutes = Number(row.elapsedMinutes ?? row.elapsed_minutes) || 0;
    return {
      id: row.id ?? null,
      callId: row.callId ?? row.call_id ?? null,
      tableNumber: tNum,
      table_number: tNum,
      stage: row.stage || 'requested',
      runnerName: safeRunner,
      elapsedMinutes,
      label: row.label || 'Overdue Chip Fill',
      detail: `${safeRunner || 'Unclaimed'} · ${elapsedMinutes} Min`,
      severity: row.severity || 'high',
    };
  });

  const rawMaint = Array.isArray(result?.maintenance_alerts?.rows) ? result.maintenance_alerts.rows : [];
  const safeMaint = rawMaint.map((row) => {
    const tNum = row.tableNumber ?? row.table_number ?? null;
    return {
      id: row.id ?? null,
      tableNumber: tNum,
      table_number: tNum,
      category: row.category || null,
      label: row.label || (tNum != null ? `Table ${tNum} Maintenance` : 'Table Maintenance'),
      severity: row.severity || 'medium',
    };
  });

  const callsFeed = result?.feeds?.calls?.unavailable
    ? { unavailable: true }
    : { rows: safeCalls };
  const holdsFeed = result?.overdue_hold_alerts?.unavailable
    ? { unavailable: true }
    : { rows: safeHolds };
  const fillsFeed = result?.overdue_fill_alerts?.unavailable
    ? { unavailable: true }
    : { rows: safeFills };
  const maintFeed = result?.maintenance_alerts?.unavailable
    ? { unavailable: true }
    : { rows: safeMaint };

  return {
    feeds: { calls: callsFeed },
    overdue_hold_alerts: holdsFeed,
    overdue_fill_alerts: fillsFeed,
    maintenance_alerts: maintFeed,
    counts: {
      calls: safeCalls.length,
      overdue_holds: safeHolds.length,
      overdue_fills: safeFills.length,
      maintenance: safeMaint.length,
    },
    generated_at: result?.generated_at || new Date(now).toISOString(),
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const venueId = body.venue_id || req.query?.venue_id || staff.venue_id;
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Attention')) return;
      const action = String(body.action || 'dismiss').trim().toLowerCase();
      if (!['dismiss', 'clear_all'].includes(action)) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid Alert Action' } });
      }
      const alertIds = Array.isArray(body.alert_ids) ? body.alert_ids : (body.alert_id ? [body.alert_id] : []);
      if (alertIds.length === 0) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'At Least One Alert ID Is Required' } });
      }
      const dismissed = await dismissFloorAttentionAlerts(getSupabase(), venueId, alertIds, staff, Date.now());
      return res.status(200).json({ success: true, ...dismissed });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaffOrTvRead(req, res, getSupabase);
    if (!staff) return;

    const venueId = req.query?.venue_id || staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Attention')) return;

    const handoff = req.query?.handoff === '1' || req.query?.handoff === 'true';
    const now = Date.now();
    const effectiveStaff = staff.isTvDevice === true
      ? { ...staff, role: 'floor' }
      : staff;
    const result = await buildFloorAttention({
      sb: getSupabase(),
      staff: effectiveStaff,
      handoff,
      now,
      reads: { pushString: readPushStringForStaff, mustMove: readMustMoveStatusForStaff },
    });

    if (staff.isTvDevice === true) {
      return res.status(200).json({ success: true, ...redactAttentionForTv(result, now) });
    }
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[Floor Attention API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Load Floor Attention' } });
    }
  }
}
