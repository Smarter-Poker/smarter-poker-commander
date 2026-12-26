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
  resolveStaffByQrScan,
  isDealerEligibleRole,
} from '../../../src/lib/commander/staffQrResolver';
import { dealerScanRefusalMessage, finishDealerScan, runAuditedDealerScan } from '../../../src/lib/commander/dealerScan';
import { ensureDealerRosterEntryForScan } from '../../../src/lib/commander/dealerRosterSync';
import { dealerPortraitUrl } from '../../../src/lib/commander/dealerPortrait';
import { isGuestDealerPassToken, verifyGuestDealerPass } from '../../../src/lib/commander/guestDealerPass';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
  isTournamentTableRow,
  extractEntryVerificationFields,
} from '../../../src/lib/commander/tableTabletAuth';
import { broadcastTvDealerRotation } from '../../../src/lib/commander/dealerRotationSync';
import { computePushStringMismatch } from '../../../src/lib/commander/dealerString';
import { breakTableAssignment, isBreakTable, sendRelievedDealerToBreak } from '../../../src/lib/commander/dealerBreakTable';
import {
  isFloorRequestId,
  floorStepKey,
  claimFloorReceipt,
  settleFloorReceipt,
  receiptConflict,
} from '../../../src/lib/commander/floorOperationServer';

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
  return runAuditedDealerScan(req, res, scanDealerToTable);
}

async function scanDealerToTable(req, res, scan) {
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
          const { venue_id: bodyVenueId, qr_code, game_id, confirm_replace, guard_recent_swap, scan_source: rawScanSource } = req.body || {};
          const VALID_SCAN_SOURCES = new Set(['camera_native', 'camera_zxing', 'hardware_wedge', 'nfc', 'manual_code', 'offline_replay']);
          const scanSource = VALID_SCAN_SOURCES.has(String(rawScanSource || '').trim().toLowerCase())
              ? String(rawScanSource).trim().toLowerCase()
              : null;
          let { table_number } = req.body || {};
          const venue_id = caller.venueId;
          // A request that names another room is refused, not silently re-pointed.
          if (bodyVenueId !== undefined && bodyVenueId !== null && bodyVenueId !== ''
              && denyCrossVenue(res, { venue_id }, { venue_id: bodyVenueId }, 'Table')) return;
          if (!qr_code || typeof qr_code !== 'string') {
              return res.status(400).json({ success: false, error: 'QR Code Is Required' });
          }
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
          Object.assign(scan, { caller, supabase: getSupabase(), venueId: venue_id, tableNumber: table_number ?? null, scanSource });

          // Support signed, time-boxed Guest / Tournament Series Dealer Passes
          let staff = null;
          let matchedMember = null;
          let guestPass = null;
          let staffMatchSource = null;
          if (isGuestDealerPassToken(qr_code)) {
              const verifiedGuest = verifyGuestDealerPass(qr_code, venue_id);
              if (!verifiedGuest.ok) {
                  return res.status(verifiedGuest.status).json({
                      success: false,
                      code: verifiedGuest.code,
                      error: verifiedGuest.error,
                  });
              }
              guestPass = verifiedGuest.pass;
              staff = {
                  id: null,
                  display_name: guestPass.dealerName,
                  role: 'dealer',
                  venue_id,
                  is_active: true,
                  _is_guest_pass: true,
              };
          } else {
              // Resolve scanned QR / club number to an active staff member at this venue
              // (supports STAFF- badges AND employee player cards linked by member_id, user_id, email, phone, or unique full name)
              const resolvedStaff = await resolveStaffByQrScan(getSupabase(), {
                  venueId: venue_id,
                  rawInput: qr_code,
                  allowLegacyEmployeeMember: true,
                  allowMemberNumber: true,
              });
              if (!resolvedStaff.ok) {
                  scan.member = resolvedStaff.member || null;
                  const refusal = dealerScanRefusalMessage(resolvedStaff, { mayNamePerson: caller.access === 'staff' });
                  if (resolvedStaff.status === 400 || resolvedStaff.status === 403 || resolvedStaff.status === 503 || (resolvedStaff.status === 409 && (resolvedStaff.code === 'CARD_REPLACED' || resolvedStaff.code === 'AMBIGUOUS_CARD'))) {
                      return res.status(resolvedStaff.status).json({
                          success: false,
                          ...(resolvedStaff.code ? { code: resolvedStaff.code } : {}),
                          error: refusal,
                      });
                  }
                  return res.status(404).json({
                      success: false,
                      code: resolvedStaff.code || 'STAFF_NOT_FOUND',
                      error: refusal,
                  });
              }
              staff = resolvedStaff.staff;
              matchedMember = resolvedStaff.member;
              staffMatchSource = resolvedStaff.matchSource || null;
          }

          if (!staff && matchedMember) {
              const memberDisplayName = `${matchedMember.first_name || ''} ${matchedMember.last_name || ''}`.trim() || 'Dealer';
              staff = {
                  id: null,
                  venue_id: matchedMember.venue_id,
                  user_id: matchedMember.user_id || null,
                  member_id: matchedMember.id || null,
                  display_name: memberDisplayName,
                  role: String(matchedMember.member_type || 'dealer').toLowerCase() === 'admin' ? 'manager' : 'dealer',
                  is_active: true,
              };
          }

          if (!staff) {
              return res.status(404).json({ success: false, code: 'STAFF_NOT_FOUND', error: dealerScanRefusalMessage({ status: 404 }) });
          }
          scan.staff = staff;
          scan.member = matchedMember;

          // A reissued or revoked STAFF- badge is refused by resolveStaffByQrScan
          // (403 BADGE_REVOKED above). Do not compare the scanned text with the
          // staff badge code here: an employee who scans a club card or types a
          // club number that starts with STAFF- is the same verified employee.
          if (!isDealerEligibleRole(staff.role)) {
              return res.status(400).json({ success: false, code: 'NON_DEALER_ROLE', error: `${staff.display_name} Is A ${staff.role}, Not A Dealer` });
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
                  .select('id, table_number, game_type, stakes, mode, table_purpose, tournament_id, features')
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
                  .select('id, table_number, game_type, stakes, mode, table_purpose, tournament_id, features')
                  .eq('id', game.table_id)
                  .eq('venue_id', venue_id)
                  .maybeSingle();
              if (gameTableErr) console.error('[tables/dealer-scan] table number lookup failed:', gameTableErr.message || gameTableErr);
              tableRow = gameTable || null;
              if (resolvedTableNumber == null) resolvedTableNumber = gameTable?.table_number ?? null;
          }
          if (resolvedTableNumber == null) {
              return res.status(404).json({ success: false, error: 'Table Not Found For This Game' });
          }

          // Resolve incoming dealer record in commander_dealers BEFORE closing any outgoing rotation
          // or updating commander_games. Never fall back to staff.id (violates FK / corrupts roster).
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          // The staff list is the authority: a verified, dealer-eligible employee
          // who has no roster row yet is enrolled here by the one shared helper.
          const roster = await ensureDealerRosterEntryForScan(sb, {
              venueId: venue_id,
              staff: staff?._is_guest_pass ? null : staff,
              member: matchedMember,
              dealerName: staff.display_name,
          });
          if (!roster.ok) {
              const readFailed = roster.reason === 'read_failed';
              return res.status(readFailed ? 503 : 422).json({
                  success: false,
                  code: readFailed ? 'ROSTER_CHECK_FAILED' : 'DEALER_RECORD_NOT_FOUND',
                  error: readFailed
                      ? 'Unable To Read The Dealer Roster. Please Try Again.'
                      : 'Could Not Add This Employee To The Dealer Roster. Please Try Again.',
              });
          }
          const resolvedDealerId = roster.dealerId;
          scan.dealerId = resolvedDealerId;
          scan.tableNumber = resolvedTableNumber;
          if (!resolvedDealerId) {
              return res.status(500).json({ success: false, error: 'Could Not Resolve Dealer Record' });
          }

          // Optional Idempotency-Key deduplication for >60s offline Wi-Fi replay safety.
          // Claim is deferred until AFTER already_active (60s) and RECENT_DEALER_SWAP (409)
          // checks so an early 200/409 never leaves a receipt stuck pending for 60s.
          const rawIdemHeader = req.headers?.['idempotency-key'] || req.headers?.['x-idempotency-key'] || '';
          const rawIdem = String(Array.isArray(rawIdemHeader) ? rawIdemHeader[0] : rawIdemHeader || '').trim();
          const receiptKey = rawIdem
              ? (isFloorRequestId(rawIdem) ? rawIdem : floorStepKey(rawIdem, 'tables_dealer_scan'))
              : null;
          let receiptClaimed = false;
          const claimIdempotencyReceipt = async () => {
              if (!receiptKey || receiptClaimed) return null;
              try {
                  const claim = await claimFloorReceipt(
                      sb,
                      venue_id,
                      receiptKey,
                      'tables_dealer_scan',
                      { qr_code: String(qr_code || '').trim(), table_number: resolvedTableNumber },
                  );
                  if (claim.state === 'replay' && claim.result) {
                      return res.status(200).json({ success: true, data: { ...claim.result, replayed: true } });
                  }
                  if (claim.state === 'pending' || claim.state === 'changed') {
                      return receiptConflict(res, claim);
                  }
                  receiptClaimed = true;
              } catch (receiptErr) {
                  console.warn('[tables/dealer-scan] idempotency receipt warning (non-fatal):', receiptErr?.message || receiptErr);
              }
              return null;
          };

          // Live push-string mismatch check before closing incoming dealer's prior rotation
          let pushStringWarning = null;
          try {
              const [inUseRes, dealerRotRes] = await Promise.all([
                  sb.from('commander_tables').select('table_number').eq('venue_id', venue_id).eq('status', 'in_use').limit(100),
                  sb.from('commander_dealer_rotations').select('dealer_id, table_number, ended_at').eq('venue_id', venue_id).eq('dealer_id', resolvedDealerId).is('ended_at', null).limit(5),
              ]);
              pushStringWarning = computePushStringMismatch({
                  dealerId: resolvedDealerId,
                  dealerName: staff.display_name,
                  targetTableNumber: resolvedTableNumber,
                  inUseTables: Array.isArray(inUseRes?.data) ? inUseRes.data : [],
                  activeRotations: Array.isArray(dealerRotRes?.data) ? dealerRotRes.data : [],
              });
          } catch (psErr) {
              console.warn('[tables/dealer-scan] live push-string check warning:', psErr?.message || psErr);
          }

          let outgoingDealerName = null;
          let outgoingDurationMinutes = null;
          let newRotationId = null;
          let downNumber = 1;
          const closedOutgoingRows = [];
          const closedIncomingRows = [];
          let outgoingNextAssignment = null;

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
              if (outgoingRows.length > 0) {
                  const latestActive = outgoingRows[0];
                  const activeStartMs = latestActive?.started_at ? Date.parse(latestActive.started_at) : NaN;
                  const sameDealerActive = latestActive?.dealer_id && String(latestActive.dealer_id) === String(resolvedDealerId);
                  if (
                      sameDealerActive &&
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
                              rotation_id: latestActive.id,
                              started_at: latestActive.started_at,
                              already_active: true,
                              ...(scanSource ? { scan_source: scanSource } : {}),
                              outgoing_down_minutes: null,
                          },
                      });
                  }
                  if (
                      guard_recent_swap === true &&
                      !sameDealerActive &&
                      confirm_replace !== true &&
                      Number.isFinite(activeStartMs) &&
                      (nowMs - activeStartMs) < 15_000
                  ) {
                      const secondsAgo = Math.max(1, Math.round((nowMs - activeStartMs) / 1000));
                      const currentName = latestActive?.dealer_name || 'Current Dealer';
                      return res.status(409).json({
                          success: false,
                          code: 'RECENT_DEALER_SWAP',
                          current_dealer_name: currentName,
                          seconds_ago: secondsAgo,
                          error: `${currentName} Just Scanned In ${secondsAgo}s Ago. Tap Replace To Confirm.`,
                      });
                  }
              }
              if (await claimIdempotencyReceipt()) return;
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
                  // A break table sends the relieved dealer on a timed break
                  // (src/lib/commander/dealerBreakTable.js); otherwise, or if that
                  // could not be recorded, they go back to available.
                  if (isBreakTable(tableRow)) {
                      const relieved = closedOutgoingRows.find((r) => r.dealer_id && String(r.dealer_id) === String(outId));
                      const rest = await sendRelievedDealerToBreak(sb, { venueId: venue_id, dealerId: outId, rotationId: relieved?.id });
                      if (rest.onBreak) {
                          if (!outgoingNextAssignment) outgoingNextAssignment = breakTableAssignment(rest.break_ends_at);
                          continue;
                      }
                  }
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
                      // Signing into a table ends a break, timed or not.
                      .update({ current_status: 'dealing', break_started_at: null })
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

          // Assign dealer to cash game if one is active (only when we have a real staff.id)
          if (game && staff?.id) {
              const { error: updateError } = await sb
                  .from('commander_games')
                  .update({ dealer_staff_id: staff.id })
                  .eq('id', game.id)
                  .eq('venue_id', venue_id);

              if (updateError) {
                  await compensateClosedRotations();
                  throw updateError;
              }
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
          // Wall TVs: the same change, on the channel they listen to. Awaited (2 s cap):
          // a serverless function can stop as soon as its handler returns.
          await broadcastTvDealerRotation({ venueId: venue_id, reason: 'dealer_push_in' });

          const dealerPhotoUrl = await dealerPortraitUrl(sb, {
              venueId: venue_id,
              dealerId: resolvedDealerId,
              staff: staff?._is_guest_pass ? null : staff,
              member: matchedMember,
          });

          const { clockedIn, autoClockedIn, linkedMember } = await finishDealerScan(sb, {
              venueId: venue_id,
              staff,
              member: matchedMember,
              matchSource: staffMatchSource,
              scanSource,
              nowIso,
          });
          scan.previousDealer = outgoingDealerName;
          scan.linkedMember = linkedMember;

          const responseData = {
              ...(staff?.id ? { staff_id: staff.id } : {}),
              clocked_in: clockedIn,
              auto_clocked_in: autoClockedIn,
              dealer_name: staff.display_name,
              dealer_photo_url: dealerPhotoUrl,
              dealer_role: staff.role,
              table_number: resolvedTableNumber,
              game_type: game?.game_type || tableRow?.game_type || null,
              stakes: game?.stakes || tableRow?.stakes || null,
              rotation_id: newRotationId,
              started_at: nowIso,
              outgoing_down_minutes: outgoingDurationMinutes,
              ...(scanSource ? { scan_source: scanSource } : {}),
              ...(pushStringWarning ? { push_string_warning: pushStringWarning } : {}),
              ...(outgoingNextAssignment ? { outgoing_next_assignment: outgoingNextAssignment } : {}),
              handoff_summary: {
                  outgoing_dealer_name: outgoingDealerName,
                  down_number: downNumber,
                  meal_breaks: mealBreaksCount,
                  pending_verify_count: pendingVerifyCount,
                  open_floor_calls: openFloorCallsCount,
                  incoming_holds: incomingHoldsCount,
              },
          };

          if (receiptClaimed && receiptKey) {
              try {
                  await settleFloorReceipt(sb, venue_id, receiptKey, responseData);
              } catch (settleErr) {
                  console.warn('[tables/dealer-scan] idempotency settle warning:', settleErr?.message || settleErr);
              }
          }

          return res.status(200).json({
              success: true,
              data: responseData,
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
