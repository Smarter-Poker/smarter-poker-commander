// @ts-check
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { requireDeskGameSigner } from '../../../src/lib/commander/deskGameSigner';
import { floorTransaction, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Closing A Waitlist')) return;
    const { venue_id = staff.venue_id, game_type, stakes, staff_pin, request_id } = req.body || {};
    if (denyCrossVenue(res, staff, { venue_id }, 'Waitlist')) return;
    if (!isFloorRequestId(request_id)) return invalidRequestId(res);
    if (typeof game_type !== 'string' || !game_type.trim() || typeof stakes !== 'string') {
      return res.status(400).json({ success: false, error: 'Choose A Waitlist Game' });
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('waitlist/close-game'));
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId: venue_id, pin: staff_pin });
    if (!signer) return;
    return await floorTransaction(res, request_id, (/** @type {string} */ key) => db.rpc('commander_close_waitlist_interest', {
      p_venue: venue_id, p_game_type: game_type.trim(), p_stakes: stakes.trim(),
      p_staff: signer.id, p_request_id: key, p_keep_if_running: false,
    }));
  } catch (/** @type {any} */ error) {
    console.warn('[Waitlist] Game close failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: 'Waitlist Closure Could Not Be Confirmed. Retry With The Same Request.' });
  }
}
