// @ts-check
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!['GET', 'POST'].includes(req.method)) return res.status(405).end();
    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (staff.role !== 'owner') return res.status(403).json({ error: 'Club Owner Access Required' });
    const input = (req.method === 'GET' ? req.query : req.body) || {};
    if (denyCrossVenue(res, staff, input, 'Test batch')) return;
    if (typeof input.batch !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.batch)) return res.status(400).json({ error: 'Invalid Batch' });
    if (req.method === 'POST' && !/^[a-f0-9]{32}$/.test(input.confirm || '')) return res.status(400).json({ error: 'Preview The Batch First' });
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', requireServiceRoleKey('test-batches'));
    const { data, error } = await db.rpc('commander_test_batch_review', {
      p_venue: staff.venue_id, p_operator: String(staff.id || staff.user_id), p_batch: input.batch,
      p_confirm: req.method === 'POST' ? input.confirm : null,
    });
    if (error) return res.status(error.code === 'P0001' ? 409 : 503).json({ error: error.code === 'P0001' ? 'Batch Changed Or Still Active. Refresh The Preview.' : 'Batch Review Unavailable' });
    return res.status(200).json({ success: true, data });
  } catch {
    return res.status(503).json({ error: 'Batch Review Unavailable' });
  }
}
