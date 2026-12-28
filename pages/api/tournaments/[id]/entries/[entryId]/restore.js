/**
 * Undo Elimination (Restore Entry) API
 * POST /api/commander/tournaments/[id]/entries/[entryId]/restore
 *
 * Floor staff safety valve: a mistaken bust-out is reversed in one tap.
 * - Entry returns to 'active' with finish_position/eliminated_at/eliminated_by cleared.
 * - A bounty that was awarded to the eliminator is clawed back (floored at 0).
 * - Refuses to restore when a payout has already been recorded for the entry
 *   (send force: true after voiding the payout on the Payouts screen).
 * - Only allowed while the tournament is running/paused/final_table.
 */
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { logAction } from '../../../../../../src/lib/commander/audit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { claimOpenSeat } from '../../../../../../src/lib/commander/tournamentSeating';
import { isUniqueViolation, conflictError } from '../../../../../../src/lib/commander/dbErrors';
import { adjustKnockoutCount, hasBounties, reverseKnockoutBounty } from '../../../../../../src/lib/commander/tournamentBounty';
import { denyCrossVenue } from '../../../../../../src/lib/commander/venueScope';
import { isLiveEntryIdentityConflict } from '../../../../../../src/lib/commander/liveEntryIdentity';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { seatMovePatch } from '../../../../../../src/lib/commander/seatMovePatch';
import { notifySeatTables } from '../../../../../../src/lib/commander/seatTableSync';
import { denyNonDirector } from '../../../../../../src/lib/commander/tournamentRoles';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../../../../src/lib/commander/serviceRequestReroute';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/restore');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** The chair they busted from, when it is still open. uq_commander_entries_live_seat decides. */
async function reclaimChair(chair, tournamentId, entryId) {
  if (!Number.isInteger(chair?.table) || !Number.isInteger(chair?.seat)) return null;
  const { data: table, error: tableErr } = await getSupabase()
    .from('commander_tables')
    .select('id, status')
    .eq('tournament_id', tournamentId)
    .eq('table_number', chair.table)
    .maybeSingle();
  if (tableErr || !table || table.status === 'maintenance') return null;
  const { data, error } = await getSupabase()
    .from('commander_tournament_entries')
    .update({ table_number: chair.table, seat_number: chair.seat })
    .eq('id', entryId)
    .eq('tournament_id', tournamentId)
    .eq('status', 'active')
    .select('table_number, seat_number')
    .maybeSingle();
  if (error || !data) return null;
  return { table_number: data.table_number, seat_number: data.seat_number };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyNonDirector(res, staff)) return;

    const { id: tournamentId, entryId } = req.query;
    const force = req.body?.force === true;

    const [{ data: tournament, error: tournamentErr }, { data: entry, error: entryErr }] = await Promise.all([
      getSupabase()
        .from('commander_tournaments')
        // tournament_type/buyin_amount/settings are needed so the bounty
        // claw-back can work out what a knockout was worth in this format.
        .select('id, venue_id, name, status, tournament_type, buyin_amount, bounty_amount, settings')
        .eq('id', tournamentId)
        .maybeSingle(),
      getSupabase()
        .from('commander_tournament_entries')
        .select('*')
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle()
    ]);

    if (tournamentErr || entryErr) {
      const lookupErr = tournamentErr || entryErr;
      console.error('[restore.js] Initial lookup error:', lookupErr.message || lookupErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Database Error' }
      });
    }

    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' }
      });
    }
    
    // Venue scope: a valid session for one room must never reach
    // another room's tournament. See src/lib/commander/venueScope.js.
    if (denyCrossVenue(res, staff, tournament)) return;
    if (!entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Entry Not Found' }
      });
    }
    if (!['running', 'paused', 'final_table'].includes(tournament.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'TOURNAMENT_NOT_ACTIVE', message: 'Restore Is Only Available While The Tournament Is Active' }
      });
    }
    if (!['eliminated', 'winner'].includes(entry.status)) {
      return res.status(400).json({
        success: false,
        error: { code: 'NOT_ELIMINATED', message: 'Entry Is Not Eliminated' }
      });
    }
    if ((entry.payout_amount || 0) > 0 && !force) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'PAYOUT_RECORDED',
          message: 'A Payout Is Recorded For This Entry. Void It On The Payouts Screen, Then Retry With Force.'
        }
      });
    }

    // 2026-12-10 (lane CMD-C). `force` clears the recorded payout so a
    // mis-busted money finisher can be put back in. It never looked at whether
    // that payout had already been PAID: any staff session could wipe a paid
    // prize off the entry (amount, place and paid status), the cash row stayed
    // in the drawer with nothing owed against it, and the player, live again,
    // could bust and be paid a second time. A paid payout is now refused until
    // the payment is voided on the Payouts screen (which has its own roles and
    // dual custody). An unpaid payout is cleared exactly as before, so the
    // dealer tablet's Undo Bust still works. A ledger that cannot be read is a
    // refusal.
    if (force && (entry.payout_amount || 0) > 0) {
      const flaggedPaid = String(entry.payout_status || '').toLowerCase() === 'paid' || Boolean(entry.paid_at);
      let liveCashRow = false;
      if (!flaggedPaid) {
        const { data: payRows, error: payRowsErr } = await getSupabase()
          .from('commander_cash_transactions')
          .select('id, type, voided_at')
          .eq('tournament_id', tournamentId)
          .like('idempotency_key', `tournament-payout:${entryId}%`)
          .limit(100);
        if (payRowsErr) {
          console.error('[restore.js] payout ledger read failed:', payRowsErr.message || payRowsErr);
          return res.status(503).json({
            success: false,
            error: { code: 'PAYOUT_CHECK_UNAVAILABLE', message: 'Could Not Check Whether This Payout Was Paid, Try Again' }
          });
        }
        liveCashRow = (payRows || []).some(r => !r.voided_at && r.type === 'cash_out');
      }
      if (flaggedPaid || liveCashRow) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'PAYOUT_PAID',
            message: 'This Payout Has Already Been Paid. Void The Payment On The Payouts Screen Before Undoing The Elimination.'
          }
        });
      }
    }

    // Conditional update so a double-tap or concurrent restore cannot double-apply.
    const { data: restored, error: restoreError } = await getSupabase()
      .from('commander_tournament_entries')
      .update({
        status: 'active',
        finish_position: null,
        eliminated_at: null,
        eliminated_by: null,
        // B-08: eliminate.js zeroes a busted entry's chips and keeps the count
        // it held in metadata.chips_at_bust. A bust undone gets that stack back.
        ...(!(Number(entry.current_chips) > 0) && Number(entry.metadata?.chips_at_bust) > 0
          ? { current_chips: Number(entry.metadata.chips_at_bust) }
          : {}),
        // eliminate.js stamps metadata.won_seat / seat_value when a finish
        // lands in a seat-paying place on a satellite. Restoring cleared the
        // payout but never these, so the player came back INTO PLAY still
        // flagged as having won a seat - the results sheet and the public
        // payouts tab both label them 'Seat' while they are still at the
        // table. Cleared alongside the payout they belong to.
        ...(force
          ? {
              payout_amount: null,
              payout_position: null,
              payout_status: null,
              metadata: {
                ...(entry.metadata || {}),
                won_seat: null,
                seat_value: null,
                prize_amount: null,
                won_at: null,
                restored_at: new Date().toISOString()
              }
            }
          : {})
      })
      .eq('id', entryId)
      .eq('tournament_id', tournamentId)
      .in('status', ['eliminated', 'winner'])
      .select()
      .maybeSingle();

    // This write CLEARS finish_position, so it cannot collide on
    // uq_commander_entries_finish_position. It can still collide on the live
    // seat index when the restored row is put back into a chair somebody else
    // has taken since the bust, so the violation is reported as a conflict
    // rather than a 500.
    if (restoreError) {
      if (restoreError.message === 'MYSTERY_PRIZE_SETTLED') {
        return res.status(409).json({
          success: false,
          error: {
            code: 'MYSTERY_PRIZE_SETTLED',
            message: 'A Mystery Prize Has Already Been Awarded For This Knockout. The Bust Cannot Be Undone.',
          },
        });
      }
      // The player re-entered after this bust and that entry is still in
      // the event. Bringing this one back would give one player two stacks.
      if (isLiveEntryIdentityConflict(restoreError)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'PLAYER_HAS_LIVE_ENTRY',
            message: 'This Player Has Re-Entered And Is Still In The Tournament. Cancel Or Eliminate The Re-Entry Before Undoing This Elimination.',
          },
        });
      }
      if (isUniqueViolation(restoreError)) {
        return res.status(409).json({
          success: false,
          error: conflictError(restoreError, {
            tableNumber: entry.table_number,
            seatNumber: entry.seat_number,
            playerName: entry.player_name,
            action: 'Elimination Undo'
          })
        });
      }
      throw restoreError;
    }
    if (!restored) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_RESTORED', message: 'Entry Was Already Restored By Another Client' }
      });
    }

    // eliminate.js clears table_number/seat_number on a bust, so a restored
    // player comes back with no seat and would be invisible on the floor map
    // and in table counts. Put them back in an open seat.
    let seatAssignment = null;
    if (!restored.table_number || !restored.seat_number) {
      try {
        // Atomic claim so the restored player cannot be dropped into a seat
        // another request is taking at the same moment.
        const seat = await reclaimChair(entry.metadata?.seat_at_bust, tournamentId, entryId)
          || await claimOpenSeat(getSupabase(), tournamentId, entryId, 'active');
        if (seat) {
          seatAssignment = seat;
          restored.table_number = seat.table_number;
          restored.seat_number = seat.seat_number;
          // Back in the chair they busted from, they are where the dealer last
          // saw them. In any other chair they are an arrival.
          const from = entry.metadata?.seat_at_bust;
          if (Number(from?.table) !== seat.table_number || Number(from?.seat) !== seat.seat_number) {
            const patch = seatMovePatch(
              { status: 'active', table_number: from?.table ?? null, seat_number: from?.seat ?? null, metadata: restored.metadata },
              { table: seat.table_number, seat: seat.seat_number },
              { actor: staff.display_name || staff.name || 'Staff', newChair: true, metadata: { move_reason: 'elimination_undone' } }
            );
            const { data: arrived, error: arrivedErr } = await getSupabase()
              .from('commander_tournament_entries')
              .update({ status: patch.status, metadata: patch.metadata })
              .eq('id', entryId)
              .eq('tournament_id', tournamentId)
              .eq('table_number', seat.table_number)
              .eq('seat_number', seat.seat_number)
              .select()
              .maybeSingle();
            if (arrivedErr) console.error('[restore.js] arrival not marked:', arrivedErr.message || arrivedErr);
            if (arrived) Object.assign(restored, arrived);
            if (from?.table != null) {
              await rerouteOpenServiceRequestsOnSeatMove(getSupabase(), {
                venueId: tournament.venue_id,
                moves: [{
                  fromTableNumber: from.table,
                  fromSeatNumber: from.seat ?? null,
                  toTableNumber: seat.table_number,
                  toSeatNumber: seat.seat_number,
                  playerId: entry.player_id || null,
                  playerName: entry.player_name || null,
                }],
                reason: 'tournament_restore_entry',
              });
            }
          }
        }
      } catch (seatErr) {
        console.warn('[restore.js] Re-seat failed (entry restored without a seat):', seatErr.message);
      }
    }

    notifySeatTables({
      venueId: tournament.venue_id,
      tournamentId,
      tables: [restored.table_number],
      reason: 'elimination_undone',
    });

    // Claw back the bounty that the eliminator collected for this bust.
    //
    // 2026-08-21, two fixes:
    //  1. This matched the eliminator on player_id, but eliminate.js writes an
    //     ENTRY id into eliminated_by (the claim RPC takes p_eliminated_by =
    //     the eliminator's entry_id and the bounty award looks it up with
    //     .eq('id', ...)). Matching on player_id therefore found nobody and
    //     NO bounty was ever clawed back on an undo. Resolved by entry id
    //     first, with a player_id fallback for any historic row.
    //  2. Only the knockout COUNT was reversed. The cash and, in a PKO, the
    //     half-head added to the eliminator's own bounty stayed with them, so
    //     an undo left money in the system that nobody had won.
    //     reverseKnockoutBounty puts all three back.
    let bountyReversed = false;
    let bountyReversal = null;
    if (entry.eliminated_by) {
      let eliminatorEntryId = null;
      const { data: byEntryId, error: byEntryIdErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id')
        .eq('tournament_id', tournamentId)
        .eq('id', entry.eliminated_by)
        .maybeSingle();
      if (byEntryIdErr) {
        console.error('[restore.js] Eliminator lookup by entry id error:', byEntryIdErr.message || byEntryIdErr);
      }
      if (byEntryId) {
        eliminatorEntryId = byEntryId.id;
      } else {
        const { data: byPlayerId, error: byPlayerIdErr } = await getSupabase()
          .from('commander_tournament_entries')
          .select('id')
          .eq('tournament_id', tournamentId)
          .eq('player_id', entry.eliminated_by)
          // Still-in-the-event statuses. 'bagged' included: the eliminator may
          // have bagged since taking the bounty, and their bounty still has to
          // be clawed back when the bust is undone.
          .in('status', ['seated', 'active', 'registered', 'bagged'])
          .maybeSingle();
        if (byPlayerIdErr) {
          console.error('[restore.js] Eliminator lookup by player id error:', byPlayerIdErr.message || byPlayerIdErr);
        }
        eliminatorEntryId = byPlayerId?.id || null;
      }

      try {
        bountyReversal = await reverseKnockoutBounty(getSupabase(), {
          tournament,
          tournamentId,
          restoredEntry: restored || entry,
          eliminatorEntryId
        });
        bountyReversed = !!bountyReversal?.reversed;
        // An event that pays no bounties still counts knockouts (eliminate.js), so
        // an undone bust takes its count back. A mystery knockout is counted by the
        // pick itself, and the database refuses to undo a picked one.
        const isMystery = String(tournament.tournament_type || '').trim().toLowerCase() === 'mystery_bounty';
        if (!bountyReversal && !isMystery && !hasBounties(tournament) && eliminatorEntryId) {
          await adjustKnockoutCount(getSupabase(), { entryId: eliminatorEntryId, tournamentId, delta: -1 });
        }
      } catch (bountyErr) {
        // The restore itself already stands; a failed claw-back is reported,
        // never allowed to undo the undo.
        console.warn('[restore.js] Bounty claw-back failed:', bountyErr?.message || bountyErr);
      }
    }

    await logAction({ action: 'restore_entry', category: 'tournament' }, {
      venueId: tournament.venue_id,
      staffId: staff.id,
      targetId: entryId,
      targetType: 'commander_tournament_entries',
      targetName: entry.player_name || 'Player',
      metadata: {
        tournament_id: tournamentId,
        previous_status: entry.status,
        previous_finish_position: entry.finish_position,
        bounty_reversed: bountyReversed,
        forced: force
      },
      req
    });

    // ── Retract the auto-story ────────────────────────────────────────────
    // eliminate.js publishes "IN THE MONEY! Finished 5th In X, $Y" (or "I WON
    // X!") to the player's public feed. Undoing the bust used to leave it
    // there forever, because the row carried no reference to the tournament.
    // It now carries link_url, so it can be found and removed. Only on a
    // forced undo - that is the case where the result is being retracted.
    let storyRetracted = 0;
    if (force && entry.player_id) {
      try {
        const { data: removed, error: removedErr } = await getSupabase()
          .from('social_stories')
          .delete()
          .eq('author_id', entry.player_id)
          .eq('link_url', `/commander/tournaments/${tournamentId}/public`)
          .select('id');
        if (removedErr) {
          console.error('[restore] story retraction query error:', removedErr.message || removedErr);
        } else {
          storyRetracted = (removed || []).length;
        }
      } catch (storyErr) {
        // Never fail an undo over a social post.
        console.warn('[restore] story retraction failed:', storyErr?.message || storyErr);
      }
    }

    // ── Did this bust already pull an alternate into the field? ───────────
    // The Director can seat an alternate in the freed chair, and promote.js
    // then stamps promoted_for_entry. Restoring
    // the busted player WITHOUT noticing that grows the field by one, and
    // commander_claim_finish_position derives every subsequent place from the
    // field count - so the finishing order silently shifts.
    //
    // This deliberately REPORTS rather than demotes. The alternate has been
    // sitting and playing hands; pulling them back out is a floor decision
    // about two real people, not something an undo endpoint should choose on
    // its own. Naming them is what lets the TD make it.
    let replacedBy = null;
    try {
      const { data: promoted, error: promotedErr } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, player_name, table_number, seat_number, metadata')
        .eq('tournament_id', tournamentId)
        .contains('metadata', { promoted_for_entry: entryId })
        .limit(1);
      if (promotedErr) {
        console.error('[restore] promoted-alternate query error:', promotedErr.message || promotedErr);
      }
      const p = (promoted || [])[0];
      if (p) {
        replacedBy = {
          entry_id: p.id,
          player_name: p.player_name,
          table_number: p.table_number,
          seat_number: p.seat_number
        };
      }
    } catch (promErr) {
      console.warn('[restore] promoted-alternate lookup failed:', promErr?.message || promErr);
    }

    const baseMessage = seatAssignment
      ? `Elimination Undone. Player Is Back In At Table ${seatAssignment.table_number}, Seat ${seatAssignment.seat_number}.`
      : 'Elimination Undone. Player Is Back In The Field. Assign A Seat Manually.';

    return res.status(200).json({
      success: true,
      data: {
        entry: restored,
        bounty_reversed: bountyReversed,
        bounty_reversal: bountyReversal || undefined,
        seat_assignment: seatAssignment || undefined,
        story_retracted: storyRetracted,
        replaced_by: replacedBy || undefined,
        message: replacedBy
          ? `${baseMessage} NOTE: ${replacedBy.player_name || 'An Alternate'} Was Seated From The Alternate List When This Player Busted. The Field Is Now One Larger Than Before. Decide Which Of Them Keeps The Seat.`
          : baseMessage
      }
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[App] Handled exception:', _e?.message || _e); }
    console.warn('[restore.js] Error:', err);
    if (!res.headersSent) {
      if (isUniqueViolation(err)) {
        return res.status(409).json({ success: false, error: conflictError(err, { action: 'Elimination Undo' }) });
      }
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Restore Entry' }
      });
    }
  }
}
