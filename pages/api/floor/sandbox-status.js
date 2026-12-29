// @ts-check
/**
 * Floor sandbox status - GET /api/commander/floor/sandbox-status (2026-12-11)
 *
 * Read-only. Returns the facts the scheduled floor probe's guard decides on
 * (src/lib/probe/floorSandboxGuard.mjs) for the venue of the caller's own
 * signed staff session, never another venue: whether the venue is flagged
 * sandbox, whether every table, dealer and member card in it is sandbox, every
 * money/chip/time/billing count, and the live floor state. Counts only; no
 * names, no member data. Computed in one database function
 * (commander_floor_sandbox_audit, service role only).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const venueId = Number(staff.venue_id);
    if (!Number.isSafeInteger(venueId) || venueId <= 0) {
      return res.status(403).json({ success: false, error: 'Room Staff Required' });
    }
    if (req.query.venue_id !== undefined && String(req.query.venue_id) !== String(venueId)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('floor/sandbox-status'));
    const { data, error } = await db.rpc('commander_floor_sandbox_audit', { p_venue: venueId });
    if (error || !data) return res.status(503).json({ success: false, error: 'Sandbox Status Unavailable' });
    const payload = { success: true, data };
    return res.status(200).json(payload);
  } catch {
    return res.status(503).json({ success: false, error: 'Sandbox Status Unavailable' });
  }
}
