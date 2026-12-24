/**
 * POST /api/commander/waitlist/merge-game
 * One game under two names on the desk becomes one list. Running games, their
 * tables and everyone waiting come under a single name in one transaction, the
 * merged line follows the time each player joined, and an optional main table
 * takes every other table of the game as its feeder.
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
import { gameLabelFromParts, waitlistGameKey } from '../../../src/lib/commander/waitlistGameChoices';
import { readMainTable } from '../../../src/lib/commander/waitlistMerge';

const part = value => (typeof value === 'string' ? value.trim() : '');

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardWriteStaff(req, res);
    if (!staff || denyUnlessAnyPermission(res, staff, WAITLIST_FLOOR_KEYS, 'Merging Waitlist Games')) return;
    const body = req.body || {};
    const venueId = body.venue_id ?? staff.venue_id;
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist')) return;
    if (!isFloorRequestId(body.request_id)) return invalidRequestId(res);
    const from = { type: part(body.from_game_type).toUpperCase(), stakes: part(body.from_stakes) };
    const into = { type: part(body.into_game_type).toUpperCase(), stakes: part(body.into_stakes) };
    if (!from.type || !into.type || typeof body.from_stakes !== 'string' || typeof body.into_stakes !== 'string') {
      return res.status(400).json({ success: false, error: 'Choose Two Waitlist Games' });
    }
    if (waitlistGameKey(from.type, from.stakes) === waitlistGameKey(into.type, into.stakes)) {
      return res.status(400).json({ success: false, error: 'Choose A Different Game To Merge Into' });
    }
    const main = readMainTable(body.main_table);
    if (!main.ok) return res.status(400).json({ success: false, error: 'Choose A Table Number For The Main Game' });
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('waitlist/merge-game'));
    const signer = await requireDeskGameSigner({ supabase: db, res, staff, venueId, pin: body.staff_pin });
    if (!signer) return;
    // Merging renames a game in play and can link its tables: supervisor work, unless the room chose otherwise
    // (desk_customization.mergeRoles). The answer carries request_id and undo_until for POST /waitlist/undo-merge.
    if (denyUnlessRole(res, signer, await loadMergeRoles(db, venueId), 'Merging Waitlist Games')) return;
    return await floorTransaction(res, body.request_id, key => db.rpc('commander_waitlist_merge_games', {
      p_venue: Number(venueId), p_key: key, p_signer: signer.id,
      p_from_type: from.type, p_from_stakes: from.stakes, p_from_label: gameLabelFromParts(from.type, from.stakes),
      p_into_type: into.type, p_into_stakes: into.stakes, p_into_label: gameLabelFromParts(into.type, into.stakes),
      p_main_table: main.value,
    }));
  } catch (error) {
    console.warn('[Waitlist] Game merge failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: 'The Merge Could Not Be Confirmed. Retry With The Same Request.' });
  }
}
