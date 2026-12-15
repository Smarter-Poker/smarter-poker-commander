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
  lookupVenueMemberByScan,
  parseScanPayload,
  assertCardMatchesVenue,
  escapeIlikeExact,
} from '../../../src/lib/commander/memberQrLookup';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';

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
      const { qr_code, table_number, venue_id } = body;

      if (!qr_code || typeof qr_code !== 'string' || !table_number) {
          return res.status(400).json({
              success: false,
              error: 'QR Code And Table Number Are Required'
          });
      }

      // Fail-closed venue isolation before any DB read/write
      const resolvedVenueId = venue_id !== undefined && venue_id !== null && venue_id !== ''
          ? venue_id
          : caller.venueId;
      if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: resolvedVenueId }, 'Dealer Scan-In')) return;

      const tableNum = parseInt(table_number, 10);
      if (!Number.isInteger(tableNum) || tableNum < 1) {
          return res.status(400).json({ success: false, error: 'Table Number Must Be A Positive Integer' });
      }
      if (denyWrongDeviceTable(res, caller, tableNum)) return;

      try {
          // Verify table exists at this venue
          const { data: tableRow, error: tableErr } = await getSupabase()
              .from('commander_tables')
              .select('id, venue_id')
              .eq('venue_id', resolvedVenueId)
              .eq('table_number', tableNum)
              .maybeSingle();
          if (tableErr) throw tableErr;
          if (!tableRow) {
              return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
          }

          // 1. Check official commander_staff.qr_code first (e.g., STAFF-<venueId>-<hex> badges)
          const cleanCode = parseScanPayload(qr_code);
          const staffVenueRefusal = assertCardMatchesVenue(cleanCode, resolvedVenueId);
          if (staffVenueRefusal) {
              return res.status(staffVenueRefusal.status).json({
                  success: false,
                  code: staffVenueRefusal.code,
                  error: staffVenueRefusal.error,
              });
          }

          let member = null;
          let staffBadge = null;
          if (cleanCode && !cleanCode.includes('*')) {
              const { data: staffRows, error: staffLookupErr } = await getSupabase()
                  .from('commander_staff')
                  .select('id, user_id, venue_id, display_name, role, is_active, member_id')
                  .eq('venue_id', resolvedVenueId)
                  .ilike('qr_code', escapeIlikeExact(cleanCode))
                  .eq('is_active', true)
                  .limit(1);
              if (staffLookupErr) throw staffLookupErr;
              staffBadge = staffRows?.[0] || null;
          }

          if (staffBadge) {
              if (!['dealer', 'dualrate', 'floor', 'manager', 'owner', 'admin'].includes(String(staffBadge.role || '').toLowerCase())) {
                  return res.status(403).json({
                      success: false,
                      error: `${staffBadge.display_name || 'Staff Member'} Is A ${staffBadge.role}, Not A Dealer`,
                  });
              }
              const parts = String(staffBadge.display_name || 'Dealer').trim().split(/\s+/);
              member = {
                  id: staffBadge.member_id || staffBadge.id,
                  staff_id: staffBadge.id,
                  user_id: staffBadge.user_id || null,
                  member_id: staffBadge.member_id || null,
                  _is_staff_badge: true,
                  venue_id: staffBadge.venue_id,
                  first_name: parts[0] || 'Dealer',
                  last_name: parts.slice(1).join(' '),
                  member_type: 'employee',
                  membership_status: 'active',
              };
          } else {
              // 2. Fallback: authoritative case-insensitive, venue-scoped member QR / CMDV2 / member_number lookup
              const lookup = await lookupVenueMemberByScan(getSupabase(), {
                  venueId: resolvedVenueId,
                  rawInput: qr_code,
                  detectOtherClubQr: true,
              });
              if (!lookup.ok) {
                  return res.status(lookup.status).json({
                      success: false,
                      ...(lookup.code ? { code: lookup.code } : {}),
                      error: lookup.status === 404
                          ? 'Employee Not Found. QR Code Not Recognized.'
                          : lookup.error,
                  });
              }
              member = lookup.member;
          }

          if (denyCrossVenue(res, { venue_id: caller.venueId }, member, 'Employee')) return;

          // Verify this is an employee (dealer/staff), not a player
          if (member.member_type !== 'employee' && member.member_type !== 'admin') {
              return res.status(403).json({
                  success: false,
                  error: 'This Card Belongs To A Player, Not An Employee. Only Employees Can Scan In As Dealer.'
              });
          }

          // Check membership is active
          if (member.membership_status === 'suspended' || member.membership_status === 'banned') {
              return res.status(403).json({
                  success: false,
                  error: 'Employee Account Is Suspended Or Banned.'
              });
          }

          const dealerName = `${member.first_name} ${member.last_name}`.trim();
          const venueId = resolvedVenueId;

          // Resolve the dealer record in commander_dealers (FK target).
          // Match by staff id, linked user_id, exact name, or non-empty first+last
          // name parts — preferring active roster rows.
          let dealerId = null;
          const { data: venueDealers, error: venueDealersErr } = await getSupabase()
              .from('commander_dealers')
              .select('id, user_id, name, is_active')
              .eq('venue_id', venueId)
              .limit(200);
          if (venueDealersErr) throw venueDealersErr;

          const activeDealers = (venueDealers || []).filter((d) => d.is_active !== false);
          const candidateName = dealerName.toLowerCase();
          const firstLower = String(member.first_name || '').trim().toLowerCase();
          const lastLower = String(member.last_name || '').trim().toLowerCase();

          const matchedDealer = (member.staff_id
              ? activeDealers.find((d) => String(d.id) === String(member.staff_id))
              : null)
              || (member.user_id
                  ? activeDealers.find((d) => d.user_id && String(d.user_id) === String(member.user_id))
                  : null)
              || (candidateName
                  ? activeDealers.find((d) => String(d.name || '').trim().toLowerCase() === candidateName)
                  : null)
              || (firstLower && lastLower
                  ? activeDealers.find((d) => {
                      const dName = String(d.name || '').toLowerCase();
                      return dName.includes(firstLower) && dName.includes(lastLower);
                  })
                  : null);

          if (matchedDealer?.id) {
              dealerId = matchedDealer.id;
          } else {
              // Recognized venue employee/staff badge, but not yet added to the
              // active dealer roster. Return an actionable 422 instead of a
              // misleading 404 "QR Code Not Recognized".
              return res.status(422).json({
                  success: false,
                  code: 'DEALER_RECORD_NOT_FOUND',
                  error: 'Dealer Record Not Found In Active Roster — Add This Employee In Dealers First.',
              });
          }

          if (!dealerId) {
              return res.status(500).json({ success: false, error: 'Could Not Resolve Dealer Record' });
          }

          // Capture outgoing dealer on this table so push completion is auditable
          // and guard against accidental same-dealer double-scans within 60 seconds.
          const SAME_DEALER_RESCAN_COOLDOWN_MS = 60_000;
          let previousDealerEnded = null;
          try {
              const { data: prevRot, error: prevRotErr } = await getSupabase()
                  .from('commander_dealer_rotations')
                  .select('id, dealer_id, dealer_name, started_at')
                  .eq('venue_id', venueId)
                  .eq('table_number', tableNum)
                  .is('ended_at', null)
                  .limit(1);
              if (prevRotErr) {
                  console.warn('[dealer/scan-in] previous rotation read warning:', prevRotErr.message || prevRotErr);
              } else if (prevRot?.[0]) {
                  const activeRow = prevRot[0];
                  const startedMs = activeRow.started_at ? Date.parse(activeRow.started_at) : NaN;
                  const sameDealer = activeRow.dealer_id && String(activeRow.dealer_id) === String(dealerId);
                  if (sameDealer && Number.isFinite(startedMs) && (Date.now() - startedMs) < SAME_DEALER_RESCAN_COOLDOWN_MS) {
                      return res.status(200).json({
                          success: true,
                          data: {
                              dealer: {
                                  name: dealerName,
                                  photo_url: member.photo_url,
                                  started_at: activeRow.started_at,
                              },
                              rotation_id: activeRow.id,
                              table_number: tableNum,
                              started_at: activeRow.started_at,
                              already_active: true,
                              rotation_completed: false,
                              message: `${dealerName} Is Already Dealing At Table ${tableNum}`,
                          },
                      });
                  }
                  if (activeRow.dealer_name && activeRow.dealer_name !== dealerName) {
                      previousDealerEnded = activeRow.dealer_name;
                  }
              }
          } catch { /* non-fatal */ }

          // End any current dealer rotation for this table
          noteWrite(await getSupabase()
              .from('commander_dealer_rotations')
              .update({ ended_at: new Date().toISOString() })
              .eq('venue_id', venueId)
              .eq('table_number', tableNum)
              .is('ended_at', null), 'dealer/scan-in:commander_dealer_rotations.update');

          // Also end any current rotation for this dealer (if they were at another table)
          noteWrite(await getSupabase()
              .from('commander_dealer_rotations')
              .update({ ended_at: new Date().toISOString() })
              .eq('venue_id', venueId)
              .eq('dealer_id', dealerId)
              .is('ended_at', null), 'dealer/scan-in:commander_dealer_rotations.update');

          // Optional push-string verification: warn if active push string expected this dealer at a different table
          let pushStringWarning = null;
          try {
              const { data: settingsRow, error: settingsErr } = await getSupabase()
                  .from('commander_venue_settings')
                  .select('desk_customization')
                  .eq('venue_id', venueId)
                  .maybeSingle();
              if (settingsErr) {
                  console.warn('[dealer/scan-in] push-string read warning:', settingsErr.message || settingsErr);
              } else {
                  const slots = settingsRow?.desk_customization?.push_string?.slots
                      || settingsRow?.desk_customization?.dealer_push_string?.slots
                      || [];
                  if (Array.isArray(slots) && slots.length > 0) {
                      const expectedSlot = slots.find(
                          (sl) =>
                              (sl?.dealer_id && String(sl.dealer_id) === String(dealerId)) ||
                              (sl?.dealer_name && String(sl.dealer_name).trim().toLowerCase() === dealerName.toLowerCase()),
                      );
                      const expectedTable = Number(expectedSlot?.table_number || expectedSlot?.next_table_number || 0);
                      if (expectedTable > 0 && expectedTable !== tableNum) {
                          pushStringWarning = `Push String Expected ${dealerName} At Table ${expectedTable}`;
                      }
                  }
              }
          } catch { /* non-fatal */ }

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
                  rotation_date: businessDateKey(new Date(), rotationTimeZone, rotationRolloverHour),
                  started_at: new Date().toISOString()
              })
              .select()
              .maybeSingle();

          if (rotationError) throw rotationError;

          // Update member's last visit (only when matched against a real commander_members row)
          const linkedMemberId = member?._is_staff_badge ? (member.member_id || null) : member?.id;
          if (linkedMemberId) {
              noteWrite(await getSupabase()
                  .from('commander_members')
                  .update({
                      last_visit: new Date().toISOString(),
                      updated_at: new Date().toISOString()
                  })
                  .eq('id', linkedMemberId)
                  .eq('venue_id', venueId), 'dealer/scan-in:commander_members.update');
          }

          broadcastTableSync({
              venueId,
              tableNumber: tableNum,
              reason: 'dealer_scan_in',
          });

          return res.status(200).json({
              success: true,
              data: {
                  // 2026-07-28 audit fix: minimum the screen needs. Dropped id,
                  // first_name, last_name, member_number and member_type - no caller
                  // reads them. The tablets render only name, photo_url, started_at.
                  dealer: {
                      name: dealerName,
                      photo_url: member.photo_url,
                      started_at: rotation.started_at
                  },
                  rotation_id: rotation.id,
                  table_number: tableNum,
                  started_at: rotation.started_at,
                  rotation_completed: true,
                  previous_dealer_ended: previousDealerEnded,
                  ...(pushStringWarning ? { push_string_warning: pushStringWarning } : {}),
                  message: previousDealerEnded
                      ? `${dealerName} Replaced ${previousDealerEnded} At Table ${tableNum}`
                      : `${dealerName} Is Now Dealing At Table ${tableNum}`
              }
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
