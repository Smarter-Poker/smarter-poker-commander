/**
 * Dealer Scan-In API
 * POST: Scan QR code to assign dealer to a table/game
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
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
      const caller = await resolveTableTabletCaller(req, res, getSupabase());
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
              .select('id, display_name, role, venue_id')
              .eq('qr_code', lookupCode)
              .eq('venue_id', venue_id)
              .eq('is_active', true)
              .limit(1);
          if (staffListErr) throw staffListErr;

          let staff = staffList?.[0];

          if (!staff) {
              const { data: staffCi, error: staffCiErr } = await getSupabase()
                  .from('commander_staff')
                  .select('id, display_name, role, venue_id')
                  .ilike('qr_code', exactPattern)
                  .eq('venue_id', venue_id)
                  .eq('is_active', true)
                  .limit(1);
              if (staffCiErr) throw staffCiErr;
              staff = staffCi?.[0];
          }

          // Fallback: check commander_members QR code / member_number (exact then case-insensitive, venue-scoped)
          if (!staff) {
              const { data: memberList, error: memberListErr } = await getSupabase()
                  .from('commander_members')
                  .select('id')
                  .eq('qr_code', lookupCode)
                  .eq('venue_id', venue_id)
                  .limit(1);
              if (memberListErr) throw memberListErr;

              let matchedMember = memberList?.[0] || null;
              if (!matchedMember) {
                  const { data: memberCi, error: memberCiErr } = await getSupabase()
                      .from('commander_members')
                      .select('id')
                      .ilike('qr_code', exactPattern)
                      .eq('venue_id', venue_id)
                      .limit(1);
                  if (memberCiErr) throw memberCiErr;
                  matchedMember = memberCi?.[0] || null;
              }
              if (!matchedMember) {
                  const { data: byNum, error: numErr } = await getSupabase()
                      .from('commander_members')
                      .select('id')
                      .ilike('member_number', exactPattern)
                      .eq('venue_id', venue_id)
                      .limit(1);
                  if (numErr) throw numErr;
                  matchedMember = byNum?.[0] || null;
              }

              if (matchedMember) {
                  const { data: linkedStaff, error: linkedStaffErr } = await getSupabase()
                      .from('commander_staff')
                      .select('id, display_name, role, venue_id')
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

          // Find the game to assign dealer to
          let gameQuery = getSupabase()
              .from('commander_games')
              .select('id, table_id, game_type, stakes, status')
              .eq('venue_id', venue_id)
              .in('status', ['waiting', 'running'])
                  .limit(100)

          if (game_id) {
              gameQuery = gameQuery.eq('id', game_id);
          } else if (table_number) {
              // commander_games has no table_number - resolve it to a table_id
              const { data: tableRow, error: tableRowErr } = await getSupabase()
                  .from('commander_tables')
                  .select('id')
                  .eq('venue_id', venue_id)
                  .eq('table_number', parseInt(table_number, 10))
                  .maybeSingle();
              if (tableRowErr) throw tableRowErr;
              if (!tableRow) {
                  return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
              }
              gameQuery = gameQuery.eq('table_id', tableRow.id);
          } else {
              return res.status(400).json({ success: false, error: 'table_number or game_id required' });
          }

          const { data: games, error: gamesErr } = await gameQuery.limit(1);
          if (gamesErr) throw gamesErr;
          const game = games?.[0];

          if (!game) {
              return res.status(404).json({ success: false, error: 'No Active Game Found At This Table' });
          }

          // Assign dealer to game
          const { error: updateError } = await getSupabase()
              .from('commander_games')
              .update({ dealer_staff_id: staff.id })
              .eq('id', game.id);

          if (updateError) throw updateError;

          // Resolve table number for the response from the game's table_id
          let resolvedTableNumber = table_number ? parseInt(table_number, 10) : null;
          if (resolvedTableNumber == null && game.table_id) {
              const { data: gameTable, error: gameTableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('table_number')
                  .eq('id', game.table_id)
                  .maybeSingle();
              if (gameTableErr) console.error('[tables/dealer-scan] table number lookup failed:', gameTableErr.message || gameTableErr);
              resolvedTableNumber = gameTable?.table_number ?? null;
          }

          broadcastTableSync({
              venueId: venue_id,
              tableNumber: resolvedTableNumber,
              reason: 'dealer_scan_in',
          });

          return res.status(200).json({
              success: true,
              data: {
                  dealer_name: staff.display_name,
                  dealer_role: staff.role,
                  table_number: resolvedTableNumber,
                  game_type: game.game_type,
                  stakes: game.stakes,
              }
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
