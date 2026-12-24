/**
 * Tournament Rebuy API
 * POST /api/commander/tournaments/[id]/entries/[entryId]/rebuy
 * Processes a rebuy for a tournament player
 * Increments rebuy_count, adds chips, validates rebuy eligibility
 */
import { isReplayedTournamentCharge } from '../../../../../../src/lib/commander/tournamentChargeReplay';
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { refuseIfDayClosed } from '../../../../../../src/lib/commander/closedDayGuard';
import { refuseTournamentChargeIfIdExpired } from '../../../../../../src/lib/commander/expiredIdStop';
import { BUY_IN_PAYMENT_TEXT, buyInPaymentMethod } from '../../../../../../src/lib/commander/paymentMethods';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { parseBlindStructure, displayPlayLevelNumber } from '../../../../../../src/lib/parseBlindStructure';
import { broadcastTableSync } from '../../../../../../src/lib/commander/tableTabletAuth';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/rebuy');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: any active staff session for THIS venue (guardStaff + denyCrossVenue).
// NOT role-gated. This header used to claim "requires manager or owner
// role"; neither guardStaff nor guardWriteStaff performs any role check,
// so every role in commander_staff - including dealer and brush - passes.
// Stated accurately rather than aspirationally: a comment that overstates
// the guard is worse than none, because the next reader trusts it.
// Whether the cash-taking routes SHOULD be manager-only is a product
// decision, not a bug fix - see .agent/audits/.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // guardStaff, not guardWriteStaff. This route only accepts POST (it 405s
    // everything else immediately below), so the GET pass-through in
    // guardWriteStaff buys nothing here - it just means _g is the BOOLEAN true
    // on a path that can still be reached if the method check is ever moved or
    // reordered. Two routes already read _g.id to attribute money
    // (rebuy/addon p_processed_by), which would silently become undefined.
    // guardStaff always returns the staff row or ends the request.
    const _g = await guardStaff(req, res); if (!_g) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { id: tournamentId, entryId } = req.query;
    const paymentMethod = buyInPaymentMethod(req.body?.payment_method);
    if (!paymentMethod) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_PAYMENT_METHOD', message: BUY_IN_PAYMENT_TEXT } });
    }
    if (!tournamentId || !entryId) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID And Entry ID Required' } });
    }

    try {
      // Staff is already validated by guardWriteStaff at the handler level

      // Get tournament
      // 2026-07-25 audit fix: rebuy_cost/rebuy_levels/clock_state are not real
      // columns - use rebuy_amount/rebuy_end_level; clock state lives in settings.
      const { data: tournament, error: tournamentErr } = await getSupabase()
        .from('commander_tournaments')
        .select('id, venue_id, status, allows_rebuys, rebuy_amount, rebuy_chips, rebuy_end_level, max_rebuys, current_level, blind_structure, starting_chips')
        .eq('id', tournamentId)
        .maybeSingle();
      if (tournamentErr) {
        console.error('[rebuy] Tournament lookup error:', tournamentErr.message || tournamentErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }
      if (!tournament) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
      
      // Venue scope: a valid session for one room must never reach
      // another room's tournament. See src/lib/commander/venueScope.js.
      if (denyCrossVenue(res, _g, tournament)) return;

      if (['completed', 'cancelled'].includes(String(tournament.status || '').toLowerCase())) {
        return res.status(409).json({
          success: false,
          error: { code: 'TOURNAMENT_CLOSED', message: 'Cannot Process Rebuy For A Completed Or Cancelled Tournament' }
        });
      }

      if (await refuseIfDayClosed(getSupabase(), res, tournament.venue_id)) return;


      // Validate rebuys allowed
      if (!tournament.allows_rebuys) {
        return res.status(400).json({ success: false, error: { code: 'REBUYS_NOT_ALLOWED', message: 'Rebuys Not Allowed In This Tournament' } });
      }

      // REBUY WINDOW (break-aware play-level comparison)
      // current_level is a 0-indexed row index into blind_structure (which
      // interleaves is_break rows). rebuy_end_level is a 1-indexed playing
      // level number, so compare against displayPlayLevelNumber (skipping
      // breaks, falling back gracefully to current_level + 1 when no structure
      // is stored or when the clock advances past the final defined row).
      // Test for null explicitly: rebuy_end_level === 0 means no rebuy window;
      // NULL means unlimited.
      const idempotencyKey = typeof req.body?.idempotency_key === 'string' && req.body.idempotency_key.trim()
        ? req.body.idempotency_key.trim().slice(0, 200)
        : null;
      // A resubmitted key that was already charged goes straight to the RPC's
      // replay (original result, no second charge) instead of failing a pre-check.
      const isReplay = await isReplayedTournamentCharge(getSupabase(), { tournamentId, entryId, kind: 'rebuy', idempotencyKey });

      const currentLevel = Number(tournament.current_level) || 0;
      const blindRows = parseBlindStructure(tournament.blind_structure);
      const currentPlayLevel =
        blindRows.length > 0 && currentLevel >= blindRows.length
          ? displayPlayLevelNumber(blindRows, blindRows.length - 1) + (currentLevel - (blindRows.length - 1))
          : displayPlayLevelNumber(tournament.blind_structure, currentLevel);
      if (!isReplay && tournament.rebuy_end_level != null && currentPlayLevel > Number(tournament.rebuy_end_level)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'REBUY_WINDOW_CLOSED',
            message: `Rebuys Closed. The Rebuy Period Ended After Level ${tournament.rebuy_end_level} And The Clock Is On Level ${currentPlayLevel}.`
          }
        });
      }

      // Get entry
      const { data: entry, error: entryErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('*')
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle();
      if (entryErr) {
        console.error('[rebuy] Entry lookup error:', entryErr.message || entryErr);
        return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
      }
      if (!entry) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Entry Not Found' } });

      if (!isReplay && entry.status === 'eliminated') {
        return res.status(400).json({ success: false, error: { code: 'PLAYER_ELIMINATED', message: 'Player Is Eliminated. Use Re-Entry Instead.' } });
      }
      // Only a live entry can rebuy. 'eliminated' was the only status blocked, so
      // a cancelled, cashed, bagged or winner entry could still be charged for
      // chips and take money from the drawer against a dead seat.
      if (!isReplay && !['registered', 'seated', 'active', 'alternate'].includes(entry.status)) {
        return res.status(400).json({ success: false, error: { code: 'PLAYER_NOT_ACTIVE', message: `Cannot Rebuy For A Player With Status ${entry.status}` } });
      }

      // MAX REBUYS
      // A null max_rebuys means unlimited; 999 is only the sentinel handed to
      // the RPC and must never be reported to the TD as a real cap.
      //
      // 2026-08-20: `tournament.max_rebuys || 999` also swallowed a configured
      // max_rebuys of 0 ("this event allows no rebuys at all") and replaced it
      // with the unlimited sentinel. Handle 0 explicitly. The RPC still gets the
      // real number so the cap is enforced inside the transaction as well.
      const unlimitedRebuys = tournament.max_rebuys == null;
      const maxRebuys = unlimitedRebuys ? 999 : Number(tournament.max_rebuys);
      if (!isReplay && !unlimitedRebuys && (entry.rebuy_count || 0) >= maxRebuys) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'MAX_REBUYS_REACHED',
            message: maxRebuys === 0
              ? 'This Tournament Does Not Allow Rebuys.'
              : `Maximum Rebuys Reached. ${entry.player_name || 'This Player'} Has Already Taken ${entry.rebuy_count || 0} Of ${maxRebuys}.`
          }
        });
      }

      const rebuyChips = tournament.rebuy_chips || tournament.starting_chips || 10000;

      // 2026-07-28 audit fix: this used to read current_chips/rebuy_count, add
      // in JS and write the sums back, with the max-rebuy check done against the
      // value it had already read. Two concurrent rebuys - a double-tapped
      // button is enough - both read the same counts, both passed the max check
      // and the second write erased the first: the player got one lot of chips,
      // the vault got charged twice, and rebuy_count advanced by one.
      //
      // commander_txn_tournament_rebuy does all of it in one transaction:
      // current_chips = current_chips + delta, rebuy_count = rebuy_count + 1
      // with the max-rebuy test moved into the UPDATE predicate, plus the cash
      // ledger row. The checks above are kept because they produce the friendly
      // messages the TD screen renders; the RPC is the authority.
      //
      // idempotency_key is optional; on a resubmission the ORIGINAL cash
      // transaction is returned with success and no chips or cash move again.

      // Expired-ID stop for Title 31 cash (2026-12-22, expiredIdStop.js), before the charge.
      if (!isReplay && await refuseTournamentChargeIfIdExpired(getSupabase(), req, res, {
        venueId: tournament.venue_id, entry, staff: _g, type: 'buy_in', paymentMethod, amount: tournament.rebuy_amount || 0,
        operationKey: idempotencyKey || null, route: 'tournament_rebuy',
      })) return;

      const { data: result, error: uErr } = await getSupabase()
        .rpc('commander_txn_tournament_rebuy', {
          p_entry_id: entryId,
          p_tournament_id: tournamentId,
          p_chips: rebuyChips,
          p_max_rebuys: maxRebuys,
          p_level: currentLevel,
          p_venue_id: tournament.venue_id,
          p_amount: tournament.rebuy_amount || 0,
          p_player_name: entry.player_name,
          p_processed_by: _g.id || null, // staff ID from guardWriteStaff
          p_idempotency_key: idempotencyKey,
          p_payment_method: paymentMethod
        });

      if (uErr) {
        if (uErr.code === 'P0002') return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Entry Not Found' } });
        if (uErr.code === 'P0001') return res.status(400).json({ success: false, error: { code: 'REBUY_REJECTED', message: uErr.message || 'Rebuy Rejected' } });
        console.warn('Rebuy RPC error:', uErr);
        return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Process Rebuy' } });
      }

      const updatedEntry = result?.entry || {};
      const newRebuyCount = updatedEntry.rebuy_count ?? ((entry.rebuy_count || 0) + 1);
      const newChips = updatedEntry.current_chips ?? ((entry.current_chips || 0) + rebuyChips);

      if (result?.replayed !== true) {
        broadcastTableSync({
          venueId: tournament.venue_id,
          tournamentId,
          tableNumber: updatedEntry.table_number ?? entry.table_number ?? null,
          reason: 'tournament_rebuy',
        });
      }

      // Response shape unchanged.
      return res.status(200).json({
        success: true,
        data: {
          entry_id: entryId,
          player_name: entry.player_name,
          rebuy_number: newRebuyCount,
          chips_added: rebuyChips,
          total_chips: newChips,
          cost: tournament.rebuy_amount || 0, // 2026-07-25 audit fix: real column
          rebuys_remaining: unlimitedRebuys ? null : Math.max(0, maxRebuys - newRebuyCount),
          replayed: result?.replayed === true
        }
      });
    } catch (err) {
      console.warn('Rebuy error:', err);
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
