/**
 * Dealer Seat Player API
 * POST /api/commander/dealer/seat
 *
 * Seats a scanned member at a specific table/seat.
 * Staff-session / PIN-gated ONLY (`allowDevice: false`); paired table tablets
 * use POST /api/commander/dealer/player-scan-in instead.
 *
 * - Tournament tables: delegates to tournament seating/verification without deducting
 *   cash card time or creating a commander_table_sessions row.
 * - Cash tables: respects venue_type (Texas requires card time balance; Charity/Home
 *   skip time deduction), checks occupancy across commander_table_sessions,
 *   commander_table_seats, and commander_seats, mirrors seat state, clears matching
 *   commander_waitlist entries, and broadcasts Realtime table_sync.
 *
 * Body: { member_id, table_number, seat_number }
 */
import { recordMemberVisit } from '../../../src/lib/commander/recordMemberVisit';
import { loadTableVenuePolicy, tableMembershipFields, tablePolicyErrorResponse } from '../../../src/lib/commander/tableVenuePolicy';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { occupyGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { ensureActivePlayerSession } from '../../../src/lib/commander/resolveMemberUserId';
import { checkMemberScanEligibility } from '../../../src/lib/commander/memberQrLookup';
import { isUniqueViolation } from '../../../src/lib/commander/dbErrors';
import {
  resolveTableTabletCaller,
  isTournamentTableRow,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import {
  seatOrVerifyTournamentMember,
  fetchOccupiedCashSeats,
  clearMatchingWaitlist,
} from './player-scan-in';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealer/seat');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF ONLY - requires valid signed staff session (paired tablets use /api/commander/dealer/player-scan-in)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: false });
    if (!caller.ok) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const { member_id, table_number, seat_number } = body;

    if (!member_id || !table_number || !seat_number) {
      return res.status(400).json({ success: false, error: 'Member ID, Table Number, And Seat Number Are Required' });
    }

    const tableNum = parseInt(table_number, 10);
    const seatNum = parseInt(seat_number, 10);
    if (!Number.isInteger(tableNum) || tableNum < 1 || !Number.isInteger(seatNum) || seatNum < 1) {
      return res.status(400).json({ success: false, error: 'Valid Table Number And Seat Number Are Required' });
    }

    try {
      // Get member details
      const { data: member, error: memberError } = await supabase
        .from('commander_members')
        .select('*')
        .eq('id', member_id)
        .maybeSingle();

      if (memberError) throw memberError;
      if (!member) {
        return res.status(404).json({ success: false, error: 'Member Not Found' });
      }

      // Fail-closed venue isolation before any checks or balance claims
      if (denyCrossVenue(res, { venue_id: caller.venueId }, member, 'Member')) return;

      const playerName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';

      // Verify table belongs to this venue and seat is in range
      const { data: tableRow, error: tableErr } = await supabase
        .from('commander_tables')
        .select('id, venue_id, max_seats, mode, table_purpose, tournament_id')
        .eq('venue_id', member.venue_id)
        .eq('table_number', tableNum)
        .maybeSingle();
      if (tableErr) throw tableErr;
      if (!tableRow) {
        return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
      }
      if (tableRow.max_seats && seatNum > tableRow.max_seats) {
        return res.status(400).json({ success: false, error: `Seat Must Be Between 1 And ${tableRow.max_seats}` });
      }

      // Fail-closed compliance gate: banned, suspended, note-tag & DB self-exclusion
      const policy = isTournamentTableRow(tableRow) ? null : await loadTableVenuePolicy(supabase, member.venue_id);
      const elig = await checkMemberScanEligibility(supabase, {
        member,
        venueId: member.venue_id,
        membershipRequired: policy?.membership_required !== false,
      });
      if (!elig.ok) {
        return res.status(elig.status).json({
          success: false,
          code: elig.code,
          error: elig.error,
        });
      }

      // Tournament tables: delegate cleanly without deducting cash card time or writing cash sessions
      if (isTournamentTableRow(tableRow)) {
        return await seatOrVerifyTournamentMember(supabase, res, {
          caller,
          tableRow,
          tableNum,
          requestedSeat: seatNum,
          member,
          playerName,
          resolvedVenueId: member.venue_id,
          method: 'dealer_seat',
        });
      }

      // Club admission requires a valid membership before any time is claimed.
      const membership = tableMembershipFields(member, policy);
      if (policy.membership_required && membership.membership_valid !== true) {
        return res.status(400).json({ success: false, error: 'Membership Is Not Active Or Has Expired' });
      }
      const venueType = policy.venue_type;
      const isTimeBilled = policy.cash_time_billing_required;

      if (isTimeBilled) {
        const availableTime = member.time_balance_minutes || 0;
        if (availableTime <= 0) {
          return res.status(400).json({ success: false, error: 'No Time Remaining On Card. Player Must Add Time First.' });
        }
      }

      // Check if member already has an active session
      const { data: existing, error: existErr } = await supabase
        .from('commander_table_sessions')
        .select('id, table_number, seat_number')
        .eq('venue_id', member.venue_id)
        .eq('member_id', member_id)
        .in('status', ['active', 'paused', 'meal_break'])
        .limit(1);
      if (existErr) throw existErr;

      if (existing?.length > 0) {
        return res.status(400).json({
          success: false,
          error: `Player Already Seated At Table ${existing[0].table_number} Seat ${existing[0].seat_number}`,
        });
      }

      // Check if seat is already occupied across ALL THREE cash seat stores
      const occupiedSeats = await fetchOccupiedCashSeats(supabase, {
        venueId: member.venue_id,
        tableId: tableRow.id,
        tableNumber: tableNum,
      });

      if (occupiedSeats.has(seatNum)) {
        return res.status(409).json({
          success: false,
          code: 'SEAT_OCCUPIED',
          error: `Seat ${seatNum} Already Occupied By ${occupiedSeats.get(seatNum)}`,
        });
      }

      let timeToAllocate = 0;
      if (isTimeBilled) {
        const { data: claimedMinutes, error: claimError } = await supabase
          .rpc('commander_claim_member_time_minutes', { p_member_id: member.id });

        if (claimError) {
          console.warn('Time claim error:', claimError);
          return res.status(500).json({ success: false, error: 'Failed To Reserve Time From Card' });
        }
        if (!claimedMinutes || claimedMinutes <= 0) {
          return res.status(400).json({ success: false, error: 'No Time Remaining On Card. Player Must Add Time First.' });
        }
        timeToAllocate = claimedMinutes;
      }

      const nowIso = new Date().toISOString();

      // Create active session
      const { data: session, error: sessionError } = await supabase
        .from('commander_table_sessions')
        .insert({
          venue_id: member.venue_id,
          member_id: member.id,
          player_name: playerName,
          table_number: tableNum,
          seat_number: seatNum,
          time_allocated_minutes: timeToAllocate,
          time_added_minutes: 0,
          membership_tier: member.membership_tier,
          member_number: member.member_number,
          status: 'active',
          started_at: nowIso,
        })
        .select()
        .maybeSingle();

      if (sessionError) {
        if (timeToAllocate > 0) {
          const { error: rollbackError } = await supabase
            .rpc('commander_adjust_member_balances', {
              p_member_id: member.id,
              p_comp_delta: 0,
              p_time_delta: timeToAllocate,
              p_earned_delta: 0,
              p_redeemed_delta: 0,
            });
          if (rollbackError) {
            console.error('[dealer/seat] CRITICAL: session insert failed AND the claimed minutes could not be returned:', {
              member_id: member.id,
              claimed_minutes: timeToAllocate,
              error: rollbackError.message || rollbackError,
            });
          }
        }
        if (isUniqueViolation(sessionError)) {
          return res.status(409).json({
            success: false,
            code: 'SEAT_OCCUPIED',
            error: `Seat ${seatNum} Is Already Occupied`,
          });
        }
        throw sessionError;
      }

      // Visit tracking
      try {
        await recordMemberVisit(supabase, member, nowIso);
      } catch (error) {
        // The seat/session already committed. Surface the tracking failure
        // through the existing recorder without inviting a second seat write.
        noteWrite({ error }, 'dealer:record_member_visit', { venueId: member.venue_id });
      }

      // Update table seat status & mirror game seat
      noteWrite(await supabase
        .from('commander_table_seats')
        .upsert(
          {
            venue_id: member.venue_id,
            table_number: tableNum,
            seat_number: seatNum,
            status: 'occupied',
            player_name: playerName,
            member_id: member.id,
            seated_at: nowIso,
          },
          { onConflict: 'venue_id,table_number,seat_number' }
        ), 'dealer/seat:commander_table_seats.upsert');
      noteWrite(await occupyGameSeatForTableSeat(supabase, {
        venueId: member.venue_id,
        tableNumber: tableNum,
        seatNumber: seatNum,
        player: {
          player_id: member.user_id || null,
          player_name: playerName,
        },
      }), 'dealer/seat:commander_seats.occupy', { venueId: member.venue_id });

      if (member.user_id) {
        await ensureActivePlayerSession(supabase, {
          venueId: member.venue_id,
          playerId: member.user_id,
          playerName,
          nowIso: session.started_at || nowIso,
          incrementGames: true,
        });
      }

      const waitlistCleared = await clearMatchingWaitlist(supabase, {
        venueId: member.venue_id,
        member,
        playerName,
        nowIso,
      });

      // Log check-in
      noteWrite(await supabase
        .from('commander_checkins')
        .insert({
          member_id: member.id,
          venue_id: member.venue_id,
          checked_in_at: nowIso,
        }), 'dealer/seat:commander_checkins.insert');

      broadcastTableSync({
        venueId: member.venue_id,
        tableNumber: tableNum,
        reason: 'cash_player_seated',
      });

      return res.status(200).json({
        success: true,
        data: {
          session_id: session.id,
          player_name: session.player_name,
          table_number: session.table_number,
          seat_number: session.seat_number,
          time_allocated_minutes: timeToAllocate,
          time_minutes: timeToAllocate,
          waitlist_cleared: waitlistCleared,
          venue_type: venueType,
          has_time_clock: isTimeBilled,
          ...membership,
          started_at: session.started_at,
        },
      });
    } catch (err) {
      const policyError = tablePolicyErrorResponse(err);
      if (policyError) return res.status(policyError.status).json(policyError.body);
      console.warn('Dealer seat error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed To Seat Player' });
    }
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
