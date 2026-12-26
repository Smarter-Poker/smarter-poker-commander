/**
 * Dealer Scan-In API
 * POST /api/commander/dealer/scan-in
 *
 * When a dealer scans their member card QR at a table tablet,
 * this endpoint assigns them to that table.
 *
 * - Looks up the member by qr_code
 * - Verifies member_type = 'employee'
 * - Ends any current dealer rotation for this table
 * - Creates a new commander_dealer_rotations row
 *
 * Body: { qr_code, table_number, venue_id }
 *
 * Auth: STAFF - the tablet ships a signed x-staff-session header, so a dealer
 * rotation can only be created from an authenticated tablet, never anonymously.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  resolveStaffByQrScan,
  isDealerEligibleRole,
} from '../../../src/lib/commander/staffQrResolver';
import { ensureDealerRosterEntryForScan } from '../../../src/lib/commander/dealerRosterSync';
import { dealerPortraitUrl } from '../../../src/lib/commander/dealerPortrait';
import { dealerScanRefusalMessage, finishDealerScan, runAuditedDealerScan } from '../../../src/lib/commander/dealerScan';
import { escapeIlikeExact } from '../../../src/lib/commander/memberQrLookup';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { broadcastTvDealerRotation } from '../../../src/lib/commander/dealerRotationSync';
import { computePushStringMismatch, computeOutgoingDealerNextAssignment } from '../../../src/lib/commander/dealerString';
import { BREAK_TABLE_BREAK_MINUTES, breakTableAssignment, isBreakTable, sendRelievedDealerToBreak } from '../../../src/lib/commander/dealerBreakTable';
import { isGuestDealerPassToken, verifyGuestDealerPass } from '../../../src/lib/commander/guestDealerPass';
import {
  isFloorRequestId,
  floorStepKey,
  claimFloorReceipt,
  settleFloorReceipt,
  receiptConflict,
} from '../../../src/lib/commander/floorOperationServer';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/scan-in');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  return runAuditedDealerScan(req, res, scanDealerIn);
}

async function scanDealerIn(req, res, scan) {
  try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
          if (!applyRateLimit(req, res, LIMITS.write)) return;
      }

      if (req.method !== 'POST') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      // Accept signed staff session OR table-locked paired device credential.
      const caller = await resolveTableTabletCaller(req, res, getSupabase());
      if (!caller.ok) return;

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const { qr_code, table_number, venue_id, confirm_replace, guard_recent_swap, dry_run, scan_source: rawScanSource } = body;
      const isDryRun = dry_run === true;
      const VALID_SCAN_SOURCES = new Set(['camera_native', 'camera_zxing', 'hardware_wedge', 'nfc', 'manual_code', 'offline_replay']);
      const scanSource = VALID_SCAN_SOURCES.has(String(rawScanSource || '').trim().toLowerCase())
          ? String(rawScanSource).trim().toLowerCase()
          : null;

      if (!qr_code || typeof qr_code !== 'string' || (!isDryRun && !table_number)) {
          return res.status(400).json({
              success: false,
              error: isDryRun ? 'QR Code Is Required' : 'QR Code And Table Number Are Required'
          });
      }

      // Fail-closed venue isolation before any DB read/write
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : caller.venueId;
      if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Dealer Scan-In')) return;

      let tableNum = null;
      if (!isDryRun) {
          tableNum = parseInt(table_number, 10);
          if (!Number.isInteger(tableNum) || tableNum < 1) {
              return res.status(400).json({ success: false, error: 'Table Number Must Be A Positive Integer' });
          }
          if (denyWrongDeviceTable(res, caller, tableNum)) return;
      }

      if (!isDryRun) {
          Object.assign(scan, { caller, supabase: getSupabase(), venueId: resolvedVenueId, tableNumber: tableNum, scanSource });
      }

      try {
          // Verify table exists at this venue (skipped on read-only desk dry_run badge check)
          let tableRow = null;
          if (!isDryRun) {
              const { data: foundTable, error: tableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('id, venue_id, features')
                  .eq('venue_id', resolvedVenueId)
                  .eq('table_number', tableNum)
                  .maybeSingle();
              if (tableErr) throw tableErr;
              if (!foundTable) {
                  return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
              }
              tableRow = foundTable;
          }

          // Support signed, time-boxed Guest / Tournament Series Dealer Passes
          let staffBadge = null;
          let member = null;
          let guestPass = null;
          let staffMatchSource = null;
          if (isGuestDealerPassToken(qr_code)) {
              const verifiedGuest = verifyGuestDealerPass(qr_code, resolvedVenueId);
              if (!verifiedGuest.ok) {
                  return res.status(verifiedGuest.status).json({
                      success: false,
                      code: verifiedGuest.code,
                      error: verifiedGuest.error,
                  });
              }
              guestPass = verifiedGuest.pass;
              staffBadge = {
                  id: null,
                  display_name: guestPass.dealerName,
                  role: 'dealer',
                  venue_id: resolvedVenueId,
                  photo_url: null,
                  _is_guest_pass: true,
              };
          } else {
              // Resolve scanned QR / club number to an active staff member at this venue
              // (supports STAFF- badges AND employee player cards with a different club number)
              const resolved = await resolveStaffByQrScan(getSupabase(), {
                  venueId: resolvedVenueId,
                  rawInput: qr_code,
                  allowLegacyEmployeeMember: true,
                  allowMemberNumber: true,
              });
              if (!resolved.ok) {
                  scan.member = resolved.member || null;
                  // If a STAFF- badge wasn't found in this room, check whether it belongs to another venue
                  const rawTrim = String(qr_code || '').trim();
                  if (resolved.status === 404 && /^STAFF-/i.test(rawTrim)) {
                      const { data: otherVenueStaff, error: otherVenueErr } = await getSupabase()
                          .from('commander_staff')
                          .select('venue_id, poker_venues ( name )')
                          .ilike('qr_code', escapeIlikeExact(rawTrim))
                          .neq('venue_id', resolvedVenueId)
                          .limit(1)
                          .maybeSingle();
                      if (!otherVenueErr && otherVenueStaff) {
                          const otherName = otherVenueStaff.poker_venues?.name || `Venue #${otherVenueStaff.venue_id}`;
                          return res.status(403).json({
                              success: false,
                              code: 'CROSS_VENUE_BADGE',
                              error: `This Badge Is Registered To ${otherName}, Not This Room.`,
                          });
                      }
                  }
                  return res.status(resolved.status).json({
                      success: false,
                      ...(resolved.code ? { code: resolved.code } : {}),
                      error: dealerScanRefusalMessage(resolved, { mayNamePerson: caller.access === 'staff' }),
                  });
              }

              staffBadge = resolved.staff;
              member = resolved.member;
              staffMatchSource = resolved.matchSource || null;
          }

          scan.staff = staffBadge;
          scan.member = member;

          if (staffBadge) {
              // A reissued or revoked STAFF- badge is refused by resolveStaffByQrScan
              // (403 BADGE_REVOKED above). Do not compare the scanned text with the
              // staff badge code here: an employee who scans a club card or types a
              // club number that starts with STAFF- is the same verified employee.
              if (!isDealerEligibleRole(staffBadge.role)) {
                  return res.status(403).json({
                      success: false,
                      code: 'NON_DEALER_ROLE',
                      error: `${staffBadge.display_name || 'Staff Member'} Is A ${staffBadge.role}, Not A Dealer`,
                  });
              }
              if (!member) {
                  const parts = String(staffBadge.display_name || 'Dealer').trim().split(/\s+/);
                  member = {
                      id: staffBadge.member_id || staffBadge.id,
                      staff_id: staffBadge.id,
                      member_id: staffBadge.member_id || null,
                      user_id: staffBadge.user_id || null,
                      _is_staff_badge: true,
                      venue_id: staffBadge.venue_id,
                      first_name: parts[0] || 'Dealer',
                      last_name: parts.slice(1).join(' '),
                      member_type: 'employee',
                      membership_status: 'active',
                  };
              }
          }

          if (denyCrossVenue(res, { venue_id: caller.venueId }, staffBadge || member, 'Employee')) return;

          // Check membership is active when a member row is present
          if (member && (member.membership_status === 'suspended' || member.membership_status === 'banned')) {
              return res.status(403).json({
                  success: false,
                  code: 'STAFF_INACTIVE',
                  error: 'Employee Account Is Suspended Or Banned.'
              });
          }

          const dealerName = (
              (staffBadge?.display_name && String(staffBadge.display_name).trim()) ||
              `${member?.first_name || ''} ${member?.last_name || ''}`.trim() ||
              'Dealer'
          );
          const venueId = resolvedVenueId;

          // Resolve the dealer record in commander_dealers (FK target). The staff
          // list is the authority: a verified, dealer-eligible employee who has no
          // roster row yet is enrolled here by the one shared helper.
          const roster = await ensureDealerRosterEntryForScan(getSupabase(), {
              venueId,
              staff: staffBadge?._is_guest_pass ? null : staffBadge,
              member: member?._is_staff_badge ? null : member,
              dealerName,
              dryRun: isDryRun,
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
          const dealerId = roster.dealerId;
          const matchedDealer = roster.dealer;
          scan.dealerId = dealerId;
          // The picture the tablet shows for this dealer (staff photo, then the
          // employee's Smarter.Poker profile picture, then the club member photo).
          const dealerPhotoUrl = isDryRun
              ? null
              : await dealerPortraitUrl(getSupabase(), {
                  venueId,
                  dealerId: roster.dealerId,
                  staff: staffBadge?._is_guest_pass ? null : staffBadge,
                  member: member?._is_staff_badge ? null : member,
              });

          if (isDryRun) {
              return res.status(200).json({
                  success: true,
                  data: {
                      dry_run: true,
                      verified: true,
                      dealer: {
                          id: dealerId,
                          name: dealerName,
                          role: staffBadge?.role || 'dealer',
                          certified_games: matchedDealer?.certified_games || [],
                          is_guest_pass: Boolean(guestPass),
                          match_source: staffMatchSource || (guestPass ? 'guest_pass' : 'staff_badge'),
                          ...(roster.willEnroll ? { will_enroll: true } : {}),
                      },
                  },
              });
          }

          if (!dealerId) {
              return res.status(500).json({ success: false, error: 'Could Not Resolve Dealer Record' });
          }

          // Check outgoing dealer rotation & guard against same-dealer 60s double-scans
          // and <15s accidental dealer replacements BEFORE claiming the Idempotency-Key
          // receipt, so a 409 RECENT_DEALER_SWAP or 200 already_active never leaves a
          // receipt stuck pending for 60 seconds when the dealer taps Replace.
          const SAME_DEALER_RESCAN_COOLDOWN_MS = 60_000;
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          let previousDealerEnded = null;
          let outgoingDealerId = null;
          let outgoingRotationId = null;
          const { data: prevRot, error: prevRotErr } = await getSupabase()
              .from('commander_dealer_rotations')
              .select('id, dealer_id, dealer_name, started_at')
              .eq('venue_id', venueId)
              .eq('table_number', tableNum)
              .is('ended_at', null)
              .order('started_at', { ascending: false })
              .limit(10);
          if (prevRotErr) {
              console.error('[dealer/scan-in] previous rotation read error:', prevRotErr.message || prevRotErr);
              return res.status(503).json({
                  success: false,
                  code: 'ROTATION_CHECK_FAILED',
                  error: 'Unable To Verify Active Table Dealer. Please Try Again.',
              });
          }
          if (Array.isArray(prevRot) && prevRot.length > 0) {
              const activeRow = prevRot[0];
              const activeStartedMs = activeRow.started_at ? Date.parse(activeRow.started_at) : NaN;
              const sameDealer = activeRow.dealer_id && String(activeRow.dealer_id) === String(dealerId);
              if (sameDealer && Number.isFinite(activeStartedMs) && (nowMs - activeStartedMs) < SAME_DEALER_RESCAN_COOLDOWN_MS) {
                  return res.status(200).json({
                      success: true,
                      data: {
                          dealer: {
                              name: dealerName,
                              photo_url: dealerPhotoUrl,
                              started_at: activeRow.started_at,
                          },
                          rotation_id: activeRow.id,
                          table_number: tableNum,
                          started_at: activeRow.started_at,
                          already_active: true,
                          rotation_completed: false,
                          ...(scanSource ? { scan_source: scanSource } : {}),
                          message: `${dealerName} Is Already Dealing At Table ${tableNum}`,
                      },
                  });
              }
              const RECENT_SWAP_GUARD_MS = 15_000;
              if (
                  guard_recent_swap === true &&
                  !sameDealer &&
                  confirm_replace !== true &&
                  Number.isFinite(activeStartedMs) &&
                  (nowMs - activeStartedMs) < RECENT_SWAP_GUARD_MS
              ) {
                  const secondsAgo = Math.max(1, Math.round((nowMs - activeStartedMs) / 1000));
                  const currentName = activeRow.dealer_name || 'Current Dealer';
                  return res.status(409).json({
                      success: false,
                      code: 'RECENT_DEALER_SWAP',
                      current_dealer_name: currentName,
                      seconds_ago: secondsAgo,
                      error: `${currentName} Just Scanned In ${secondsAgo}s Ago. Tap Replace To Confirm.`,
                  });
              }
          }

          // Optional Idempotency-Key deduplication for >60s offline Wi-Fi replay safety
          const rawIdemHeader = req.headers?.['idempotency-key'] || req.headers?.['x-idempotency-key'] || '';
          const rawIdem = String(Array.isArray(rawIdemHeader) ? rawIdemHeader[0] : rawIdemHeader || '').trim();
          const receiptKey = rawIdem
              ? (isFloorRequestId(rawIdem) ? rawIdem : floorStepKey(rawIdem, 'dealer_scan_in'))
              : null;
          let receiptClaimed = false;
          if (receiptKey) {
              try {
                  const claim = await claimFloorReceipt(
                      getSupabase(),
                      venueId,
                      receiptKey,
                      'dealer_scan_in',
                      { qr_code: String(qr_code || '').trim(), table_number: tableNum },
                  );
                  if (claim.state === 'replay' && claim.result) {
                      return res.status(200).json({ success: true, data: { ...claim.result, replayed: true } });
                  }
                  if (claim.state === 'pending' || claim.state === 'changed') {
                      return receiptConflict(res, claim);
                  }
                  receiptClaimed = true;
              } catch (receiptErr) {
                  console.warn('[dealer/scan-in] idempotency receipt warning (non-fatal):', receiptErr?.message || receiptErr);
              }
          }

          const closedRotationIds = [];
          if (Array.isArray(prevRot) && prevRot.length > 0) {
              for (const row of prevRot) {
                  const startedMs = row.started_at ? new Date(row.started_at).getTime() : NaN;
                  const durMins = Number.isFinite(startedMs) ? Math.max(0, Math.round((nowMs - startedMs) / 60000)) : null;
                  noteWrite(await getSupabase()
                      .from('commander_dealer_rotations')
                      .update({ ended_at: nowIso, ...(durMins !== null ? { duration_minutes: durMins } : {}) })
                      .eq('id', row.id)
                      .eq('venue_id', venueId), 'dealer/scan-in:commander_dealer_rotations.update');
                  closedRotationIds.push(row.id);
                  const isDifferentDealer = row.dealer_id
                      ? String(row.dealer_id) !== String(dealerId)
                      : (row.dealer_name && row.dealer_name !== dealerName);
                  if (isDifferentDealer && !previousDealerEnded) {
                      previousDealerEnded = row.dealer_name || null;
                      outgoingDealerId = row.dealer_id || null;
                      outgoingRotationId = row.id;
                  }
              }
          }

          // Live push-string mismatch check & outgoing dealer next-table assignment
          let pushStringWarning = null;
          let outgoingNextAssignment = null;
          try {
              const { data: inUseTables, error: inUseTablesErr } = await getSupabase()
                  .from('commander_tables')
                  .select('table_number')
                  .eq('venue_id', venueId)
                  .eq('status', 'in_use')
                  .limit(100);
              if (inUseTablesErr) {
                  console.warn('[dealer/scan-in] in-use tables read warning:', inUseTablesErr.message || inUseTablesErr);
              }
              const { data: dealerActiveRots, error: dealerActiveRotsErr } = await getSupabase()
                  .from('commander_dealer_rotations')
                  .select('dealer_id, table_number, ended_at')
                  .eq('venue_id', venueId)
                  .eq('dealer_id', dealerId)
                  .is('ended_at', null)
                  .limit(5);
              if (dealerActiveRotsErr) {
                  console.warn('[dealer/scan-in] active dealer rotation read warning:', dealerActiveRotsErr.message || dealerActiveRotsErr);
              }
              if (!inUseTablesErr && !dealerActiveRotsErr) {
                  const tableList = Array.isArray(inUseTables) ? inUseTables : [];
                  pushStringWarning = computePushStringMismatch({
                      dealerId,
                      dealerName,
                      targetTableNumber: tableNum,
                      inUseTables: tableList,
                      activeRotations: Array.isArray(dealerActiveRots) ? dealerActiveRots : [],
                  });
                  if (previousDealerEnded) {
                      outgoingNextAssignment = computeOutgoingDealerNextAssignment({
                          outgoingTableNumber: tableNum,
                          inUseTables: tableList,
                      });
                  }
              }
          } catch (psErr) {
              console.warn('[dealer/scan-in] live push-string check warning:', psErr?.message || psErr);
          }

          // End any remaining open rotation for this table or for this dealer at another table (with duration_minutes)
          const { data: dealerPriorRots, error: dealerPriorErr } = await getSupabase()
              .from('commander_dealer_rotations')
              .select('id, started_at')
              .eq('venue_id', venueId)
              .eq('dealer_id', dealerId)
              .is('ended_at', null)
              .limit(10);
          if (dealerPriorErr) {
              console.warn('[dealer/scan-in] prior dealer rotation read warning:', dealerPriorErr.message || dealerPriorErr);
          } else if (Array.isArray(dealerPriorRots) && dealerPriorRots.length > 0) {
              for (const priorRow of dealerPriorRots) {
                  const pStartMs = priorRow.started_at ? Date.parse(priorRow.started_at) : NaN;
                  const pDurMins = Number.isFinite(pStartMs) ? Math.max(0, Math.round((nowMs - pStartMs) / 60000)) : null;
                  noteWrite(await getSupabase()
                      .from('commander_dealer_rotations')
                      .update({ ended_at: nowIso, ...(pDurMins !== null ? { duration_minutes: pDurMins } : {}) })
                      .eq('id', priorRow.id)
                      .eq('venue_id', venueId), 'dealer/scan-in:commander_dealer_rotations.prior');
                  closedRotationIds.push(priorRow.id);
              }
          }

          noteWrite(await getSupabase()
              .from('commander_dealer_rotations')
              .update({ ended_at: nowIso })
              .eq('venue_id', venueId)
              .eq('table_number', tableNum)
              .is('ended_at', null), 'dealer/scan-in:commander_dealer_rotations.update');

          // Create new rotation assignment. rotation_date is the venue's
          // business date (honoring both venue timezone and rollover hour).
          const { timeZone: rotationTimeZone, rolloverHour: rotationRolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
          const { data: rotation, error: rotationError } = await getSupabase()
              .from('commander_dealer_rotations')
              .insert({
                  venue_id: venueId,
                  dealer_id: dealerId,
                  dealer_name: dealerName,
                  table_number: tableNum,
                  ...(tableRow?.id ? { table_id: tableRow.id } : {}),
                  rotation_date: businessDateKey(new Date(), rotationTimeZone, rotationRolloverHour),
                  started_at: nowIso
              })
              .select()
              .maybeSingle();

          if (rotationError) {
              if (closedRotationIds.length > 0) {
                  try {
                      const { error: compUpdateErr } = await getSupabase()
                          .from('commander_dealer_rotations')
                          .update({ ended_at: null, duration_minutes: null })
                          .in('id', closedRotationIds)
                          .eq('venue_id', venueId);
                      if (compUpdateErr) {
                          console.error('[dealer/scan-in] rotation compensation error:', compUpdateErr.message || compUpdateErr);
                      }
                  } catch (compErr) {
                      console.error('[dealer/scan-in] rotation compensation failed:', compErr?.message || compErr);
                  }
              }
              throw rotationError;
          }

          // Sync active game dealer_staff_id (only when we have a real staff id) and dealer current_status
          if (tableRow?.id && staffBadge?.id) {
              noteWrite(await getSupabase()
                  .from('commander_games')
                  .update({ dealer_staff_id: staffBadge.id })
                  .eq('venue_id', venueId)
                  .eq('table_id', tableRow.id)
                  .in('status', ['waiting', 'running']), 'dealer/scan-in:commander_games.update');
          }
          // A break table sends the dealer who was just relieved on a timed
          // break (src/lib/commander/dealerBreakTable.js). Anywhere else, or if the
          // break could not be recorded, they go back to available as before.
          let relievedBreak = { onBreak: false, break_ends_at: null };
          if (outgoingDealerId && String(outgoingDealerId) !== String(dealerId) && isBreakTable(tableRow)) {
              relievedBreak = await sendRelievedDealerToBreak(getSupabase(), {
                  venueId,
                  dealerId: outgoingDealerId,
                  rotationId: outgoingRotationId,
              });
              if (relievedBreak.onBreak) outgoingNextAssignment = breakTableAssignment(relievedBreak.break_ends_at);
          }
          if (outgoingDealerId && String(outgoingDealerId) !== String(dealerId) && !relievedBreak.onBreak) {
              const { data: stillOpenOut, error: stillOpenOutErr } = await getSupabase()
                  .from('commander_dealer_rotations')
                  .select('id')
                  .eq('venue_id', venueId)
                  .eq('dealer_id', outgoingDealerId)
                  .is('ended_at', null)
                  .limit(1);
              if (stillOpenOutErr) {
                  console.warn('[dealer/scan-in] outgoing open check warning:', stillOpenOutErr.message || stillOpenOutErr);
              } else if (!Array.isArray(stillOpenOut) || stillOpenOut.length === 0) {
                  noteWrite(await getSupabase()
                      .from('commander_dealers')
                      .update({ current_status: 'available' })
                      .eq('id', outgoingDealerId)
                      .eq('venue_id', venueId), 'dealer/scan-in:commander_dealers.outgoing');
              }
          }
          noteWrite(await getSupabase()
              .from('commander_dealers')
              // Signing into a table ends a break, timed or not.
              .update({ current_status: 'dealing', break_started_at: null })
              .eq('id', dealerId)
              .eq('venue_id', venueId), 'dealer/scan-in:commander_dealers.incoming');

          // Update member's last visit (only when matched against a real commander_members row)
          const linkedMemberId = member?._is_staff_badge ? (member.member_id || null) : member?.id;
          if (linkedMemberId) {
              noteWrite(await getSupabase()
                  .from('commander_members')
                  .update({
                      last_visit: nowIso,
                      updated_at: nowIso
                  })
                  .eq('id', linkedMemberId)
                  .eq('venue_id', venueId), 'dealer/scan-in:commander_members.update');
          }

          // Put the dealer on the clock and remember their club card. If the
          // clock-in could not be written, `clocked_in: false` still makes the
          // tablet say so and point the dealer to the Time Clock.
          const { clockedIn, autoClockedIn, linkedMember } = await finishDealerScan(getSupabase(), {
              venueId,
              staff: staffBadge,
              member,
              matchSource: staffMatchSource,
              scanSource,
              nowIso,
          });
          scan.previousDealer = previousDealerEnded;
          scan.linkedMember = linkedMember;

          broadcastTableSync({
              venueId,
              tableNumber: tableNum,
              reason: 'dealer_scan_in',
          });
          // Wall TVs: the same change, on the channel they listen to. Awaited (2 s cap):
          // a serverless function can stop as soon as its handler returns.
          await broadcastTvDealerRotation({ venueId, reason: 'dealer_scan_in' });

          const responseData = {
              // 2026-07-28 audit fix: minimum the screen needs. Dropped id,
              // first_name, last_name, member_number and member_type - no caller
              // reads them. The tablets render only name, photo_url, started_at.
              dealer: {
                  name: dealerName,
                  photo_url: dealerPhotoUrl,
                  started_at: rotation.started_at
              },
              rotation_id: rotation.id,
              table_number: tableNum,
              started_at: rotation.started_at,
              rotation_completed: true,
              clocked_in: clockedIn,
              auto_clocked_in: autoClockedIn,
              ...(staffBadge?.id ? { staff_id: staffBadge.id } : {}),
              previous_dealer_ended: previousDealerEnded,
              ...(scanSource ? { scan_source: scanSource } : {}),
              ...(outgoingNextAssignment ? { outgoing_next_assignment: outgoingNextAssignment } : {}),
              ...(guestPass ? { guest_series_pass: { series_name: guestPass.seriesName, expires_at: guestPass.expiresAt } } : {}),
              ...(pushStringWarning ? { push_string_warning: pushStringWarning } : {}),
              message: previousDealerEnded
                  ? `${dealerName} Replaced ${previousDealerEnded} At Table ${tableNum}${relievedBreak.onBreak ? `. ${previousDealerEnded} Is On Break For ${BREAK_TABLE_BREAK_MINUTES} Minutes` : ''}`
                  : `${dealerName} Is Now Dealing At Table ${tableNum}`
          };

          if (receiptClaimed && receiptKey) {
              try {
                  await settleFloorReceipt(getSupabase(), venueId, receiptKey, responseData);
              } catch (settleErr) {
                  console.warn('[dealer/scan-in] idempotency settle warning:', settleErr?.message || settleErr);
              }
          }

          return res.status(200).json({
              success: true,
              data: responseData
          });
      } catch (err) {
          console.warn('Dealer scan-in error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
