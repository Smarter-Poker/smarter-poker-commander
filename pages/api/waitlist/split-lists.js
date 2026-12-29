// @ts-check
/**
 * GET /api/commander/waitlist/split-lists?venue_id=
 * Lists that are split from their own running game: waiting or called cash
 * entries tied to a game in play under another name. Read only; the desk
 * offers Merge Game for each one.
 * Answer: { success, splits, data: { venue_id, splits } } with splits: [{ from: { game_type, stakes, label, waiting },
 *   into: { game_type, stakes, label, game_id, table_numbers } }]
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, WAITLIST_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { readCashWaitlistContext } from '../../../src/lib/commander/cashWaitlistAdmission';
import { readWaitlistPages } from '../../../src/lib/commander/readWaitlistPages';
import { splitLists } from '../../../src/lib/commander/waitlistSplits';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardStaff(req, res);
    if (!staff || denyUnlessRole(res, staff, WAITLIST_ROLES, 'The Waitlist Desk')) return;
    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' } });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Waitlist')) return;
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('waitlist/split-lists'));
    const [context, waitlist] = await Promise.all([
      readCashWaitlistContext(db, venueId),
      readWaitlistPages(() => db.from('commander_waitlist').select('id, game_id, game_type, stakes, status')
        .eq('venue_id', venueId).in('status', ['waiting', 'called']).not('game_id', 'is', null)),
    ]);
    if (waitlist.error) throw waitlist.error;
    const splits = splitLists({ ...context, waitlist: waitlist.data || [] });
    return res.status(200).json({
      success: true,
      splits,
      data: { venue_id: venueId, splits },
    });
  } catch (/** @type {any} */ error) {
    console.warn('[Waitlist] Split list scan failed', error?.code || 'UNAVAILABLE');
    return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'The Split List Check Could Not Be Completed' } });
  }
}
