/**
 * Seated Players & Live Eligibility API for High Hand Recording (Phase 4 Item #21)
 * GET /api/commander/high-hands/seated-players?table_number=N(&venue_id=...)
 *
 * Returns currently seated players at the requested table from
 * commander_table_seats + commander_table_sessions joined with
 * commander_members, annotated with linked status (user_id present) and
 * fail-closed self-exclusion eligibility (evaluateMemberExclusionRecord +
 * commander_self_exclusions).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { rolesFor } from '../../../src/lib/commander/promotionRoles';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
} from '../../../src/lib/commander/selfExclusionGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('high-hands/seated-players');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function formatMemberName(member, fallbackName) {
  if (member && typeof member === 'object') {
    const full = `${member.first_name || ''} ${member.last_name || ''}`.trim();
    if (full) return full;
  }
  return String(fallbackName || '').trim() || 'Seated Player';
}

/**
 * Pure merger for occupied table seats, active table sessions, member rows,
 * and self-exclusion rows. Used by the handler and unit tests.
 */
export function buildSeatedPlayersList({
  seats = [],
  sessions = [],
  members = [],
  exclusionRows = [],
  venueId,
  nowMs = Date.now(),
} = {}) {
  const bySeat = new Map();

  for (const row of Array.isArray(seats) ? seats : []) {
    if (!row) continue;
    const seatNum = Number(row.seat_number);
    if (!Number.isInteger(seatNum) || seatNum < 1) continue;
    bySeat.set(seatNum, {
      seat_number: seatNum,
      member_id: row.member_id || null,
      player_name: row.player_name || '',
    });
  }

  for (const sess of Array.isArray(sessions) ? sessions : []) {
    if (!sess) continue;
    const seatNum = Number(sess.seat_number);
    if (!Number.isInteger(seatNum) || seatNum < 1) continue;
    const prev = bySeat.get(seatNum);
    if (!prev) {
      bySeat.set(seatNum, {
        seat_number: seatNum,
        member_id: sess.member_id || null,
        player_name: sess.player_name || '',
      });
    } else {
      bySeat.set(seatNum, {
        seat_number: seatNum,
        member_id: prev.member_id || sess.member_id || null,
        player_name: prev.player_name || sess.player_name || '',
      });
    }
  }

  const memberById = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    if (m && m.id) memberById.set(String(m.id), m);
  }

  const activeExclusionByMemberId = new Map();
  const activeExclusionByPlayerId = new Map();
  for (const ex of Array.isArray(exclusionRows) ? exclusionRows : []) {
    if (!ex) continue;
    if (!exclusionAppliesToVenue(ex, venueId)) continue;
    const verdict = evaluateMemberExclusionRecord({ exclusionRow: ex, nowMs });
    if (!verdict.excluded) continue;
    if (ex.member_id && !activeExclusionByMemberId.has(String(ex.member_id))) {
      activeExclusionByMemberId.set(String(ex.member_id), verdict);
    }
    if (ex.player_id && !activeExclusionByPlayerId.has(String(ex.player_id))) {
      activeExclusionByPlayerId.set(String(ex.player_id), verdict);
    }
  }

  const players = [];
  for (const seat of [...bySeat.values()].sort((a, b) => a.seat_number - b.seat_number)) {
    const member = seat.member_id ? memberById.get(String(seat.member_id)) || null : null;
    const userId = member?.user_id || null;
    const linked = Boolean(userId);
    const displayName = formatMemberName(member, seat.player_name);

    let exclusionVerdict = evaluateMemberExclusionRecord({ member, nowMs });
    if (!exclusionVerdict.excluded && seat.member_id) {
      const byMember =
        activeExclusionByMemberId.get(String(seat.member_id)) ||
        activeExclusionByPlayerId.get(String(seat.member_id));
      if (byMember) exclusionVerdict = byMember;
    }
    if (!exclusionVerdict.excluded && userId) {
      const byPlayer = activeExclusionByPlayerId.get(String(userId));
      if (byPlayer) exclusionVerdict = byPlayer;
    }

    players.push({
      id: member?.id || seat.member_id || null,
      member_id: member?.id || seat.member_id || null,
      user_id: userId,
      display_name: displayName,
      seat_number: seat.seat_number,
      linked,
      excluded: Boolean(exclusionVerdict.excluded),
      exclusion_reason: exclusionVerdict.excluded ? (exclusionVerdict.reason || 'Active Self-Exclusion On File') : null,
    });
  }

  return players;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (denyUnlessRole(res, staff, rolesFor('highhand.view'), 'Seated Players')) return;

    const resolvedVenueId = req.query.venue_id || (staff && staff !== true ? staff.venue_id : null);
    if (!resolvedVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Seated Players')) return;

    const rawTable = req.query.table_number ?? req.query.tableNumber;
    const tableNum = parseInt(String(rawTable ?? ''), 10);
    if (!Number.isInteger(tableNum) || tableNum < 1 || tableNum > 500) {
      return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
    }

    const sb = getSupabase();

    const [seatsRes, sessionsRes] = await Promise.all([
      sb
        .from('commander_table_seats')
        .select('seat_number, member_id, player_name, status, seated_at')
        .eq('venue_id', resolvedVenueId)
        .eq('table_number', tableNum)
        .eq('status', 'occupied')
        .limit(20),
      sb
        .from('commander_table_sessions')
        .select('id, seat_number, member_id, player_name, status, started_at')
        .eq('venue_id', resolvedVenueId)
        .eq('table_number', tableNum)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(20),
    ]);

    if (seatsRes.error) {
      console.warn('[high-hands/seated-players] table seats read failed:', seatsRes.error.message || seatsRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Load Seated Players' });
    }
    if (sessionsRes.error) {
      console.warn('[high-hands/seated-players] table sessions read failed:', sessionsRes.error.message || sessionsRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Load Seated Players' });
    }

    const seats = Array.isArray(seatsRes.data) ? seatsRes.data : [];
    const sessions = Array.isArray(sessionsRes.data) ? sessionsRes.data : [];
    const memberIds = [...new Set(
      [...seats, ...sessions]
        .map((r) => r?.member_id)
        .filter((id) => id !== null && id !== undefined && String(id).trim() !== '')
    )];

    let members = [];
    if (memberIds.length > 0) {
      const { data: memberRows, error: membersErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status, membership_active, notes')
        .eq('venue_id', resolvedVenueId)
        .in('id', memberIds)
        .limit(50);

      if (membersErr) {
        console.warn('[high-hands/seated-players] members read failed:', membersErr.message || membersErr);
        return res.status(500).json({ success: false, error: 'Failed To Verify Member Records' });
      }
      members = Array.isArray(memberRows) ? memberRows : [];
    }

    const playerIds = [...new Set(
      [
        ...members.map((m) => m?.user_id),
        ...memberIds,
      ].filter((id) => id !== null && id !== undefined && String(id).trim() !== '')
    )];

    // Fail-closed responsible gaming / self-exclusion lookup: if the exclusion
    // table cannot be queried, refuse with 503 rather than returning players
    // falsely marked eligible.
    const exclusionRows = [];
    if (memberIds.length > 0 || playerIds.length > 0) {
      const exQueries = [];
      if (playerIds.length > 0) {
        exQueries.push(
          sb
            .from('commander_self_exclusions')
            .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
            .in('player_id', playerIds)
            .is('lifted_at', null)
            .limit(100)
        );
      }
      if (memberIds.length > 0) {
        exQueries.push(
          sb
            .from('commander_self_exclusions')
            .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
            .in('member_id', memberIds)
            .is('lifted_at', null)
            .limit(100)
        );
      }
      const exResults = await Promise.all(exQueries);
      for (const r of exResults) {
        if (r.error) {
          console.warn('[high-hands/seated-players] self-exclusions lookup failed:', r.error.message || r.error);
          return res.status(503).json({
            success: false,
            code: 'EXCLUSION_CHECK_UNAVAILABLE',
            error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
          });
        }
        if (Array.isArray(r.data)) {
          exclusionRows.push(...r.data);
        }
      }
    }

    const players = buildSeatedPlayersList({
      seats,
      sessions,
      members,
      exclusionRows,
      venueId: resolvedVenueId,
    });

    return res.status(200).json({
      success: true,
      table_number: tableNum,
      players,
      data: {
        table_number: tableNum,
        players,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[high-hands/seated-players] Error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Failed To Load Seated Players' });
    }
  }
}
