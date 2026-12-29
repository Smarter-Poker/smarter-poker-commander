// @ts-check
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardStaff } from '../../../src/lib/commander/auth';
import { checkDeviceCredential, DEVICE_CREDENTIAL_HEADER } from '../../../src/lib/commander/deviceCredential';
import { floorTransaction, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastDealerRotationSync } from '../../../src/lib/commander/dealerRotationSync';
import { rerouteOpenServiceRequestsOnSeatMove } from '../../../src/lib/commander/serviceRequestReroute';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff || denyUnlessRole(res, staff, [...SUPERVISOR_ROLES, 'dealer'], 'End Game')) return;
    const { table_id, table_number, game_id, request_id } = req.body || {};
    if (!isFloorRequestId(request_id)) return invalidRequestId(res);
    if (!isFloorRequestId(table_id) || !isFloorRequestId(game_id) || !Number.isSafeInteger(table_number) || table_number < 1) {
      return res.status(400).json({ success: false, error: 'Select A Cash Game At This Table' });
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('dealer/end-game'));
    if (String(staff.role).toLowerCase() === 'dealer') {
      const { device, error } = await checkDeviceCredential(req.headers[DEVICE_CREDENTIAL_HEADER], db);
      if (error) return res.status(error.status || 403).json({ success: false, error });
      if (device?.kind !== 'tablet' || Number(device.table_number) !== table_number || String(device.venue_id) !== String(staff.venue_id)) {
        return res.status(403).json({ success: false, error: 'Use The Tablet Paired To This Table' });
      }
    }
    let committed = false;
    const result = await floorTransaction(res, request_id, async (/** @type {string} */ key) => {
      const answer = await db.rpc('commander_tablet_end_cash_game', {
        p_venue: staff.venue_id, p_table: table_id, p_table_number: table_number, p_game: game_id, p_staff: staff.id, p_key: key,
      });
      committed = !answer?.error;
      return answer;
    });
    if (committed) {
      await rerouteOpenServiceRequestsOnSeatMove(db, {
        venueId: staff.venue_id,
        moves: [{
          fromTableNumber: table_number,
          fromSeatNumber: null,
          toTableNumber: null,
          toSeatNumber: null,
        }],
        reason: 'dealer_end_cash_game',
      });
      await broadcastDealerRotationSync({ venueId: staff.venue_id, reason: 'game_ended' });
    }
    return result;
  } catch (/** @type {any} */ err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Could Not End Game. Refresh And Retry.' });
  }
}
