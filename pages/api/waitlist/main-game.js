// @ts-check
/**
 * POST /api/commander/waitlist/main-game
 * Names the main table of one game from the waitlist desk. Every other table
 * running that game becomes its feeder; with no table, the links are cleared.
 * The feeder list is never stored: it is the feeder tables' players in the
 * order they sat down (GET /games/must-move-status).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, denyUnlessRole, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { loadMergeRoles } from '../../../src/lib/commander/waitlistMergeRoles';
import { requireDeskGameSigner } from '../../../src/lib/commander/deskGameSigner';
import { floorTransaction, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { readMainTable } from '../../../src/lib/commander/waitlistMerge';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Choosing The Main Game')) return;
    const body = req.body || {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist')) return;
    if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
    if (typeof body.game_type !== 'string' || !body.game_type.trim() || typeof body.stakes !== 'string') {
      return res.status(400).json({ success: false, error: 'Choose A Waitlist Game' });
    }
    const main = readMainTable(body.main_table);
    if (!main.ok) return res.status(400).json({ success: false, error: 'Choose A Table Number For The Main Game' });
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('waitlist/main-game'));
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId, pin: body.staff_pin });
    if (!signer) return;
    // The roles the room allows to merge games (desk_customization.mergeRoles; supervisors by default,
    // the same authority as the Must Move page).
    if (denyUnlessRole(res, signer, await loadMergeRoles(db, venueId), 'Changing Must-Move Links')) return;
    const mainTableValue = 'value' in main ? main.value : null;
    return await floorTransaction(res, body.request_id, (/** @type {string} */ key) => db.rpc('commander_waitlist_assign_main_game', {
      p_venue: Number(venueId), p_key: key, p_signer: signer.id,
      p_type: body.game_type.trim().toUpperCase(), p_stakes: body.stakes.trim(), p_main_table: mainTableValue,
    }));
  } catch (/** @type {any} */ error) {
    console.warn('[Waitlist] Main game change failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: 'The Main Game Could Not Be Confirmed. Retry With The Same Request.' });
  }
}
