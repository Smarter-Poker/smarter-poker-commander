/**
 * Tournament Table Batch Verification API
 * POST /api/commander/tournaments/[id]/tables/[tableNumber]/verify-batch
 *
 * Allows a signed-in staff member OR a table-locked paired table tablet to
 * batch-verify seated tournament players and/or mark no-show players as absent
 * (blinded off) for a single tournament table in one request.
 */
// Auth: STAFF_OR_PAIRED_TABLET
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { denyTableStaff } from '../../../../../../src/lib/commander/tournamentRoles';
import { LIVE_SEAT_STATUSES } from '../../../../../../src/lib/commander/tournamentSeating';
import { UUID_RE } from '../../../../../../src/lib/commander/memberQrLookup';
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
    const key = requireServiceRoleKey('tournaments/[id]/tables/[tableNumber]/verify-batch');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MAX_BATCH_IDS = 20;
const ENTRY_SELECT =
  'id, tournament_id, player_id, player_name, table_number, seat_number, current_chips, status, metadata, rebuy_count, addon_taken';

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

function normalizeIdList(raw) {
  if (raw === undefined || raw === null) return { ok: true, ids: [] };
  if (!Array.isArray(raw)) return { ok: false, ids: [] };
  const ids = raw
    .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
    .filter(Boolean);
  return { ok: true, ids };
}

function buildEntrySummary(entry, extra = {}) {
  return {
    ...extractEntryVerificationFields(entry),
    player_name: entry.player_name || null,
    table_number: entry.table_number ?? null,
    seat_number: entry.seat_number ?? null,
    current_chips: entry.current_chips ?? 0,
    blinded_off: Boolean(entry.metadata?.blinded_off),
    absent_marked_at: entry.metadata?.absent_marked_at || null,
    ...extra,
  };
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

    const { id: tournamentId, tableNumber } = req.query || {};
    const tableNumStr = String(tableNumber ?? '').trim();
    const tableNum = /^\d+$/.test(tableNumStr) ? Number(tableNumStr) : NaN;

    if (
      !tournamentId ||
      !UUID_RE.test(String(tournamentId)) ||
      !Number.isInteger(tableNum) ||
      tableNum < 1 ||
      tableNum > 9999
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid UUID Tournament ID And Positive Integer Table Number Are Required',
        },
      });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: true });
    if (!caller.ok) return;
    if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) return;

    if (denyWrongDeviceTable(res, caller, tableNum)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const verifyParsed = normalizeIdList(body.verify_entry_ids);
    const absentParsed = normalizeIdList(body.absent_entry_ids);

    if (!verifyParsed.ok || !absentParsed.ok) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'verify_entry_ids And absent_entry_ids Must Be Arrays Of Entry IDs',
        },
      });
    }

    const totalSubmitted = verifyParsed.ids.length + absentParsed.ids.length;
    if (totalSubmitted === 0) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'At Least One Entry ID In verify_entry_ids Or absent_entry_ids Is Required',
        },
      });
    }

    if (totalSubmitted > MAX_BATCH_IDS) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `At Most ${MAX_BATCH_IDS} Entry IDs May Be Submitted Per Batch`,
        },
      });
    }

    const idempotencyKey = readIdempotencyKey(req, body);

    const { data: tournament, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id, name, status, starting_chips')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[tournaments/tables/verify-batch] tournament lookup error:', tErr.message || tErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Tournament' },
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

    if (['completed', 'cancelled'].includes(String(tournament.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_CLOSED', message: 'Cannot Verify Players In A Closed Tournament' },
      });
    }

    const { data: assignedTable, error: tableErr } = await supabase
      .from('commander_tables')
      .select('id, table_number, tournament_id')
      .eq('venue_id', tournament.venue_id)
      .eq('tournament_id', tournamentId)
      .eq('table_number', tableNum)
      .maybeSingle();

    if (tableErr) {
      console.error('[tournaments/tables/verify-batch] table assignment lookup error:', tableErr.message || tableErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Tournament Table Assignment' },
      });
    }

    if (!assignedTable) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'TABLE_NOT_IN_TOURNAMENT',
          message: 'Table Is Not Assigned To This Tournament',
        },
      });
    }

    const skipped = [];
    const verifyIds = [];
    const verifySet = new Set();
    for (const id of verifyParsed.ids) {
      if (verifySet.has(id)) continue;
      verifySet.add(id);
      if (!UUID_RE.test(id)) {
        skipped.push({ entry_id: id, reason: 'invalid_id' });
        continue;
      }
      verifyIds.push(id);
    }

    const absentIds = [];
    const absentSet = new Set();
    for (const id of absentParsed.ids) {
      if (absentSet.has(id)) continue;
      absentSet.add(id);
      if (verifySet.has(id)) {
        skipped.push({ entry_id: id, reason: 'conflict_with_verify' });
        continue;
      }
      if (!UUID_RE.test(id)) {
        skipped.push({ entry_id: id, reason: 'invalid_id' });
        continue;
      }
      absentIds.push(id);
    }

    const lookupIds = [...verifyIds, ...absentIds];
    const eligibleMap = new Map();
    if (lookupIds.length > 0) {
      const { data: entries, error: eErr } = await supabase
        .from('commander_tournament_entries')
        .select(ENTRY_SELECT)
        .eq('tournament_id', tournamentId)
        .eq('table_number', tableNum)
        .in('status', LIVE_SEAT_STATUSES)
        .in('id', lookupIds);

      if (eErr) {
        console.error('[tournaments/tables/verify-batch] entries lookup error:', eErr.message || eErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table Entries' },
        });
      }

      for (const row of entries || []) {
        eligibleMap.set(String(row.id), row);
      }
    }

    const nowIso = new Date().toISOString();
    const verified = [];
    const absent = [];
    const changedVerifiedIds = [];
    const changedAbsentIds = [];

    for (const id of verifyIds) {
      const entry = eligibleMap.get(id);
      if (!entry) {
        skipped.push({ entry_id: id, reason: 'not_eligible_on_table' });
        continue;
      }
      if (String(entry.metadata?.payment_pending_at_cage) === 'true') {
        skipped.push({ entry_id: id, reason: 'payment_pending_at_cage' });
        continue;
      }
      if (caller.access === 'device' && entry.seat_number == null) {
        skipped.push({ entry_id: id, reason: 'seat_not_assigned' });
        continue;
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

      // Idempotent fast path: already active with no pending incoming move or absent flags.
      if (entry.status === 'active' && !hasUnverifiedIncomingMove && !hasAbsentFlags) {
        verified.push(buildEntrySummary(entry, { already_verified: true }));
        continue;
      }

      const nextChips =
        Number(entry.current_chips) > 0
          ? Number(entry.current_chips)
          : Number(tournament.starting_chips || 0);

      const nextMetadata = { ...prevMeta };
      delete nextMetadata.absent_marked_at;
      delete nextMetadata.absent_marked_by;
      delete nextMetadata.blinded_off;

      nextMetadata.verified_at = prevMeta.verified_at || nowIso;
      nextMetadata.verified_by = caller.label;
      nextMetadata.verified_by_staff_id = caller.staffId || null;
      nextMetadata.verified_method = 'dealer_batch';

      if (hasUnverifiedIncomingMove) {
        nextMetadata.incoming_move = {
          ...prevMeta.incoming_move,
          verified_at: nowIso,
        };
      }

      const { data: updated, error: upErr } = await supabase
        .from('commander_tournament_entries')
        .update({
          status: 'active',
          current_chips: nextChips,
          metadata: nextMetadata,
        })
        .eq('id', entry.id)
        .eq('tournament_id', tournamentId)
        .eq('table_number', tableNum)
        .in('status', LIVE_SEAT_STATUSES)
        .select(ENTRY_SELECT)
        .maybeSingle();

      if (upErr) {
        console.error('[tournaments/tables/verify-batch] verify update error:', upErr.message || upErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Table Players' },
        });
      }

      if (!updated) {
        skipped.push({ entry_id: id, reason: 'seat_changed' });
        continue;
      }

      verified.push(buildEntrySummary(updated, { already_verified: false }));
      changedVerifiedIds.push(String(updated.id));
    }

    for (const id of absentIds) {
      const entry = eligibleMap.get(id);
      if (!entry) {
        skipped.push({ entry_id: id, reason: 'not_eligible_on_table' });
        continue;
      }
      if (String(entry.metadata?.payment_pending_at_cage) === 'true') {
        skipped.push({ entry_id: id, reason: 'payment_pending_at_cage' });
        continue;
      }
      if (caller.access === 'device' && entry.seat_number == null) {
        skipped.push({ entry_id: id, reason: 'seat_not_assigned' });
        continue;
      }

      if (entry.status === 'active') {
        skipped.push({ entry_id: id, reason: 'already_active' });
        continue;
      }

      const prevMeta = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
      if (entry.status === 'seated' && prevMeta.blinded_off === true && prevMeta.absent_marked_at) {
        absent.push(buildEntrySummary(entry, { already_absent: true }));
        continue;
      }

      const nextMetadata = {
        ...prevMeta,
        absent_marked_at: nowIso,
        absent_marked_by: caller.label,
        blinded_off: true,
      };

      const { data: updated, error: upErr } = await supabase
        .from('commander_tournament_entries')
        .update({
          status: 'seated',
          metadata: nextMetadata,
        })
        .eq('id', entry.id)
        .eq('tournament_id', tournamentId)
        .eq('table_number', tableNum)
        .in('status', ['registered', 'seated'])
        .select(ENTRY_SELECT)
        .maybeSingle();

      if (upErr) {
        console.error('[tournaments/tables/verify-batch] absent update error:', upErr.message || upErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Mark Absent Players' },
        });
      }

      if (!updated) {
        skipped.push({ entry_id: id, reason: 'seat_changed' });
        continue;
      }

      absent.push(buildEntrySummary(updated, { already_absent: false }));
      changedAbsentIds.push(String(updated.id));
    }

    if (changedVerifiedIds.length > 0 || changedAbsentIds.length > 0) {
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
          action: 'tournament_table_batch_verify',
          action_category: 'tournament',
          target_type: 'commander_tables',
          target_id: String(assignedTable.id),
          target_name: `Table ${tableNum}`,
          metadata: {
            tournament_id: tournamentId,
            table_number: tableNum,
            verified_ids: changedVerifiedIds,
            absent_ids: changedAbsentIds,
            idempotency_key: idempotencyKey,
            actor_access: caller.access,
          },
        });
        if (auditErr) {
          console.warn('[tournaments/tables/verify-batch] audit insert warning:', auditErr.message || auditErr);
        }
      } catch (auditErr) {
        console.warn('[tournaments/tables/verify-batch] audit insert warning:', auditErr?.message || auditErr);
      }

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: tableNum,
        reason: 'batch_verify',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        table_number: tableNum,
        verified,
        absent,
        skipped,
        verified_count: verified.length,
        absent_count: absent.length,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /tournaments/tables/verify-batch]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
