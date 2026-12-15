/**
 * Dealer Scan-In & One-Tap Badge Push-In API
 * POST: Scan dealer badge QR code to push in on a table/game, automatically
 *       clock out the outgoing dealer rotation (recording duration), start the
 *       incoming dealer rotation, broadcast table_sync, and return a zero-PII
 *       table handoff summary.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { LIVE_SEAT_STATUSES } from '../../../src/lib/commander/tournamentSeating';
import {
  parseScanPayload,
  assertCardMatchesVenue,
  escapeIlikeExact,
  lookupVenueMemberByScan,
} from '../../../src/lib/commander/memberQrLookup';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
  isTournamentTableRow,
  extractEntryVerificationFields,
} from '../../../src/lib/commander/tableTabletAuth';

const SEAT_HOLD_TAG_RE = /\[SEAT_HOLD:T(\d+)(?::S(\d+))?\]/i;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tables/dealer-scan');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: a staff session or a paired device credential; the room is the caller's room.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }


      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // Accept signed staff session OR table-locked paired device credential
      // (falling back cleanly to valid device credential even when a stale x-staff-session header is present).
      const caller = await resolveTableTabletCaller(req, res, getSupabase(), { allowDevice: true });
      if (!caller.ok) return;

      try {
          const { venue_id: bodyVenueId, qr_code, game_id } = req.body || {};
          let { table_number } = req.body || {};
          const venue_id = caller.venueId;
          // A request that names another room is refused, not silently re-pointed.
          if (bodyVenueId !== undefined && bodyVenueId !== null && bodyVenueId !== ''
              && denyCrossVenue(res, { venue_id }, { venue_id: bodyVenueId }, 'Table')) return;
          if (!qr_code || typeof qr_code !== 'string') {
              return res.status(400).json({ success: false, error: 'QR Code Is Required' });
          }
          const lookupCode = parseScanPayload(qr_code);
          if (!lookupCode || lookupCode.length > 128) {
              return res.status(400).json({ success: false, error: 'Invalid QR Code Format' });
          }
          const otherClub = assertCardMatchesVenue(lookupCode, venue_id);
          if (otherClub) {
              return res.status(403).json({ success: false, code: otherClub.code, error: otherClub.error });
          }
          const exactPattern = escapeIlikeExact(lookupCode);
          if (caller.access === 'device') {
              if (game_id) {
                  return res.status(403).json({
                      success: false,
                      error: { code: 'TABLE_MISMATCH', message: 'This Tablet Is Paired With A Different Table' }
                  });
              }
              if (table_number !== undefined && table_number !== null && table_number !== '') {
                  if (denyWrongDeviceTable(res, caller, Number(table_number))) return;
              }
              table_number = caller.tableNumber;
          }

          // Look up dealer by QR code (exact index hit first, then case-insensitive fallback, strictly scoped to venue_id)
          let { data: staffList, error: staffListErr } = await getSupabase()
              .from('commander_staff')
              .select('id, user_id, display_name, role, venue_id')
              .eq('qr_code', lookupCode)
              .eq('venue_id', venue_id)
              .eq('is_active', true)
              .limit(1);
          if (staffListErr) throw staffListErr;

          let staff = staffList?.[0];

          if (!staff) {
              const { data: staffCi, error: staffCiErr } = await getSupabase()
                  .from('commander_staff')
                  .select('id, user_id, display_name, role, venue_id')
                  .ilike('qr_code', exactPattern)
                  .eq('venue_id', venue_id)
                  .eq('is_active', true)
                  .limit(1);
              if (staffCiErr) throw staffCiErr;
              staff = staffCi?.[0];
          }

          // Fallback: authoritative member lookup (handles static CMD-, rotating CMDV2.,
          // member_number, CARD_REVOKED, and CARD_OTHER_VENUE cleanly)
          if (!staff) {
              const memberLookup = await lookupVenueMemberByScan(getSupabase(), {
                  venueId: venue_id,
                  rawInput: qr_code,
                  detectOtherClubQr: true,
              });
              if (!memberLookup.ok && (memberLookup.status === 403 || memberLookup.status === 503 || (memberLookup.status === 409 && memberLookup.code === 'CARD_REPLACED'))) {
                  return res.status(memberLookup.status).json({
                      success: false,
                      ...(memberLookup.code ? { code: memberLookup.code } : {}),
                      error: memberLookup.error,
                  });
              }
              const matchedMember = memberLookup.ok ? memberLookup.member : null;
              if (matchedMember) {
                  if (matchedMember.membership_status === 'banned' || matchedMember.membership_status === 'suspended') {
                      return res.status(403).json({
                          success: false,
                          code: matchedMember.membership_status === 'banned' ? 'MEMBER_BANNED' : 'MEMBER_SUSPENDED',
                          error: 'Employee Account Is Suspended Or Banned',
                      });
                  }
                  const { data: linkedStaff, error: linkedStaffErr } = await getSupabase()
                      .from('commander_staff')
                      .select('id, user_id, display_name, role, venue_id')
                      .eq('member_id', matchedMember.id)
                      .eq('venue_id', venue_id)
                      .eq('is_active', true)
                      .limit(1);
                  if (linkedStaffErr) throw linkedStaffErr;
                  staff = linkedStaff?.[0];
              }
          }

          if (!staff) {
              return res.status(404).json({ success: false, error: 'Staff Member Not Found For This QR Code' });
          }

          if (!['dealer', 'dualrate', 'floor', 'manager', 'owner', 'admin'].includes(staff.role)) {
              return res.status(400).json({ success: false, error: `${staff.display_name} Is A ${staff.role}, Not A Dealer` });
          }

          const sb = getSupabase();

          // Find the table and active game to assign dealer to
          let tableRow = null;
          let gameQuery = sb
              .from('commander_games')
              .select('id, table_id, game_type, stakes, status')
              .eq('venue_id', venue_id)
              .in('status', ['waiting', 'running'])
              .limit(100);

          if (game_id) {
              gameQuery = gameQuery.eq('id', game_id);
          } else if (table_number) {
              // commander_games has no table_number - resolve it to a table_id
              const parsedTableNum = parseInt(table_number, 10);
              if (!Number.isInteger(parsedTableNum) || parsedTableNum < 1) {
                  return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
              }
              const { data: fetchedTable, error: tableRowErr } = await sb
                  .from('commander_tables')
                  .select('id, table_number, game_type, stakes, mode, table_purpose, tournament_id')
                  .eq('venue_id', venue_id)
                  .eq('table_number', parsedTableNum)
                  .maybeSingle();
              if (tableRowErr) throw tableRowErr;
              if (!fetchedTable) {
                  return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
              }
              tableRow = fetchedTable;
              gameQuery = gameQuery.eq('table_id', tableRow.id);
          } else {
              return res.status(400).json({ success: false, error: 'Table Number Or Game ID Is Required' });
          }

          const { data: games, error: gamesErr } = await gameQuery.limit(1);
          if (gamesErr) throw gamesErr;
          const game = games?.[0] || null;
          const isTournamentTable = isTournamentTableRow(tableRow);

          if (!game && !isTournamentTable && !tableRow) {
              return res.status(404).json({ success: false, error: 'No Active Game Found At This Table' });
          }

          // Resolve table row / table number if caller passed game_id (before mutating anything)
          let resolvedTableNumber = table_number ? parseInt(table_number, 10) : (tableRow?.table_number ?? null);
          if (!tableRow && game?.table_id) {
              const { data: gameTable, error: gameTableErr } = await sb
                  .from('commander_tables')
                  .select('id, table_number, game_type, stakes, mode, table_purpose, tournament_id')
                  .eq('id', game.table_id)
                  .maybeSingle();
              if (gameTableErr) console.error('[tables/dealer-scan] table number lookup failed:', gameTableErr.message || gameTableErr);
              tableRow = gameTable || null;
              if (resolvedTableNumber == null) resolvedTableNumber = gameTable?.table_number ?? null;
          }

          // Resolve incoming dealer record in commander_dealers BEFORE closing any outgoing rotation
          // or updating commander_games. Never fall back to staff.id (violates FK / corrupts roster).
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const { data: dealerRows, error: dealerRowsErr } = await sb
              .from('commander_dealers')
              .select('id, user_id, name')
              .eq('venue_id', venue_id)
              .eq('is_active', true)
              .limit(200);
          if (dealerRowsErr) {
              console.warn('[tables/dealer-scan] commander_dealers query error:', dealerRowsErr.message || dealerRowsErr);
              return res.status(500).json({ success: false, error: 'Failed To Verify Active Dealer Roster' });
          }
          const dealerList = Array.isArray(dealerRows) ? dealerRows : [];
          const targetName = String(staff.display_name || '').trim().toLowerCase();
          const matchedDealer = dealerList.find((d) => String(d.id) === String(staff.id))
              || (staff.user_id ? dealerList.find((d) => d.user_id && String(d.user_id) === String(staff.user_id)) : null)
              || (targetName ? dealerList.find((d) => String(d.name || '').trim().toLowerCase() === targetName) : null)
              || null;
          if (!matchedDealer?.id) {
              return res.status(422).json({
                  success: false,
                  code: 'DEALER_RECORD_NOT_FOUND',
                  error: 'Dealer Record Not Found In Active Roster For This Staff Badge',
              });
          }

          const resolvedDealerId = matchedDealer.id;
          let outgoingDealerName = null;
          let outgoingDurationMinutes = null;
          let newRotationId = null;
          let downNumber = 1;
          const closedOutgoingRows = [];
          const closedIncomingRows = [];

          const compensateClosedRotations = async () => {
              for (const rot of [...closedOutgoingRows, ...closedIncomingRows]) {
                  try {
                      const { error: compUpdateErr } = await sb
                          .from('commander_dealer_rotations')
                          .update({ ended_at: null, duration_minutes: null })
                          .eq('id', rot.id)
                          .eq('venue_id', venue_id);
                      if (compUpdateErr) {
                          console.warn('[tables/dealer-scan] rotation compensation write warning:', compUpdateErr.message || compUpdateErr);
                      }
                  } catch (compErr) {
                      console.warn('[tables/dealer-scan] rotation compensation warning:', compErr?.message || compErr);
                  }
              }
          };

          // Automatic outgoing dealer clock-out & incoming dealer rotation push-in
          if (resolvedTableNumber != null) {
              let rotationDate = nowIso.slice(0, 10);
              try {
                  const ctx = await fetchVenueBusinessContext(sb, venue_id);
                  rotationDate = businessDateKey(new Date(nowMs), ctx.timeZone, ctx.rolloverHour);
              } catch {
                  // fallback to UTC date key
              }

              // 1. Clock out any active outgoing rotation(s) on this table, recording ended_at + down duration
              const { data: activeOnTable, error: activeOnTableErr } = await sb
                  .from('commander_dealer_rotations')
                  .select('id, dealer_id, dealer_name, started_at')
                  .eq('venue_id', venue_id)
                  .eq('table_number', resolvedTableNumber)
                  .is('ended_at', null)
                  .order('started_at', { ascending: false })
                  .limit(10);
              if (activeOnTableErr) {
                  console.warn('[tables/dealer-scan] active table rotations error:', activeOnTableErr.message || activeOnTableErr);
                  return res.status(500).json({ success: false, error: 'Failed To Load Active Table Rotation' });
              }

              const outgoingRows = Array.isArray(activeOnTable) ? activeOnTable : [];
              // Guard against accidental same-dealer double-scan within 60 seconds
              if (outgoingRows.length === 1) {
                  const onlyActive = outgoingRows[0];
                  const activeStartMs = onlyActive?.started_at ? Date.parse(onlyActive.started_at) : NaN;
                  if (
                      onlyActive?.dealer_id &&
                      String(onlyActive.dealer_id) === String(resolvedDealerId) &&
                      Number.isFinite(activeStartMs) &&
                      (nowMs - activeStartMs) < 60_000
                  ) {
                      return res.status(200).json({
                          success: true,
                          data: {
                              dealer_name: staff.display_name,
                              dealer_role: staff.role,
                              table_number: resolvedTableNumber,
                              game_type: game?.game_type || tableRow?.game_type || null,
                              stakes: game?.stakes || tableRow?.stakes || null,
                              rotation_id: onlyActive.id,
                              started_at: onlyActive.started_at,
                              already_active: true,
                              outgoing_down_minutes: null,
                          },
                      });
                  }
              }
              if (outgoingRows.length > 0) {
                  const primaryOutgoing = outgoingRows[0];
                  outgoingDealerName = primaryOutgoing.dealer_name || null;
                  if (!outgoingDealerName && primaryOutgoing.dealer_id) {
                      const { data: outDealer, error: outDealerErr } = await sb
                          .from('commander_dealers')
                          .select('name')
                          .eq('id', primaryOutgoing.dealer_id)
                          .eq('venue_id', venue_id)
                          .maybeSingle();
                      if (outDealerErr) {
                          console.warn('[tables/dealer-scan] outgoing dealer lookup warning:', outDealerErr.message || outDealerErr);
                      }
                      if (outDealer?.name) outgoingDealerName = outDealer.name;
                  }
                  for (const rot of outgoingRows) {
                      const startMs = rot.started_at ? Date.parse(rot.started_at) : NaN;
                      const durationMin = Number.isFinite(startMs)
                          ? Math.max(0, Math.round((nowMs - startMs) / 60000))
                          : 0;
                      if (rot.id === primaryOutgoing.id) outgoingDurationMinutes = durationMin;
                      const { error: closeErr } = await sb
                          .from('commander_dealer_rotations')
                          .update({ ended_at: nowIso, duration_minutes: durationMin })
                          .eq('id', rot.id)
                          .eq('venue_id', venue_id);
                      if (closeErr) {
                          await compensateClosedRotations();
                          console.warn('[tables/dealer-scan] outgoing rotation close error:', closeErr.message || closeErr);
                          return res.status(500).json({ success: false, error: 'Failed To Close Outgoing Dealer Rotation' });
                      }
                      closedOutgoingRows.push({ id: rot.id, dealer_id: rot.dealer_id || null });
                  }
              }

              // 2. Clock out any open rotation for the incoming dealer on another table
              const { data: activeForIncoming, error: activeForIncomingErr } = await sb
                  .from('commander_dealer_rotations')
                  .select('id, started_at')
                  .eq('venue_id', venue_id)
                  .eq('dealer_id', resolvedDealerId)
                  .is('ended_at', null)
                  .limit(10);
              if (activeForIncomingErr) {
                  await compensateClosedRotations();
                  console.warn('[tables/dealer-scan] incoming open rotations error:', activeForIncomingErr.message || activeForIncomingErr);
                  return res.status(500).json({ success: false, error: 'Failed To Check Incoming Dealer Rotations' });
              }
              for (const prevRot of Array.isArray(activeForIncoming) ? activeForIncoming : []) {
                  const startMs = prevRot.started_at ? Date.parse(prevRot.started_at) : NaN;
                  const durationMin = Number.isFinite(startMs)
                      ? Math.max(0, Math.round((nowMs - startMs) / 60000))
                      : 0;
                  const { error: closeIncomingErr } = await sb
                      .from('commander_dealer_rotations')
                      .update({ ended_at: nowIso, duration_minutes: durationMin })
                      .eq('id', prevRot.id)
                      .eq('venue_id', venue_id);
                  if (closeIncomingErr) {
                      await compensateClosedRotations();
                      console.warn('[tables/dealer-scan] previous incoming rotation close error:', closeIncomingErr.message || closeIncomingErr);
                      return res.status(500).json({ success: false, error: 'Failed To Close Prior Dealer Rotation' });
                  }
                  closedIncomingRows.push({ id: prevRot.id });
              }

              // 3. Insert new active rotation for incoming dealer (NEVER swallow insert errors;
              //    compensate closed rotations on failure so table is never left orphaned).
              const { data: insertedRot, error: insRotErr } = await sb
                  .from('commander_dealer_rotations')
                  .insert({
                      venue_id,
                      dealer_id: resolvedDealerId,
                      dealer_name: staff.display_name,
                      table_id: tableRow?.id || game?.table_id || null,
                      table_number: resolvedTableNumber,
                      game_id: game?.id || null,
                      rotation_date: rotationDate,
                      started_at: nowIso,
                      ended_at: null,
                  })
                  .select('id, started_at')
                  .maybeSingle();
              if (insRotErr) {
                  await compensateClosedRotations();
                  console.warn('[tables/dealer-scan] incoming rotation insert error:', insRotErr.message || insRotErr);
                  const errCode = String(insRotErr.code || '');
                  const statusCode = errCode === '23505' || errCode === '23503' ? 409 : 500;
                  return res.status(statusCode).json({
                      success: false,
                      code: errCode === '23505' ? 'ROTATION_CONFLICT' : errCode === '23503' ? 'DEALER_RECORD_INVALID' : 'ROTATION_INSERT_FAILED',
                      error: statusCode === 409
                          ? 'Dealer Rotation Conflict - Previous Rotation Restored'
                          : 'Failed To Start Dealer Rotation - Previous Rotation Restored',
                  });
              }
              if (insertedRot?.id) {
                  newRotationId = insertedRot.id;
              }

              // 4. Sync commander_dealers.current_status: outgoing -> 'available' (if no other active rotation), incoming -> 'dealing'
              const outgoingDealerIds = [...new Set(
                  closedOutgoingRows
                      .map((r) => r.dealer_id)
                      .filter((id) => id && String(id) !== String(resolvedDealerId))
              )];
              for (const outId of outgoingDealerIds) {
                  try {
                      const { data: stillActive, error: stillErr } = await sb
                          .from('commander_dealer_rotations')
                          .select('id')
                          .eq('venue_id', venue_id)
                          .eq('dealer_id', outId)
                          .is('ended_at', null)
                          .limit(1);
                      if (!stillErr && (!Array.isArray(stillActive) || stillActive.length === 0)) {
                          const { error: availErr } = await sb
                              .from('commander_dealers')
                              .update({ current_status: 'available' })
                              .eq('id', outId)
                              .eq('venue_id', venue_id);
                          if (availErr) {
                              console.warn('[tables/dealer-scan] outgoing dealer status update warning:', availErr.message || availErr);
                          }
                      }
                  } catch (outStErr) {
                      console.warn('[tables/dealer-scan] outgoing dealer status warning:', outStErr?.message || outStErr);
                  }
              }
              try {
                  const { error: dealingErr } = await sb
                      .from('commander_dealers')
                      .update({ current_status: 'dealing' })
                      .eq('id', resolvedDealerId)
                      .eq('venue_id', venue_id);
                  if (dealingErr) {
                      console.warn('[tables/dealer-scan] incoming dealer status update warning:', dealingErr.message || dealingErr);
                  }
              } catch (inStErr) {
                  console.warn('[tables/dealer-scan] incoming dealer status warning:', inStErr?.message || inStErr);
              }

              // 5. Count dealer's downs today for down_number
              try {
                  const { data: todaysDowns, error: todaysDownsErr } = await sb
                      .from('commander_dealer_rotations')
                      .select('id')
                      .eq('venue_id', venue_id)
                      .eq('dealer_id', resolvedDealerId)
                      .eq('rotation_date', rotationDate)
                      .limit(200);
                  if (todaysDownsErr) {
                      console.warn('[tables/dealer-scan] todays downs count warning:', todaysDownsErr.message || todaysDownsErr);
                  }
                  const countToday = Array.isArray(todaysDowns) ? todaysDowns.length : 0;
                  downNumber = Math.max(1, countToday);
              } catch (cntErr) {
                  console.warn('[tables/dealer-scan] todays downs count exception:', cntErr?.message || cntErr);
              }
          }

          // Assign dealer to cash game if one is active
          if (game) {
              const { error: updateError } = await sb
                  .from('commander_games')
                  .update({ dealer_staff_id: staff.id })
                  .eq('id', game.id);

              if (updateError) throw updateError;
          }

          // Compute zero-PII table handoff summary (counts only + outgoing dealer name)
          let mealBreaksCount = 0;
          let pendingVerifyCount = 0;
          let openFloorCallsCount = 0;
          let incomingHoldsCount = 0;

          if (resolvedTableNumber != null) {
              const noData = { data: [] };
              const hasTournament = Boolean(isTournamentTableRow(tableRow) && tableRow?.tournament_id);
              const [
                  mealSessionsRes,
                  tableSeatsRes,
                  tournEntriesRes,
                  floorCallsRes,
                  calledWaitlistRes,
              ] = await Promise.all([
                  sb
                      .from('commander_table_sessions')
                      .select('seat_number')
                      .eq('venue_id', venue_id)
                      .eq('table_number', resolvedTableNumber)
                      .eq('status', 'meal_break')
                      .limit(20),
                  sb
                      .from('commander_table_seats')
                      .select('seat_number, status, away_status')
                      .eq('venue_id', venue_id)
                      .eq('table_number', resolvedTableNumber)
                      .limit(20),
                  hasTournament
                      ? sb
                          .from('commander_tournament_entries')
                          .select('id, status, metadata')
                          .eq('tournament_id', tableRow.tournament_id)
                          .eq('table_number', resolvedTableNumber)
                          .in('status', LIVE_SEAT_STATUSES)
                          .limit(20)
                      : Promise.resolve(noData),
                  sb
                      .from('commander_floor_calls')
                      .select('id')
                      .eq('venue_id', venue_id)
                      .eq('table_number', resolvedTableNumber)
                      .in('status', ['pending', 'acknowledged', 'en_route'])
                      .limit(50),
                  !hasTournament
                      ? sb
                          .from('commander_waitlist')
                          .select('id, game_id, notes')
                          .eq('venue_id', venue_id)
                          .eq('status', 'called')
                          .limit(100)
                      : Promise.resolve(noData),
              ].map((p) => Promise.resolve(p).catch(() => noData)));

              const mealSeats = new Set();
              for (const s of Array.isArray(mealSessionsRes.data) ? mealSessionsRes.data : []) {
                  if (s?.seat_number != null) mealSeats.add(Number(s.seat_number));
              }
              const heldSeats = new Set();
              for (const ts of Array.isArray(tableSeatsRes.data) ? tableSeatsRes.data : []) {
                  if (ts?.away_status === 'meal_break' && ts.seat_number != null) {
                      mealSeats.add(Number(ts.seat_number));
                  }
                  if (String(ts?.status || '').toLowerCase() === 'reserved' && ts.seat_number != null) {
                      heldSeats.add(`seat:${Number(ts.seat_number)}`);
                  }
              }
              mealBreaksCount = mealSeats.size;

              if (hasTournament && Array.isArray(tournEntriesRes.data)) {
                  pendingVerifyCount = tournEntriesRes.data.filter(
                      (e) => extractEntryVerificationFields(e).pending_verification
                  ).length;
              }

              openFloorCallsCount = Array.isArray(floorCallsRes.data) ? floorCallsRes.data.length : 0;

              if (!hasTournament && Array.isArray(calledWaitlistRes.data)) {
                  for (const wl of calledWaitlistRes.data) {
                      const tag = SEAT_HOLD_TAG_RE.exec(typeof wl?.notes === 'string' ? wl.notes : '');
                      const tagTable = tag ? Number(tag[1]) : null;
                      const tagSeat = tag && tag[2] ? Number(tag[2]) : null;
                      const matchesGame = Boolean(game?.id && wl?.game_id && String(wl.game_id) === String(game.id));
                      if (tagTable !== null) {
                          if (tagTable !== resolvedTableNumber) continue;
                      } else if (!matchesGame) {
                          continue;
                      }
                      heldSeats.add(tagSeat != null ? `seat:${tagSeat}` : `wl:${wl.id}`);
                  }
              }
              incomingHoldsCount = heldSeats.size;
          }

          broadcastTableSync({
              venueId: venue_id,
              tableNumber: resolvedTableNumber,
              reason: 'dealer_push_in',
              event_type: 'dealer_push_in',
          });

          return res.status(200).json({
              success: true,
              data: {
                  dealer_name: staff.display_name,
                  dealer_role: staff.role,
                  table_number: resolvedTableNumber,
                  game_type: game?.game_type || tableRow?.game_type || null,
                  stakes: game?.stakes || tableRow?.stakes || null,
                  rotation_id: newRotationId,
                  started_at: nowIso,
                  outgoing_down_minutes: outgoingDurationMinutes,
                  handoff_summary: {
                      outgoing_dealer_name: outgoingDealerName,
                      down_number: downNumber,
                      meal_breaks: mealBreaksCount,
                      pending_verify_count: pendingVerifyCount,
                      open_floor_calls: openFloorCallsCount,
                      incoming_holds: incomingHoldsCount,
                  },
              },
          });
      } catch (err) {
          console.warn('Dealer scan error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
