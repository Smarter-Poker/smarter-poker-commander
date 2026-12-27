/**
 * Update Chips API
 * PUT /api/commander/tournaments/[id]/entries/[entryId]/chips
 * Updates a player's current chip count
 * Accepts BOTH authorized table/TD staff sessions AND table-locked paired table tablets
 * (DealerChipCountModal at break or manual corrections).
 */
// Auth: STAFF_OR_PAIRED_TABLET
import { denyTableStaff } from '../../../../../../src/lib/commander/tournamentRoles';
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { logAction } from '../../../../../../src/lib/commander/audit';
import { resolveAuditActor } from '../../../../../../src/lib/commander/auditActor';
import { matchEntrySnapshot, rejectChangedEntry } from '../../../../../../src/lib/commander/tournamentTicket';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { publishTournamentCoverage } from '../../../../../../src/lib/commander/tournamentCoverage';
import { chipTotals } from '../../../../../../src/lib/commander/chipsIssued';
import { chipCountRefusal, overrideMarker } from '../../../../../../src/lib/commander/chipCountRefusal';
import { LIVE_SEAT_STATUSES } from '../../../../../../src/lib/commander/tournamentSeating';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../../../../src/lib/commander/tableTabletAuth';

// Chip counts feed ICM equity, i.e. money. Bound them below the integer
// current_chips column so a hostile value cannot overflow it.
const MAX_CHIPS = 2000000000;

// How many corrections are kept on the entry itself. The full history is in the
// audit log; this is the tail the floor can see without leaving the screen, and
// it is capped so a repeatedly corrected stack cannot grow the row without
// bound (this jsonb ships in the floor-view payload to every tablet).
const MAX_CHIP_CORRECTIONS = 20;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/chips');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'PUT') {
      res.setHeader('Allow', ['PUT']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, {
      allowDevice: true,
      guardStaffImpl: guardStaff,
    });
    if (!caller.ok) return;
    if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) return;

    const { id: tournamentId, entryId } = req.query;
    if (!tournamentId || !entryId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID And Entry ID Required' } });
    }

    try {
      const { data: tournament, error: tournamentErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, day_end_chip_counts, starting_chips, rebuy_chips, addon_chips')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tournamentErr) {
        console.error('[chips] Tournament lookup error:', tournamentErr.message || tournamentErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }
      if (!tournament) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });

      // Venue scope: a valid session or device for one room must never reach
      // another room's tournament. See src/lib/commander/venueScope.js.
      if (denyCrossVenue(res, { venue_id: caller.venueId }, tournament)) return;

      const { chips, chip_count, expected_chips, override_reason } = req.body || {};
      const rawChips = chips !== undefined ? chips : chip_count;
      // 2026-07-28 audit fix: `chips === undefined || chips < 0` let non-numeric
      // values through - "abc" < 0 is false - and the raw value was written to
      // current_chips, which feeds the ICM equity calculation, i.e. money.
      // Coerce explicitly and require a finite, non-negative integer in range.
      const parsedChips = (typeof rawChips === 'number' || (typeof rawChips === 'string' && rawChips.trim() !== ''))
        ? Number(rawChips)
        : NaN;
      if (!Number.isFinite(parsedChips) || !Number.isInteger(parsedChips) || parsedChips < 0 || parsedChips > MAX_CHIPS) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: `Valid Chip Count Required (A Whole Number From 0 To ${MAX_CHIPS.toLocaleString()})` } });
      }

      const { data: entry, error: entryErr } = await supabase
        .from('commander_tournament_entries')
        .select('id, player_name, current_chips, status, table_number, seat_number, metadata')
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle();
      if (entryErr) {
        console.error('[chips] Entry lookup error:', entryErr.message || entryErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }
      if (!entry) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Entry Not Found' } });

      // Paired table tablets can only update chip counts for live seated entries at their own table.
      if (caller.access === 'device') {
        if (entry.table_number == null || !LIVE_SEAT_STATUSES.includes(entry.status)) {
          return res.status(403).json({
            success: false,
            code: 'WRONG_TABLE',
            error: {
              code: 'TABLE_MISMATCH',
              message: 'Device Credential Can Only Update Chips For Seated Players At Its Assigned Table',
            },
          });
        }
        if (denyWrongDeviceTable(res, caller, entry.table_number)) return;
      }

      if (expected_chips !== undefined && expected_chips !== (entry.current_chips ?? null)) return rejectChangedEntry(res);
      const previousChips = entry.current_chips || 0;
      const delta = parsedChips - previousChips;
      const correctedAt = new Date().toISOString();
      const actorBy = caller.access === 'device' ? caller.label : (caller.staffId || null);

      // CHIP CORRECTION AUDIT TRAIL (2026-08-20)
      //
      // A TD could overwrite a stack with no before/after record anywhere: the
      // row simply held a new number and the old one was gone. Chip counts feed
      // ICM, chip-chop deals and the payout screen, i.e. money, so every
      // correction is now recorded twice:
      //
      //  1. On the entry, as metadata.chip_corrections (the last
      //     MAX_CHIP_CORRECTIONS). The history travels with the row and is
      //     visible on the floor without querying the audit log.
      //  2. In the audit log via logAction, with the before/after and the delta.
      //
      // Oldest entries are dropped first, so index 0 is always the earliest kept
      // correction and the last element is the most recent.
      const priorCorrections = Array.isArray(entry.metadata?.chip_corrections)
        ? entry.metadata.chip_corrections
        : [];
      // Only staff may save a count that cannot be true, and only with a reason.
      const override = caller.access === 'staff' ? overrideMarker(override_reason, actorBy) : {};
      const correction = {
        from: previousChips,
        to: parsedChips,
        delta,
        by: actorBy,
        at: correctedAt,
        ...(override.chip_override ? { reason: override.chip_override.reason } : {})
      };
      const chipCorrections = [...priorCorrections, correction].slice(-MAX_CHIP_CORRECTIONS);

      let write = supabase
        .from('commander_tournament_entries')
        .update({
          current_chips: parsedChips,
          metadata: {
            ...(entry.metadata || {}),
            chip_updated_at: correctedAt,
            previous_chips: previousChips,
            updated_by: actorBy,
            chip_corrections: chipCorrections,
            ...override
          }
        })
        .eq('id', entryId).eq('tournament_id', tournamentId);
      if (caller.access === 'device') {
        write = write.eq('table_number', caller.tableNumber);
      }
      write = entry.current_chips == null ? write.is('current_chips', null) : write.eq('current_chips', entry.current_chips);
      const { data: updated, error: uErr } = await matchEntrySnapshot(write, entry).select('id').maybeSingle();

      const refusal = uErr && chipCountRefusal(uErr, { mayGiveReason: caller.access === 'staff' });
      if (refusal) return res.status(409).json(refusal);
      if (uErr) {
        console.error('[tournaments/entries/chips] chip write failed', {
          tournamentId, entryId, code: uErr.code, message: uErr.message, details: uErr.details,
        });
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Update Chips' } });
      }

      if (!updated) return rejectChangedEntry(res);

      // Audit log. Written AFTER the successful write so the log never records a
      // correction that did not happen. A logging failure is swallowed inside
      // logAudit and can never fail the correction itself.
      const actor = await resolveAuditActor(
        supabase,
        caller.access === 'device' ? { isDevice: true } : caller.staff
      );
      await logAction({ action: 'correct_chip_count', category: 'tournament' }, {
        venueId: tournament.venue_id,
        staffId: actor.staffId,
        userId: actor.userId,
        actorType: actor.actorType,
        targetId: entryId,
        targetType: 'commander_tournament_entries',
        targetName: entry.player_name || 'Player',
        changes: { current_chips: { old: previousChips, new: parsedChips } },
        metadata: {
          tournament_id: tournamentId,
          entry_id: entryId,
          // logAudit accepts targetName but does not forward it to
          // log_audit_event, so the name is carried in metadata where it is
          // actually persisted.
          player_name: entry.player_name || null,
          previous_chips: previousChips,
          new_chips: parsedChips,
          delta,
          ...(override.chip_override ? { override_reason: override.chip_override.reason } : {}),
          entry_status: entry.status,
          actor_access: caller.access,
          ...(caller.access === 'device'
            ? { actor_name: caller.label, table_number: entry.table_number ?? null }
            : {}),
        },
        req
      });

      // Multi-day: a 'bagged' player's stack also lives in the tournament's
      // day_end_chip_counts record, which is what the morning is reconciled
      // against. Correcting the entry without correcting that record leaves
      // two different numbers for the same bag, so keep them in step.
      if (entry.status === 'bagged') {
        const raw = tournament.day_end_chip_counts;
        const counts = Array.isArray(raw)
          ? Object.fromEntries((raw).filter(r => r?.entry_id).map(r => [String(r.entry_id), r]))
          : (raw && typeof raw === 'object' ? { ...raw } : {});
        const existing = counts[String(entryId)] || {};
        counts[String(entryId)] = {
          ...existing,
          player_name: existing.player_name ?? entry.player_name ?? null,
          chips: parsedChips,
          corrected_at: new Date().toISOString(),
          corrected_from: previousChips
        };
        const { error: syncErr } = await supabase
          .from('commander_tournaments')
          .update({ day_end_chip_counts: counts })
          .eq('id', tournamentId);
        // Never fail the chip update over this: the entry is already correct
        // and that is the number every screen reads.
        if (syncErr) console.warn('[chips.js] day_end_chip_counts sync failed:', syncErr.message);
      }

      broadcastTableSync({
        venueId: tournament.venue_id,
        tournamentId,
        tableNumber: entry.table_number ?? null,
        reason: 'chip_count_updated',
      });

      // How do the stacks compare with the chips that exist? A count that cannot
      // be true was refused above; mid-count the whole total still runs high
      // until every table is done.
      let chipCheck = null;
      try {
        const { issued, inPlay } = await chipTotals(supabase, tournament);
        chipCheck = { issued, counted: inPlay };
      } catch (checkErr) {
        console.warn('[chips] chip total check skipped:', checkErr?.message || checkErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          // Refresh the club post only after a complete, balanced count.
          coverage: chipCheck?.issued > 0 && chipCheck.issued === chipCheck.counted
            ? await publishTournamentCoverage(supabase, tournamentId, tournament.venue_id) : null,
          chip_check: chipCheck,
          entry_id: entryId,
          player_name: entry.player_name,
          previous_chips: previousChips,
          current_chips: parsedChips,
          delta,
          corrected_at: correctedAt,
          correction_count: chipCorrections.length
        }
      });
    } catch (err) {
      console.warn('Update chips error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
