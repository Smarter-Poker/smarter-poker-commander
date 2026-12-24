/**
 * POST /api/commander/waitlist/rename-game
 * Renames one game of the waitlist desk everywhere at once: every table
 * running it, everyone waiting or called for it and its name on the board
 * change in one transaction. A game in play can be renamed (the name must be
 * one the room can deal, or a manager signs it onto the room's game list); a name that is already on the board is refused,
 * because joining two games is a merge.
 *
 * Body: { venue_id?, game_type, stakes, new_game_type, new_stakes, staff_pin, request_id }
 * Data: { game_types, game_type, stakes, label, renamed_waiting, renamed_tables, signed_by, signed_by_name }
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
import { withCustomGameName } from '../../../src/lib/commander/customGameName';
import { readGameName } from '../../../src/lib/commander/waitlistRename';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Renaming A Waitlist Game')) return;
    const body = req.body || {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist')) return;
    if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
    const from = readGameName(body.game_type, body.stakes);
    if (!from) return res.status(400).json({ success: false, error: 'Choose A Waitlist Game' });
    const to = readGameName(body.new_game_type, body.new_stakes);
    if (!to) return res.status(400).json({ success: false, error: 'Enter A Game And Its Stakes' });
    if (from.type === to.type && from.stakes === to.stakes) {
      return res.status(400).json({ success: false, error: 'Enter A Different Name For The Game' });
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('waitlist/rename-game'));
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId, pin: body.staff_pin });
    if (!signer) return;
    // A rename can change a game in play and its tables; that is supervisor work everywhere else.
    if (denyUnlessRole(res, signer, SUPERVISOR_ROLES, 'Renaming A Waitlist Game')) return;
    return await floorTransaction(res, body.request_id, key => withCustomGameName(() => db.rpc('commander_waitlist_rename_game', {
      p_venue: Number(venueId), p_key: key, p_signer: signer.id,
      p_type: from.type, p_stakes: from.stakes,
      p_new_type: to.type, p_new_stakes: to.stakes, p_new_label: gameLabelFromParts(to.type, to.stakes),
    }), { db, venueId, signer, gameType: to.type, stakes: to.stakes, from }));
  } catch (error) {
    console.warn('[Waitlist] Game rename failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: 'The Rename Could Not Be Confirmed. Retry With The Same Request.' });
  }
}
