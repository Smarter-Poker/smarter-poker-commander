/**
 * Player Scan-In API - QR self-scan open; member_number fallback is staff-only
 * POST /api/commander/dealer/player-scan-in
 *
 * Combined scan + seat in one call for the tablet.
 * Dual mode:
 *   - Texas clubs: checks membership, checks time_balance, deducts time
 *   - Charity/Home games: just logs player + tracks duration (no time billing)
 *
 * Body: { qr_code, table_number, seat_number?, venue_id? }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveFloorCaller, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { occupyGameSeatForTableSeat, releaseGameSeatForTableSeat } from '../../../src/lib/commander/tableSeatMirror';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { ensureActivePlayerSession } from '../../../src/lib/commander/resolveMemberUserId';
import {
  lookupVenueMemberByScan,
  checkMemberScanEligibility,
} from '../../../src/lib/commander/memberQrLookup';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/player-scan-in');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF session or paired table tablet device credential (strictly locked to its own table & venue)
export default async function handler(req, res) {
  try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          if (!applyRateLimit(req, res, LIMITS.write)) return;
      }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      let caller;
      if (req.headers[DEVICE_CREDENTIAL_HEADER] && !req.headers['x-staff-session']) {
          caller = await resolveFloorCaller(req, getSupabase());
          if (caller.kind !== 'device') {
              const refusal = caller.error
                  || { status: 401, code: 'AUTH_REQUIRED', message: 'Staff Or Paired Tablet Authentication Required' };
              return res.status(refusal.status || 401).json({ success: false, error: refusal });
          }
      } else {
          const staff = await guardStaff(req, res);
          if (!staff) return;
          caller = { kind: 'staff', staff, venue_id: staff.venue_id };
      }

      const scopeActor = caller.kind === 'staff' ? caller.staff : { venue_id: caller.venue_id };
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { qr_code, seat_number, venue_id } = body;
      const moveExisting = body.move_existing === true;
      let { table_number } = body;

      if (caller.kind === 'device' && caller.device?.kind === 'tablet') {
          if (
              table_number !== undefined && table_number !== null && table_number !== ''
              && Number(table_number) !== Number(caller.device.table_number)
          ) {
              return res.status(403).json({
                  success: false,
                  code: 'WRONG_TABLE',
                  error: 'This Tablet Is Paired With A Different Table',
              });
          }
          table_number = caller.device.table_number;
      }

      if (!qr_code || typeof qr_code !== 'string' || !table_number) {
          return res.status(400).json({ success: false, error: 'QR Code And Table Number Are Required' });
      }

      // Fail-closed venue isolation before any DB read/write
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : caller.venue_id;
      if (denyCrossVenue(res, scopeActor, { venue_id: resolvedVenueId }, 'Player Scan-In')) return;

      const tableNum = parseInt(table_number, 10);
      if (!Number.isInteger(tableNum) || tableNum < 1) {
          return res.status(400).json({ success: false, error: 'Table Number Must Be A Positive Integer' });
      }

      try {
          // ── 1. Authoritative case-insensitive, venue-scoped QR / member_number lookup + cross-club guard ──
          const lookup = await lookupVenueMemberByScan(getSupabase(), {
              venueId: resolvedVenueId,
              rawInput: qr_code,
              detectOtherClubQr: true,
          });
          if (!lookup.ok) {
              return res.status(lookup.status).json({
                  success: false,
                  ...(lookup.code ? { code: lookup.code } : {}),
                  error: lookup.status === 404 ? 'Member Not Found. QR Code Not Recognized.' : lookup.error,
              });
          }
          const member = lookup.member;
          if (denyCrossVenue(res, scopeActor, member, 'Member')) return;

          // ── 1b. Fail-closed compliance gate (UNCONDITIONAL on ALL venue types & table modes) ──
          const elig = await checkMemberScanEligibility(getSupabase(), {
              member,
              venueId: resolvedVenueId,
          });
          if (!elig.ok) {
              return res.status(elig.status).json({
                  success: false,
                  code: elig.code,
                  error: elig.error,
                  member_name: `${member.first_name || ''} ${member.last_name || ''}`.trim(),
              });
          }

          // ── 2. Verify table belongs to caller venue & load venue settings ──
          const { data: tableRow, error: tableErr } = await getSupabase()
              .from('commander_tables')
              .select('id, venue_id, max_seats, mode, table_purpose')
              .eq('table_number', tableNum)
              .eq('venue_id', resolvedVenueId)
              .maybeSingle();
          if (tableErr) throw tableErr;
          if (!tableRow) {
              return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
          }
          if (denyCrossVenue(res, scopeActor, tableRow, 'Table')) return;

          let venueType = 'texas'; // default
          const { data: settings, error: settingsErr } = await getSupabase()
              .from('commander_venue_settings')
              .select('venue_type, time_billing_rate')
              .eq('venue_id', resolvedVenueId)
              .maybeSingle();
          if (settingsErr) throw settingsErr;

          if (settings?.venue_type) {
              venueType = settings.venue_type;
          }

          const isTimeBilledVenue = venueType === 'texas';
          const isTournamentTable = tableRow.mode === 'tournament' || tableRow.table_purpose === 'tournament';

          // Final billing decision: time-billed only if venue is texas AND table is NOT tournament
          const isTimeBilled = isTimeBilledVenue && !isTournamentTable;

          // ── 3. Check membership (Texas mode only, NEVER for tournaments) ──
          if (isTimeBilled) {
              const membershipActive =
                  member.membership_status !== 'suspended' &&
                  member.membership_status !== 'banned' &&
                  member.membership_status !== 'expired' &&
                  member.membership_status !== 'inactive';

              const isExpiredByDate = member.membership_expires &&
                  new Date(member.membership_expires) < new Date();

              if (!membershipActive || isExpiredByDate) {
                  return res.status(400).json({
                      success: false,
                      error: 'Membership Is Not Active Or Has Expired.',
                      member_name: `${member.first_name} ${member.last_name}`.trim()
                  });
              }

              // Check time balance
              const timeBalance = member.time_balance_minutes || 0;
              if (timeBalance <= 0) {
                  return res.status(400).json({
                      success: false,
                      error: 'No Time Remaining. Player Must Purchase Time First.',
                      error_code: 'NO_TIME',
                      member_name: `${member.first_name} ${member.last_name}`.trim(),
                      member_id: member.id
                  });
              }
          }

          // ── 4. Check if already seated (supports optional 1-tap table-to-table transfer via move_existing: true) ──
          let existingSession = null;
          const { data: existing, error: existingErr } = await getSupabase()
              .from('commander_table_sessions')
              .select('id, venue_id, table_number, seat_number, time_allocated_minutes, started_at')
              .eq('member_id', member.id)
              .in('status', ['active', 'paused', 'meal_break'])
              .limit(1);
          if (existingErr) {
              console.error('[dealer/player-scan-in] existing session check failed:', existingErr.message || existingErr);
              return res.status(500).json({ success: false, error: 'Failed To Check Existing Session' });
          }

          if (existing?.length > 0) {
              existingSession = existing[0];
              if (denyCrossVenue(res, scopeActor, existingSession, 'Existing Session')) return;
              if (!moveExisting) {
                  return res.status(400).json({
                      success: false,
                      error: `Already Seated At Table ${existingSession.table_number} Seat ${existingSession.seat_number}`,
                      error_code: 'ALREADY_SEATED',
                      member_name: `${member.first_name || ''} ${member.last_name || ''}`.trim(),
                      member_id: member.id,
                      photo_url: member.photo_url || null,
                      current_session_id: existingSession.id,
                      current_table_number: existingSession.table_number,
                      current_seat_number: existingSession.seat_number,
                      same_table: Number(existingSession.table_number) === tableNum,
                  });
              }
          }

          // ── 5. Determine seat number (strictly venue-scoped) ──
          const maxSeats = tableRow.max_seats || 9;
          let seatNum = seat_number ? parseInt(seat_number, 10) : null;

          if (!seatNum) {
              // Auto-assign: find first available seat at this venue's table
              const { data: activeSessions, error: occErr } = await getSupabase()
                  .from('commander_table_sessions')
                  .select('seat_number')
                  .eq('venue_id', resolvedVenueId)
                  .eq('table_number', tableNum)
                  .in('status', ['active', 'paused', 'meal_break']);
              if (occErr) throw occErr;
              const occupiedSeats = (activeSessions || []).map(s => s.seat_number);

              // Find first open seat
              for (let s = 1; s <= maxSeats; s++) {
                  if (!occupiedSeats.includes(s)) {
                      seatNum = s;
                      break;
                  }
              }

              if (!seatNum) {
                  return res.status(400).json({ success: false, error: 'Table Is Full - No Seats Available.' });
              }
          } else {
              if (!Number.isInteger(seatNum) || seatNum < 1 || seatNum > maxSeats) {
                  return res.status(400).json({ success: false, error: `Seat Must Be Between 1 And ${maxSeats}` });
              }
              // Check if requested seat is occupied at THIS venue
              const { data: seatTaken, error: seatErr } = await getSupabase()
                  .from('commander_table_sessions')
                  .select('id, player_name')
                  .eq('venue_id', resolvedVenueId)
                  .eq('table_number', tableNum)
                  .eq('seat_number', seatNum)
                  .in('status', ['active', 'paused', 'meal_break'])
                  .limit(1);
              if (seatErr) throw seatErr;

              if (seatTaken?.length > 0 && (!existingSession || seatTaken[0].id !== existingSession.id)) {
                  return res.status(400).json({
                      success: false,
                      error: `Seat ${seatNum} Is Occupied By ${seatTaken[0].player_name}`
                  });
              }
          }

          // ── 5b. 1-Tap Table-to-Table Move / Seat Change (preserves active time session) ──
          if (existingSession && moveExisting) {
              const fromTable = existingSession.table_number;
              const fromSeat = existingSession.seat_number;
              const { data: movedSession, error: moveErr } = await getSupabase()
                  .from('commander_table_sessions')
                  .update({
                      table_number: tableNum,
                      seat_number: seatNum,
                  })
                  .eq('id', existingSession.id)
                  .eq('venue_id', resolvedVenueId)
                  .select('id, player_name, member_id, table_number, seat_number, time_allocated_minutes, started_at')
                  .maybeSingle();
              if (moveErr) throw moveErr;
              if (!movedSession) {
                  return res.status(409).json({ success: false, error: 'Existing Session Could Not Be Moved' });
              }

              // Sync seat mirrors atomically: release old seat & occupy new seat (prevents ghost occupancy)
              const movedPlayerName = movedSession.player_name || `${member.first_name || ''} ${member.last_name || ''}`.trim();
              try {
                  noteWrite(await releaseGameSeatForTableSeat(getSupabase(), {
                      venueId: resolvedVenueId,
                      tableNumber: fromTable,
                      seatNumber: fromSeat,
                  }), 'dealer/player-scan-in:move:commander_seats.release', { venueId: resolvedVenueId });
                  noteWrite(await getSupabase()
                      .from('commander_table_seats')
                      .update({ status: 'empty', player_name: null, member_id: null, seated_at: null })
                      .eq('venue_id', resolvedVenueId)
                      .eq('table_number', fromTable)
                      .eq('seat_number', fromSeat), 'dealer/player-scan-in:move:commander_table_seats.release');
                  noteWrite(await getSupabase()
                      .from('commander_table_seats')
                      .upsert({
                          venue_id: resolvedVenueId,
                          table_number: tableNum,
                          seat_number: seatNum,
                          status: 'occupied',
                          player_name: movedPlayerName,
                          member_id: member.id,
                          seated_at: new Date().toISOString(),
                      }, { onConflict: 'venue_id,table_number,seat_number' }), 'dealer/player-scan-in:move:commander_table_seats.occupy');
                  noteWrite(await occupyGameSeatForTableSeat(getSupabase(), {
                      venueId: resolvedVenueId,
                      tableNumber: tableNum,
                      seatNumber: seatNum,
                      player: {
                          player_id: member.user_id || null,
                          player_name: movedPlayerName,
                      },
                  }), 'dealer/player-scan-in:move:commander_seats.occupy', { venueId: resolvedVenueId });
              } catch (seatSyncErr) {
                  console.warn('[dealer/player-scan-in] move seat mirror sync error:', seatSyncErr?.message || seatSyncErr);
              }

              return res.status(200).json({
                  success: true,
                  data: {
                      moved: true,
                      from_table: fromTable,
                      from_seat: fromSeat,
                      session_id: movedSession.id,
                      player_name: movedPlayerName,
                      member_id: member.id,
                      table_number: movedSession.table_number,
                      seat_number: movedSession.seat_number,
                      time_allocated_minutes: movedSession.time_allocated_minutes || 0,
                      venue_type: venueType,
                      membership_tier: member.membership_tier || null,
                      photo_url: member.photo_url || null,
                      started_at: movedSession.started_at || null,
                  },
              });
          }

          // ── 6. Create session ──
          const playerName = `${member.first_name} ${member.last_name}`.trim();
          // Tournament tables: allocate 0 time (no clock). Cash: allocate full balance.
          //
          // 2026-07-28 audit fix: this read member.time_balance_minutes - fetched
          // several statements earlier - allocated it onto the new session, and
          // then in a separate write set the balance to 0. Two concurrent
          // scan-ins for the same member both read the same balance, both
          // created a session carrying the full balance, and both zeroed it, so
          // the player got the minutes twice for one payment.
          // commander_claim_member_time_minutes locks the member row, reads the
          // balance and zeroes it in one transaction, returning exactly what it
          // took, so a block of minutes can only be claimed once.
          let timeToAllocate = 0;
          if (isTimeBilled) {
              const { data: claimedMinutes, error: claimError } = await getSupabase()
                  .rpc('commander_claim_member_time_minutes', { p_member_id: member.id });

              if (claimError) {
                  console.warn('Time claim error:', claimError);
                  return res.status(500).json({ success: false, error: 'Failed To Reserve Time From Card' });
              }
              if (!claimedMinutes || claimedMinutes <= 0) {
                  // Another request claimed the balance since the check above.
                  return res.status(400).json({
                      success: false,
                      error: 'No Time Remaining. Player Must Purchase Time First.',
                      error_code: 'NO_TIME',
                      member_name: playerName,
                      member_id: member.id
                  });
              }
              timeToAllocate = claimedMinutes;
          }

          const { data: session, error: sessionError } = await getSupabase()
              .from('commander_table_sessions')
              .insert({
                  venue_id: resolvedVenueId,
                  member_id: member.id,
                  player_name: playerName,
                  table_number: tableNum,
                  seat_number: seatNum,
                  time_allocated_minutes: timeToAllocate,
                  time_added_minutes: 0,
                  membership_tier: member.membership_tier || 'standard',
                  member_number: member.member_number,
                  status: 'active',
                  started_at: new Date().toISOString()
              })
              .select()
              .maybeSingle();

          if (sessionError) {
              // The minutes are already off the card. Put them back rather than
              // leaving the player short for a session that does not exist.
              if (timeToAllocate > 0) {
                  const { error: rollbackError } = await getSupabase()
                      .rpc('commander_adjust_member_balances', {
                          p_member_id: member.id,
                          p_comp_delta: 0,
                          p_time_delta: timeToAllocate,
                          p_earned_delta: 0,
                          p_redeemed_delta: 0
                      });
                  if (rollbackError) {
                      console.error('[dealer/player-scan-in] CRITICAL: session insert failed AND the claimed minutes could not be returned:', {
                          member_id: member.id,
                          claimed_minutes: timeToAllocate,
                          error: rollbackError.message || rollbackError
                      });
                  }
              }
              throw sessionError;
          }

          // ── 7. Visit tracking ──
          // The time deduction that used to live in this update is now done
          // atomically by commander_claim_member_time_minutes above (and only
          // for time-billed tables - tournaments still deduct nothing). These
          // columns are not money and are left as a plain update.
          noteWrite(await getSupabase()
              .from('commander_members')
              .update({
                  last_visit: new Date().toISOString(),
                  total_visits: (member.total_visits || 0) + 1,
                  updated_at: new Date().toISOString()
              })
              .eq('id', member.id), 'dealer/player-scan-in:commander_members.update');

          // ── 8. Update table seat status ──
          try {
              noteWrite(await getSupabase()
                  .from('commander_table_seats')
                  .upsert({
                      venue_id: resolvedVenueId,
                      table_number: tableNum,
                      seat_number: seatNum,
                      status: 'occupied',
                      player_name: playerName,
                      member_id: member.id,
                      seated_at: new Date().toISOString()
                  }, { onConflict: 'venue_id,table_number,seat_number' }), 'dealer/player-scan-in:commander_table_seats.upsert');
              noteWrite(await occupyGameSeatForTableSeat(getSupabase(), {
                  venueId: resolvedVenueId,
                  tableNumber: tableNum,
                  seatNumber: seatNum,
                  player: {
                      player_id: member.user_id || null,
                      player_name: playerName,
                  },
              }), 'dealer/player-scan-in:commander_seats.occupy', { venueId: resolvedVenueId });
              if (member.user_id) {
                  await ensureActivePlayerSession(getSupabase(), {
                      venueId: resolvedVenueId,
                      playerId: member.user_id,
                      playerName,
                      nowIso: session.started_at || new Date().toISOString(),
                      incrementGames: true,
                  });
              }
          } catch (e) {
              console.warn('Seat upsert failed (non-fatal):', e.message);
          }

          // ── 9. Log check-in ──
          try {
              noteWrite(await getSupabase()
                  .from('commander_checkins')
                  .insert({
                      member_id: member.id,
                      venue_id: resolvedVenueId,
                      checked_in_at: new Date().toISOString()
                  }), 'dealer/player-scan-in:commander_checkins.insert');
          } catch (e) {
              console.warn('Check-in log failed (non-fatal):', e.message);
          }

          return res.status(200).json({
              success: true,
              data: {
                  session_id: session.id,
                  player_name: playerName,
                  member_id: member.id,
                  table_number: tableNum,
                  seat_number: seatNum,
                  time_allocated_minutes: timeToAllocate,
                  venue_type: venueType,
                  membership_tier: member.membership_tier || 'standard',
                  photo_url: member.photo_url || null,
                  started_at: session.started_at
              }
          });
      } catch (err) {
          console.warn('Player scan-in error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
