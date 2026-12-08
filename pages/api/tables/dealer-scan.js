/**
 * Dealer Scan-In API
 * POST: Scan QR code to assign dealer to a table/game
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { guardStaff } from '../../../src/lib/commander/auth';
import { resolveFloorCaller, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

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

      // 2026-12-08 (security wave F3.8): the room used to come from the
      // request body and was never compared to the caller. It now comes from
      // the caller: a staff session, or a device credential paired with the
      // room (a table tablet may assign the dealer at its own table only).
      let caller;
      if (req.headers[DEVICE_CREDENTIAL_HEADER] && !req.headers['x-staff-session']) {
          caller = await resolveFloorCaller(req, getSupabase());
          if (caller.kind !== 'device') {
              const refusal = caller.error
                  || { status: 401, code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' };
              return res.status(refusal.status || 401).json({ success: false, error: refusal });
          }
      } else {
          const staff = await guardStaff(req, res);
          if (!staff) return;
          caller = { kind: 'staff', staff, venue_id: staff.venue_id };
      }

      try {
          const { venue_id: bodyVenueId, qr_code, game_id } = req.body || {};
          let { table_number } = req.body || {};
          const venue_id = caller.venue_id;
          // A request that names another room is refused, not silently re-pointed.
          if (bodyVenueId !== undefined && bodyVenueId !== null && bodyVenueId !== ''
              && denyCrossVenue(res, { venue_id }, { venue_id: bodyVenueId }, 'Table')) return;
          if (!qr_code) {
              return res.status(400).json({ success: false, error: 'QR Code Is Required' });
          }
          if (caller.kind === 'device' && caller.device.kind === 'tablet') {
              if (game_id || (table_number !== undefined && table_number !== null && table_number !== ''
                  && Number(table_number) !== caller.device.table_number)) {
                  return res.status(403).json({
                      success: false,
                      error: { code: 'WRONG_TABLE', message: 'This Tablet Is Paired With A Different Table' }
                  });
              }
              table_number = caller.device.table_number;
          }

          // Look up dealer by QR code
          const { data: staffList, error: staffListErr } = await getSupabase()
              .from('commander_staff')
              .select('id, display_name, role, venue_id')
              .eq('qr_code', qr_code)
              .eq('venue_id', venue_id)
              .eq('is_active', true)
              .limit(1);
          if (staffListErr) throw staffListErr;

          let staff = staffList?.[0];

          // Fallback: check commander_members QR code
          if (!staff) {
              const { data: memberList, error: memberListErr } = await getSupabase()
                  .from('commander_members')
                  .select('id')
                  .eq('qr_code', qr_code)
                  .eq('venue_id', venue_id)
                  .limit(1);
              if (memberListErr) throw memberListErr;

              if (memberList?.[0]) {
                  const { data: linkedStaff, error: linkedStaffErr } = await getSupabase()
                      .from('commander_staff')
                      .select('id, display_name, role, venue_id')
                      .eq('member_id', memberList[0].id)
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

          if (!['dealer', 'floor', 'manager', 'owner'].includes(staff.role)) {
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
                  .eq('table_number', parseInt(table_number))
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
          let resolvedTableNumber = table_number ? parseInt(table_number) : null;
          if (resolvedTableNumber == null && game.table_id) {
              const { data: gameTable, error: gameTableErr } = await getSupabase()
                  .from('commander_tables')
                  .select('table_number')
                  .eq('id', game.table_id)
                  .maybeSingle();
              if (gameTableErr) console.error('[tables/dealer-scan] table number lookup failed:', gameTableErr.message || gameTableErr);
              resolvedTableNumber = gameTable?.table_number ?? null;
          }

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
