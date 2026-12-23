import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessAnyPermission, denyUnlessRole, SUPERVISOR_ROLES, WAITLIST_FLOOR_KEYS } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { requireDeskGameSigner } from '../../../src/lib/commander/deskGameSigner';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { floorStepKey, floorRejection, invalidRequestId, isFloorRequestId } from '../../../src/lib/commander/floorOperationServer';
import { withCustomGameName } from '../../../src/lib/commander/customGameName';
import { gameLabelFromParts } from '../../../src/lib/commander/waitlistGameChoices';

let database;
function getDatabase() {
  return database ||= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('waitlist/open-game'));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  try {
    const staff = await guardWriteStaff(req, res);
    if (!staff) return;
    const body = req.body || {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist Game')) return;
    if (denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Opening A Waitlist Game')) return;
    if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
    const game = typeof body.game_type === 'string' ? body.game_type.trim().toUpperCase() : '';
    const stakes = typeof body.stakes === 'string' ? body.stakes.trim() : '';
    const label = gameLabelFromParts(game, stakes);
    if (!game || !stakes || game.includes('::') || label.length > 60) {
      return res.status(400).json({ success: false, error: 'Enter A Game And Stakes Of Up To 60 Characters' });
    }
    const table = body.table_number ?? null;
    if (table !== null && (!Number.isSafeInteger(table) || table < 1 || table > 2147483647)) {
      return res.status(400).json({ success: false, error: 'Enter A Positive Whole Table Number' });
    }
    // A physical table start keeps the same supervisor authorization as POST /games.
    if (table !== null && denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Opening A Game')) return;
    const db = getDatabase();
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId, pin: body.staff_pin });
    if (!signer) return;
    if (table !== null && denyUnlessRole(res, signer, SUPERVISOR_ROLES, 'Opening A Game')) return;
    const { data, error } = await withCustomGameName(() => db.rpc('commander_waitlist_open_game', {
      p_venue: Number(venueId), p_key: body.request_id, p_signer: signer.id, p_type: game, p_stakes: stakes,
      p_label: label, p_table: table, p_floor_key: floorStepKey(body.request_id, 'open-table'),
    }), { db, venueId, signer, gameType: game, stakes });
    if (error) {
      const rejected = floorRejection(error);
      if (rejected) return res.status(rejected.status).json({ success: false, error: rejected.error });
      throw new Error('Open Game Transaction Failed');
    }
    if (!data || !Array.isArray(data.game_types)) throw new Error('Open Game Transaction Unconfirmed');
    return res.json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: 'Could Not Confirm Opening The Waitlist Game' });
  }
}
