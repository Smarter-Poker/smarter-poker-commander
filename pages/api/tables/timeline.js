/**
 * One timeline per table (2026-12-11).
 * GET /api/commander/tables/timeline?table_id=...&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Every recorded event of one table in time order: games opened and closed,
 * dealer rotations, floor calls with who claimed and resolved them, seat holds
 * (from the table audit trail), must-move transfers in and out, and time
 * sessions started and ended. Read-only, from existing records only. The range
 * is venue business days (default: the current business day), at most 7.
 *
 * Auth: staff whose role opens Tables; the table must belong to their venue.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { canRoleAccessRoute } from '../../../src/lib/commander/roleAccess';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { buildTableTimeline, resolveDayRange } from '../../../src/lib/commander/floorRecords';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/timeline');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READ_LIMIT = 1000;
// A rotation, game or session that began before the range and was still
// running inside it is part of the table's story: read this far back.
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

async function read(label, unavailable, factory) {
  try {
    const { data, error } = await factory();
    if (error) {
      console.error('[tables/timeline] read failed', { source: label, message: error.message });
      unavailable.push(label);
      return [];
    }
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[tables/timeline] read threw', { source: label, message: err?.message });
    unavailable.push(label);
    return [];
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (!canRoleAccessRoute(staff.role, '/commander/tables')) {
      return res.status(403).json({ success: false, error: 'Tables Access Required' });
    }
    const tableId = String(req.query?.table_id || '');
    if (!UUID_RE.test(tableId)) return res.status(400).json({ success: false, error: 'A Valid Table ID Is Required' });

    const sb = getSupabase();
    const { data: table, error: tableErr } = await sb.from('commander_tables')
      .select('id, venue_id, table_number, table_name')
      .eq('id', tableId).maybeSingle();
    if (tableErr) throw tableErr;
    if (!table) return res.status(404).json({ success: false, error: 'Table Not Found' });
    if (denyCrossVenue(res, staff, table, 'Table')) return;

    const venueId = table.venue_id;
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const range = resolveDayRange({ from: req.query?.from, to: req.query?.to, timeZone, rolloverHour });
    if (range.error) return res.status(400).json({ success: false, error: range.error });
    const lookback = new Date(new Date(range.start).getTime() - LOOKBACK_MS).toISOString();
    const n = table.table_number;
    const unavailable = [];

    const [games, rotations, calls, sessions, transfers, audits] = await Promise.all([
      read('Games', unavailable, () => sb.from('commander_games')
        .select('id, game_type, stakes, status, is_must_move, created_at, started_at, closed_at')
        .eq('venue_id', venueId).eq('table_id', table.id)
        .gte('created_at', lookback).lt('created_at', range.end).limit(READ_LIMIT)),
      read('Dealer Rotations', unavailable, () => sb.from('commander_dealer_rotations')
        .select('id, dealer_name, table_id, table_number, started_at, ended_at')
        .eq('venue_id', venueId).or(`table_id.eq.${table.id},table_number.eq.${n}`)
        .gte('started_at', lookback).lt('started_at', range.end).limit(READ_LIMIT)),
      read('Floor Calls', unavailable, () => sb.from('commander_floor_calls')
        .select('id, reason, status, priority, called_by, responded_by, created_at, responded_at, resolved_at')
        .eq('venue_id', venueId).eq('table_number', n)
        .gte('created_at', lookback).lt('created_at', range.end).order('created_at', { ascending: true }).limit(READ_LIMIT)),
      read('Time Sessions', unavailable, () => sb.from('commander_table_sessions')
        .select('id, player_name, seat_number, status, started_at, ended_at')
        .eq('venue_id', venueId).eq('table_number', n)
        .gte('started_at', lookback).lt('started_at', range.end).order('started_at', { ascending: true }).limit(READ_LIMIT)),
      read('Must-Move Transfers', unavailable, () => sb.from('commander_activity_log')
        .select('id, metadata, actor_id, actor_name, created_at')
        .eq('venue_id', venueId).eq('event_type', 'must_move_transfer')
        .gte('created_at', range.start).lt('created_at', range.end).order('created_at', { ascending: true }).limit(READ_LIMIT)),
      read('Seat Holds', unavailable, () => sb.from('commander_audit_logs')
        .select('id, changes, actor_name, created_at')
        .eq('venue_id', venueId).eq('target_type', 'commander_tables').eq('target_id', table.id)
        .gte('created_at', range.start).lt('created_at', range.end).order('created_at', { ascending: true }).limit(READ_LIMIT)),
    ]);

    // Floor call responders and must-move actors are stored by staff id; show their names.
    const staffIds = [...new Set([
      ...calls.map((c) => c.responded_by),
      ...transfers.map((t) => (!t.actor_name ? t.actor_id : null)),
    ].filter((id) => id && UUID_RE.test(String(id))))];
    const staffNames = {};
    if (staffIds.length > 0) {
      const rows = await read('Staff Names', unavailable, () => sb.from('commander_staff')
        .select('id, display_name').eq('venue_id', venueId).in('id', staffIds).limit(200));
      for (const r of rows) staffNames[String(r.id)] = r.display_name || 'Floor Staff';
    }

    const events = buildTableTimeline({
      table, start: range.start, end: range.end, games, rotations, calls, sessions, transfers, audits, staffNames,
    });
    return res.status(200).json({
      success: true,
      data: {
        table: { id: table.id, table_number: n, table_name: table.table_name || null },
        from: range.from, to: range.to, start: range.start, end: range.end, time_zone: timeZone,
        events, unavailable,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[tables/timeline] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load The Table History' });
  }
}
