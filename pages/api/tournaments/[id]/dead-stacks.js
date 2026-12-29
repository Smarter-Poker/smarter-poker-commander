/**
 * Tournament Dead-Stack / Blind-Out Audited Chip Tracker API (P6-21)
 * GET  /api/commander/tournaments/[id]/dead-stacks
 * POST /api/commander/tournaments/[id]/dead-stacks
 *
 * Reads and records dead-stack / blind-out chip removals into
 * `commander_tournament_dead_stacks` and computes `total_dead_chips` plus
 * `adjusted_expected_chips_in_play` for ICM Chop reconciliation.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../../src/lib/commander/audit';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_REASONS = new Set([
  'absent_blind_out',
  'late_reg_no_show',
  'disqualified_removal',
  'color_up_rounding',
]);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/dead-stacks');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * @param {any} tournament
 * @param {any} entries
 */
function computeExpectedChipsInPlay(tournament, entries) {
  const start = Number(tournament?.starting_chips) || 0;
  const rebuyChips = Number(tournament?.rebuy_chips) || start;
  const addonChips = Number(tournament?.addon_chips) || 0;
  const computed = (Array.isArray(entries) ? entries : []).reduce((sum, e) => {
    if (String(e.status || '').toLowerCase() === 'cancelled') return sum;
    const rebuys = (Number(e.rebuy_count) || 0) * rebuyChips;
    const addon = e.addon_taken ? addonChips : 0;
    return sum + start + rebuys + addon;
  }, 0);
  return computed > 0 ? computed : (Number(tournament?.total_chips_in_play) || 0);
}

/**
 * @param {any} req
 * @param {any} res
 */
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

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const tournamentId = String(req.query?.id || '').trim();
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Is Required' },
      });
    }

    const supabase = getSupabase();
    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, starting_chips, rebuy_chips, addon_chips, total_chips_in_play')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Tournament' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, tournament, 'Tournament Dead-Stack Tracker')) return;

    const loadSummary = async () => {
      const [deadRes, entriesRes] = await Promise.all([
        supabase
          .from('commander_tournament_dead_stacks')
          .select('id, venue_id, tournament_id, entry_id, table_number, seat_number, player_name, blinded_off_chips, remaining_chips_after, reason, recorded_by, notes, created_at')
          .eq('tournament_id', tournamentId)
          .eq('venue_id', tournament.venue_id)
          .order('created_at', { ascending: false }),
        supabase
          .from('commander_tournament_entries')
          .select('id, status, rebuy_count, addon_taken')
          .eq('tournament_id', tournamentId),
      ]);
      if (deadRes.error) throw deadRes.error;
      if (entriesRes.error) throw entriesRes.error;

      const records = Array.isArray(deadRes.data) ? deadRes.data : [];
      const totalDeadChips = records.reduce((/** @type {number} */ sum, /** @type {any} */ r) => sum + (Number(r.blinded_off_chips) || 0), 0);
      const rawExpectedChips = computeExpectedChipsInPlay(tournament, entriesRes.data);
      const adjustedExpectedChips = Math.max(0, rawExpectedChips - totalDeadChips);

      return {
        records,
        total_dead_chips: totalDeadChips,
        raw_expected_chips_in_play: rawExpectedChips,
        adjusted_expected_chips_in_play: adjustedExpectedChips,
      };
    };

    if (req.method === 'GET') {
      const summary = await loadSummary();
      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournament.id,
          tournament_name: tournament.name,
          ...summary,
        },
      });
    }

    // POST: Record audited dead-stack blind-out / removal
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const playerName = String(body.player_name || '').trim().slice(0, 120);
    if (!playerName) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Player Name Is Required' },
      });
    }

    const blindedOffChips = Number(body.blinded_off_chips);
    if (!Number.isInteger(blindedOffChips) || blindedOffChips <= 0 || blindedOffChips > 1_000_000_000) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Blinded Off Chips Must Be A Positive Integer' },
      });
    }

    const remainingChipsAfter =
      body.remaining_chips_after !== undefined && body.remaining_chips_after !== null && body.remaining_chips_after !== ''
        ? Number(body.remaining_chips_after)
        : 0;
    if (!Number.isInteger(remainingChipsAfter) || remainingChipsAfter < 0 || remainingChipsAfter > 1_000_000_000) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Remaining Chips After Must Be A Non-Negative Integer' },
      });
    }

    const reason = String(body.reason || 'absent_blind_out').trim().toLowerCase();
    if (!VALID_REASONS.has(reason)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_REASON',
          message: 'Reason Must Be Absent Blind Out, Late Reg No Show, Disqualified Removal, Or Color Up Rounding',
        },
      });
    }

    const entryId = body.entry_id ? String(body.entry_id).trim() : null;
    if (entryId && !UUID_RE.test(entryId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Entry ID Must Be A Valid UUID' },
      });
    }

    let tableNumber = null;
    if (body.table_number !== undefined && body.table_number !== null && body.table_number !== '') {
      const parsed = Number(body.table_number);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 999) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Table Number Must Be A Positive Integer' },
        });
      }
      tableNumber = parsed;
    }

    let seatNumber = null;
    if (body.seat_number !== undefined && body.seat_number !== null && body.seat_number !== '') {
      const parsed = Number(body.seat_number);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 20) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Seat Number Must Be Between 1 And 20' },
        });
      }
      seatNumber = parsed;
    }

    const recordedBy = String(staff.id || '').trim();
    if (!UUID_RE.test(recordedBy)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STAFF_ID', message: 'Authenticated Staff ID Must Be A Valid UUID' },
      });
    }

    const notes = typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim().slice(0, 500)
      : null;

    const insertRow = {
      venue_id: tournament.venue_id,
      tournament_id: tournament.id,
      entry_id: entryId,
      table_number: tableNumber,
      seat_number: seatNumber,
      player_name: playerName,
      blinded_off_chips: blindedOffChips,
      remaining_chips_after: remainingChipsAfter,
      reason,
      recorded_by: recordedBy,
      notes,
    };

    const { data: created, error: insErr } = await supabase
      .from('commander_tournament_dead_stacks')
      .insert(insertRow)
      .select('id, venue_id, tournament_id, entry_id, table_number, seat_number, player_name, blinded_off_chips, remaining_chips_after, reason, recorded_by, notes, created_at')
      .maybeSingle();

    if (insErr) {
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Record Dead-Stack Chip Removal' },
      });
    }

    try {
      await logAction(
        { action: 'tournament_dead_stack_recorded', category: 'tournament' },
        {
          venueId: tournament.venue_id,
          staffId: staff.id || null,
          actorType: 'staff',
          targetType: 'commander_tournament_dead_stacks',
          targetId: created?.id || null,
          metadata: {
            tournament_id: tournament.id,
            entry_id: entryId,
            table_number: tableNumber,
            seat_number: seatNumber,
            player_name: playerName,
            blinded_off_chips: blindedOffChips,
            remaining_chips_after: remainingChipsAfter,
            reason,
          },
        },
      );
    } catch {
      // Non-fatal audit write failure
    }

    const summary = await loadSummary();

    return res.status(201).json({
      success: true,
      data: {
        record: created || insertRow,
        ...summary,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Dead-Stack Operation Failed' },
      });
    }
  }
}
