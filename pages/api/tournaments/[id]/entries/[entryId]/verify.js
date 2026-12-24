/**
 * Tournament Dealer Entry Verification API
 * POST /api/commander/tournaments/[id]/entries/[entryId]/verify
 *
 * Allows a signed-in staff member OR a table-locked paired table tablet to
 * verify a seated tournament player in one tap:
 *   - Transitions 'registered' / 'seated' -> 'active'
 *   - Backfills current_chips from tournament.starting_chips if still 0
 *   - Stamps metadata.verified_at, verified_by, verified_by_staff_id, verified_method
 *   - Idempotent on repeated taps once already active & verified
 *   - Broadcasts zero-PII Realtime table_sync for instant tablet/TD refresh
 */
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { isTableSeatPaid, unpaidSeatError } from '../../../../../../src/lib/commander/tournamentEntryPaid';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { denyTableStaff } from '../../../../../../src/lib/commander/tournamentRoles';
import { LIVE_SEAT_STATUSES } from '../../../../../../src/lib/commander/tournamentSeating';
import { UUID_RE } from '../../../../../../src/lib/commander/memberQrLookup';
import { isUniqueViolation, seatConflictResponse } from '../../../../../../src/lib/commander/dbErrors';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  extractEntryVerificationFields,
  broadcastTableSync,
} from '../../../../../../src/lib/commander/tableTabletAuth';
import { resolveAuditActor } from '../../../../../../src/lib/commander/auditActor';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/verify');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VERIFIABLE_STATUSES = new Set(LIVE_SEAT_STATUSES);
const ENTRY_SELECT =
  'id, tournament_id, player_id, player_name, table_number, seat_number, current_chips, status, metadata, rebuy_count, addon_taken, payment_method, cashier_staff_id';

function readIdempotencyKey(req, body) {
  const fromBody =
    typeof body?.idempotency_key === 'string' ? body.idempotency_key.trim() : '';
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
  let rawHeader = headers['x-idempotency-key'];
  if (rawHeader === undefined) {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'x-idempotency-key') {
        rawHeader = v;
        break;
      }
    }
  }
  const fromHeader = Array.isArray(rawHeader)
    ? String(rawHeader[0] || '').trim()
    : typeof rawHeader === 'string'
      ? rawHeader.trim()
      : '';
  const key = fromBody || fromHeader;
  return key ? key.slice(0, 160) : null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const { id: tournamentId, entryId } = req.query || {};
    if (
      !tournamentId ||
      !entryId ||
      !UUID_RE.test(String(tournamentId)) ||
      !UUID_RE.test(String(entryId))
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid UUID Tournament ID And Entry ID Are Required',
        },
      });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase);
    if (!caller.ok) return;
    if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) return;

    const [{ data: tournament, error: tErr }, { data: entry, error: eErr }] = await Promise.all([
      supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, starting_chips, buyin_amount, buyin_fee, bounty_amount')
        .eq('id', tournamentId)
        .maybeSingle(),
      supabase
        .from('commander_tournament_entries')
        .select(ENTRY_SELECT)
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle(),
    ]);

    if (tErr || eErr) {
      const dbErr = tErr || eErr;
      console.error('[tournaments/entries/verify] lookup error:', dbErr.message || dbErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Tournament Entry' },
      });
    }

    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (String(tournament.venue_id) !== String(caller.venueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'VENUE_MISMATCH', message: 'Tournament Belongs To A Different Venue' },
      });
    }

    if (['completed', 'cancelled'].includes(tournament.status)) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_CLOSED', message: 'Cannot Verify Players In A Closed Tournament' },
      });
    }

    if (!entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Entry Not Found' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const bodyTable = body.table_number !== undefined && body.table_number !== null && body.table_number !== ''
      ? Number(body.table_number)
      : null;
    const bodySeat = body.seat_number !== undefined && body.seat_number !== null && body.seat_number !== ''
      ? Number(body.seat_number)
      : null;

    // Device credentials can ONLY verify entries already assigned to their own table.
    // Unseated entries cannot be claimed via verify by a paired table device.
    if (caller.access === 'device') {
      if (entry.table_number == null || entry.seat_number == null) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SEAT_NOT_ASSIGNED',
            message: 'Player Must Be Assigned A Table And Seat Before Tablet Verification',
          },
        });
      }
      if (denyWrongDeviceTable(res, caller, entry.table_number)) return;
      if (bodyTable != null && denyWrongDeviceTable(res, caller, bodyTable)) return;
    }

    if (!VERIFIABLE_STATUSES.has(entry.status)) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ENTRY_NOT_VERIFIABLE',
          message: `Cannot Verify An Entry With Status ${entry.status}`,
        },
      });
    }

    if (!isTableSeatPaid(entry, tournament)) {
      return res.status(409).json({ success: false, error: unpaidSeatError(entry.player_name) });
    }

    // The dealer verified the chair on their screen. If the player has been moved
    // since, that tap says nothing about the chair they hold now.
    const moved = entry.table_number != null && entry.seat_number != null
      && ((bodyTable != null && bodyTable !== Number(entry.table_number))
        || (bodySeat != null && bodySeat !== Number(entry.seat_number)));
    if (moved) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'SEAT_CHANGED',
          message: `${entry.player_name || 'This Player'} Was Moved To Table ${entry.table_number}, Seat ${entry.seat_number}. They Are Verified There.`,
        },
      });
    }

    const finalTable = entry.table_number != null ? Number(entry.table_number) : bodyTable;
    const finalSeat = entry.seat_number != null ? Number(entry.seat_number) : bodySeat;

    if (
      !Number.isInteger(finalTable) ||
      finalTable < 1 ||
      !Number.isInteger(finalSeat) ||
      finalSeat < 1 ||
      finalSeat > 12
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'SEAT_REQUIRED',
          message: 'A Valid Table Number And Seat Number (1 To 12) Are Required To Verify',
        },
      });
    }

    // Confirm finalTable is actually assigned to this tournament.
    const { data: assignedTable, error: assignedTableErr } = await supabase
      .from('commander_tables')
      .select('id')
      .eq('venue_id', tournament.venue_id)
      .eq('tournament_id', tournamentId)
      .eq('table_number', finalTable)
      .maybeSingle();
    if (assignedTableErr) {
      console.error('[tournaments/entries/verify] table assignment lookup failed:', assignedTableErr.message || assignedTableErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Tournament Table Assignment' },
      });
    }
    if (!assignedTable) {
      let mustReject = caller.access === 'device';
      if (!mustReject) {
        const { data: anyAssigned, error: anyAssignedErr } = await supabase
          .from('commander_tables')
          .select('id')
          .eq('venue_id', tournament.venue_id)
          .eq('tournament_id', tournamentId)
          .limit(1);
        if (anyAssignedErr) {
          console.error('[tournaments/entries/verify] tournament tables lookup failed:', anyAssignedErr.message || anyAssignedErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Tournament Table Assignment' },
          });
        }
        mustReject = Array.isArray(anyAssigned) && anyAssigned.length > 0;
      }
      if (mustReject) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'TABLE_NOT_IN_TOURNAMENT',
            message: 'Table Is Not Assigned To This Tournament',
          },
        });
      }
    }

    const prevMeta = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
    const hasUnverifiedIncomingMove = Boolean(
      prevMeta.incoming_move &&
        typeof prevMeta.incoming_move === 'object' &&
        !prevMeta.incoming_move.verified_at
    );
    const hasAbsentFlags = Boolean(
      prevMeta.absent_marked_at || prevMeta.absent_marked_by || prevMeta.blinded_off
    );
    const idempotencyKey = readIdempotencyKey(req, body);

    // Idempotent fast path: already active and stamped verified_at at this seat,
    // with no pending incoming move or absent/blinded-off flags to clear.
    if (
      entry.status === 'active' &&
      prevMeta.verified_at &&
      Number(entry.table_number) === finalTable &&
      Number(entry.seat_number) === finalSeat &&
      !hasUnverifiedIncomingMove &&
      !hasAbsentFlags
    ) {
      return res.status(200).json({
        success: true,
        already_verified: true,
        data: {
          entry,
          ...extractEntryVerificationFields(entry),
          player_name: entry.player_name,
          table_number: entry.table_number,
          seat_number: entry.seat_number,
          current_chips: entry.current_chips,
          message: `${entry.player_name || 'Player'} Already Verified`,
        },
      });
    }

    // If the entry was unseated and is being assigned a seat during verify, check LIVE_SEAT_STATUSES conflict first.
    if (entry.table_number == null || entry.seat_number == null) {
      const { data: occRows, error: occErr } = await supabase
        .from('commander_tournament_entries')
        .select('id, player_name')
        .eq('tournament_id', tournamentId)
        .eq('table_number', finalTable)
        .eq('seat_number', finalSeat)
        .in('status', LIVE_SEAT_STATUSES)
        .neq('id', entryId)
        .limit(1);

      if (occErr) {
        console.error('[tournaments/entries/verify] seat occupancy check failed:', occErr.message || occErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Check Seat Occupancy' },
        });
      }

      if (occRows?.[0]) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SEAT_OCCUPIED',
            message: `Seat ${finalSeat} At Table ${finalTable} Is Occupied By ${occRows[0].player_name || 'Another Player'}`,
          },
        });
      }
    }

    const nowIso = new Date().toISOString();
    const nextChips =
      Number(entry.current_chips) > 0
        ? Number(entry.current_chips)
        : Number(tournament.starting_chips || 0);
    const verifiedMethod =
      typeof body.method === 'string' && body.method.trim()
        ? body.method.trim().slice(0, 64)
        : 'dealer_tap';

    const nextMetadata = { ...prevMeta };
    delete nextMetadata.absent_marked_at;
    delete nextMetadata.absent_marked_by;
    delete nextMetadata.blinded_off;

    nextMetadata.verified_at =
      entry.status === 'active' && prevMeta.verified_at ? prevMeta.verified_at : nowIso;
    nextMetadata.verified_by = caller.label;
    nextMetadata.verified_by_staff_id = caller.staffId || null;
    nextMetadata.verified_method = verifiedMethod;

    if (hasUnverifiedIncomingMove) {
      nextMetadata.incoming_move = {
        ...prevMeta.incoming_move,
        verified_at: nowIso,
      };
    }

    let verifyUpdate = supabase
      .from('commander_tournament_entries')
      .update({
        status: 'active',
        table_number: finalTable,
        seat_number: finalSeat,
        current_chips: nextChips,
        metadata: nextMetadata,
      })
      .eq('id', entryId)
      .eq('tournament_id', tournamentId)
      .in('status', LIVE_SEAT_STATUSES);

    // Moved between the read and this write: the tap no longer applies.
    if (caller.access === 'device' || entry.table_number != null) {
      verifyUpdate = verifyUpdate.eq('table_number', finalTable);
    }
    if (entry.seat_number != null) verifyUpdate = verifyUpdate.eq('seat_number', finalSeat);

    const { data: updated, error: updateErr } = await verifyUpdate
      .select(ENTRY_SELECT)
      .maybeSingle();

    if (updateErr) {
      if (
        seatConflictResponse(res, updateErr, {
          tableNumber: finalTable,
          seatNumber: finalSeat,
          playerName: entry.player_name,
          action: 'Player Verification',
        })
      ) {
        return;
      }
      if (isUniqueViolation(updateErr)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SEAT_OCCUPIED',
            message: `Seat ${finalSeat} At Table ${finalTable} Is Already Occupied`,
          },
        });
      }
      console.error('[tournaments/entries/verify] update failed:', updateErr.message || updateErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Player' },
      });
    }

    if (!updated) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ENTRY_STATUS_CHANGED',
          message: 'Player Status Changed Before Verification Completed - Refresh And Try Again',
        },
      });
    }

    // Non-fatal immutable audit log
    try {
      const auditActor = await resolveAuditActor(
        supabase,
        caller.access === 'device' ? { isDevice: true } : caller.staff
      );
      const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
        venue_id: tournament.venue_id,
        staff_id: auditActor.staffId,
        user_id: auditActor.userId,
        actor_type: auditActor.actorType,
        actor_name: caller.label,
        action: 'tournament_player_verified',
        action_category: 'tournament',
        target_type: 'commander_tournament_entries',
        target_id: entryId,
        target_name: updated.player_name || null,
        metadata: {
          tournament_id: tournamentId,
          table_number: finalTable,
          seat_number: finalSeat,
          verified_method: verifiedMethod,
          actor_access: caller.access,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
          ...(hasAbsentFlags ? { cleared_absent: true } : {}),
          ...(hasUnverifiedIncomingMove ? { verified_incoming_move: true } : {}),
        },
      });
      if (auditErr) {
        console.warn('[tournaments/entries/verify] audit insert warning:', auditErr.message || auditErr);
      }
    } catch (auditErr) {
      console.warn('[tournaments/entries/verify] audit insert warning:', auditErr?.message || auditErr);
    }

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: finalTable,
      reason: 'player_verified',
    });

    return res.status(200).json({
      success: true,
      already_verified: false,
      data: {
        entry: updated,
        ...extractEntryVerificationFields(updated),
        player_name: updated.player_name,
        table_number: updated.table_number,
        seat_number: updated.seat_number,
        current_chips: updated.current_chips,
        message: `${updated.player_name || 'Player'} Verified And Active`,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /tournaments/entries/verify]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
