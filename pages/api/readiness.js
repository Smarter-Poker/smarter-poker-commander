/**
 * Go-Live Readiness API
 * GET /api/commander/readiness?venue_id=N
 *
 * Auth: manager/owner. Returns a checklist of what this room has set up, read
 * from the database and the server's configuration (see
 * src/lib/commander/goLiveReadiness.js). Configuration checks report only
 * whether a service is connected, never a key.
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardManager } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { buildGoLiveReadiness } from '../../src/lib/commander/goLiveReadiness';
import { isSmsConfigured } from '../../src/lib/commander/sms';
import { emailConfigured } from '../../src/lib/commander/emailSender';

let _supabase;
const getSupabase = () => {
  // The shared client substitutes the anon key for a missing one; requireServiceRoleKey refuses instead.
  if (!_supabase) _supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('readiness'));
  return _supabase;
};

async function countRows(table, venueId, extra) {
  let q = getSupabase().from(table).select('id', { count: 'exact', head: true }).eq('venue_id', venueId);
  if (extra) q = extra(q);
  const { count, error } = await q;
  if (error) throw error;
  return count || 0;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  try {
    const staff = await guardManager(req, res);
    if (!staff) return;
    const venueId = parseInt(req.query.venue_id ?? staff.venue_id, 10);
    if (!Number.isInteger(venueId)) {
      return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const [tables, gameTypes, activeStaff, managersWithPin, daysClosed, displays] = await Promise.all([
      countRows('commander_tables', venueId),
      countRows('commander_game_types', venueId),
      countRows('commander_staff', venueId, (q) => q.eq('is_active', true)),
      countRows('commander_staff', venueId, (q) => q.eq('is_active', true).in('role', ['owner', 'manager']).not('pin_hash', 'is', null)),
      countRows('commander_day_closes', venueId),
      countRows('commander_table_displays', venueId),
    ]);

    const env = process.env;
    const readiness = buildGoLiveReadiness({
      tables, gameTypes, activeStaff, managersWithPin, daysClosed, displays,
      textsConfigured: isSmsConfigured(env),
      cardsConfigured: Boolean(env.STRIPE_SECRET_KEY),
      emailConfigured: emailConfigured(env),
      pushConfigured: Boolean(env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
    });
    return res.status(200).json({ success: true, data: { ...readiness, sms_configured: isSmsConfigured(env), sms_provider: 'prelude' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[readiness] report failed:', _e?.message || _e); }
    console.warn('[readiness] error:', err);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Load Readiness' } });
  }
}
