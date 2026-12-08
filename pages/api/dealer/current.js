/**
 * Current Table Dealer API
 * GET /api/commander/dealer/current?table=X&venue_id=Y
 * 
 * Returns the current dealer assigned to a specific table.
 * Used by the table tablet display to show the active dealer.
 * 
 * Auth (2026-12-08): a signed-in staff session or a paired device credential
 * of the SAME room. This used to answer anyone with the dealer's name,
 * employee id and skill rating for any room named in the query string. Its
 * one caller, the dealer tablet, always holds a staff session. The employee
 * id and skill rating are no longer returned to anyone.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/current');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      if (req.method !== 'GET') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const { table, venue_id } = req.query;

      if (!table || !venue_id) {
          return res.status(400).json({ success: false, error: 'Table And Venue ID Parameters Are Required' });
      }

      const tableNum = parseInt(table, 10);
      if (!Number.isInteger(tableNum) || tableNum < 1) {
          return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
      }

      const caller = await resolveFloorCaller(req, getSupabase());
      if (caller.kind === 'error') {
          return res.status(caller.error.status).json({ success: false, error: caller.error });
      }
      if (caller.kind === 'none') {
          // An expired staff session keeps its own code so the dealer tablet
          // re-mints it silently instead of reading as signed out.
          const authError = caller.staffError
              || { status: 401, code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' };
          return res.status(authError.status || 401).json({ success: false, error: authError });
      }
      if (denyCrossVenue(res, { venue_id: caller.venue_id }, { venue_id }, 'Table')) return;
      if (caller.kind === 'device' && caller.device.kind === 'tablet' && caller.device.table_number !== tableNum) {
          return res.status(403).json({
              success: false,
              error: { code: 'WRONG_TABLE', message: 'This Tablet Is Paired With A Different Table' }
          });
      }

      try {
          const { data, error } = await getSupabase()
              .from('commander_dealer_rotations')
              .select('id, dealer_id, dealer_name, table_number, started_at')
              .eq('venue_id', venue_id)
              .eq('table_number', tableNum)
              .is('ended_at', null)
              .order('started_at', { ascending: false })
              .limit(1);

          if (error) throw error;

          const rotation = data?.[0] || null;

          if (!rotation) {
              return res.status(200).json({
                  success: true,
                  data: { dealer: null, message: 'No Dealer Assigned' }
              });
          }

          // Get dealer member details scoped to venue if available
          let dealerDetails = null;
          if (rotation.dealer_id) {
              const { data: dealerRow, error: dealerErr } = await getSupabase()
                  .from('commander_dealers')
                  .select('id, name')
                  .eq('id', rotation.dealer_id)
                  .eq('venue_id', venue_id)
                  .maybeSingle();
              if (dealerErr) console.error('[dealer/current] dealer lookup failed:', dealerErr.message || dealerErr);
              dealerDetails = dealerRow;
          }

          return res.status(200).json({
              success: true,
              data: {
                  dealer: {
                      id: rotation.dealer_id,
                      name: rotation.dealer_name || dealerDetails?.name || null,
                      started_at: rotation.started_at,
                      rotation_id: rotation.id
                  }
              }
          });
      } catch (err) {
          console.warn('Get current dealer error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
