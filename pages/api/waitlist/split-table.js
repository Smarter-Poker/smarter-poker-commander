// @ts-check
/**
 * POST /api/commander/waitlist/split-table
 * The reverse of a merge: one table of a game that runs on several becomes
 * its own game under a new name the room can deal. Its feeder links are
 * removed, the tables that fed it attach to the table it fed, and everyone
 * waiting stays with the original game.
 *
 * Body: { venue_id?, table_number, new_game_type, new_stakes, staff_pin, request_id }
 * Data: { game_types, game_type, stakes, label, table_number, game_id, from_game_type, from_stakes,
 *         remaining_tables, relinked_tables, main_table, feeder_tables, waiting_kept, signed_by, signed_by_name }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, denyUnlessRole, SUPERVISOR_ROLES, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { requireDeskGameSigner } from '../../../src/lib/commander/deskGameSigner';
import { floorTransaction, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { gameLabelFromParts } from '../../../src/lib/commander/waitlistGameChoices';
import { readGameName, readTableNumber } from '../../../src/lib/commander/waitlistRename';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Splitting A Table Out')) return;
    const body = req.body || {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist')) return;
    if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
    const table = readTableNumber(body.table_number);
    if (table === null) return res.status(400).json({ success: false, error: 'Choose A Table To Split Out' });
    const to = readGameName(body.new_game_type, body.new_stakes);
    if (!to) return res.status(400).json({ success: false, error: 'Enter A Game And Its Stakes' });
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('waitlist/split-table'));
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId, pin: body.staff_pin });
    if (!signer) return;
    // A split renames a game in play and changes must-move links; both are supervisor work everywhere else.
    if (denyUnlessRole(res, signer, SUPERVISOR_ROLES, 'Splitting A Table Out')) return;
    return await floorTransaction(res, body.request_id, (/** @type {string} */ key) => db.rpc('commander_waitlist_split_table', {
      p_venue: Number(venueId), p_key: key, p_signer: signer.id, p_table: table,
      p_new_type: to.type, p_new_stakes: to.stakes, p_new_label: gameLabelFromParts(to.type, to.stakes),
    }));
  } catch (/** @type {any} */ error) {
    console.warn('[Waitlist] Table split failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: 'The Split Could Not Be Confirmed. Retry With The Same Request.' });
  }
}
