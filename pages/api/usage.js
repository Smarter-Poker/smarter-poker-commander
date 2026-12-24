/**
 * Screen Usage API
 * POST /api/commander/usage { screen }         any staff: record one screen open
 * POST /api/commander/usage { screen, visit: true }  any staff: record one visit
 *      to a screen in VISIT_TRACKED_SCREENS (Marketplace), every time it opens
 * POST /api/commander/usage { tool }          any staff: a display tournament tool
 *      was shown (src/lib/commander/toolUsage.js; the browser sends it once a day)
 * GET  /api/commander/usage?venue_id=N&days=30  manager: ranked screens, the
 *      visit count of each tracked screen, and per-tool tournament usage
 *
 * Stores one commander_system_log row (action `screen_view`) per screen, per
 * device, per day (the browser de-duplicates), and one row (action
 * `screen_visit`) per open of a tracked screen. No player data.
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../src/lib/commander/pagedRead';
import { TOOL_USE_ACTION, TOOL_SEEN_ACTION, isSeenTool, summarizeToolUsage } from '../../src/lib/commander/toolUsage';
import { USAGE_ACTION, VISIT_ACTION, isVisitTrackedScreen, normalizeScreenPath, summarizeScreenUsage, summarizeScreenVisits } from '../../src/lib/commander/screenUsage';

let _supabase;
const getSupabase = () => {
  // The shared client substitutes the anon key for a missing one; requireServiceRoleKey refuses instead.
  if (!_supabase) _supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('usage'));
  return _supabase;
};

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.default)) return;
  try {
    if (req.method === 'POST') {
      const staff = await guardStaff(req, res);
      if (!staff) return;
      // A tournament tool shown on a staff screen (once per tool per device per day).
      if (req.body?.tool !== undefined) {
        const tool = typeof req.body.tool === 'string' ? req.body.tool : '';
        if (!isSeenTool(tool)) {
          return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Unknown Tournament Tool' } });
        }
        const { error: toolErr } = await getSupabase().from('commander_system_log').insert({
          venue_id: staff.venue_id,
          action: TOOL_SEEN_ACTION,
          details: { tool, role: staff.role || null },
          performed_by_name: 'tool',
        });
        if (toolErr) throw toolErr;
        return res.status(201).json({ success: true });
      }
      const screen = normalizeScreenPath(req.body?.screen);
      if (!screen || screen.length > 120) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Screen Required' } });
      }
      const visit = req.body?.visit === true;
      if (visit && !isVisitTrackedScreen(screen)) {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Visits Are Not Counted For This Screen' } });
      }
      const { error } = await getSupabase().from('commander_system_log').insert({
        venue_id: staff.venue_id,
        action: visit ? VISIT_ACTION : USAGE_ACTION,
        details: { screen, role: staff.role || null },
        performed_by_name: 'screen',
      });
      if (error) throw error;
      return res.status(201).json({ success: true });
    }

    if (req.method === 'GET') {
      const staff = await guardManager(req, res);
      if (!staff) return;
      const venueId = parseInt(req.query.venue_id ?? staff.venue_id, 10);
      if (!Number.isInteger(venueId)) {
        return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'Venue ID Required' } });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
      const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 30));
      const since = new Date(Date.now() - days * 86400000).toISOString();
      const sb = getSupabase();
      const [{ rows: data }, { rows: visitRows }, { rows: toolRows }] = await Promise.all([
        readAllPages(
          () => sb
            .from('commander_system_log')
            .select('id, details')
            .eq('venue_id', venueId)
            .eq('action', USAGE_ACTION)
            .gte('created_at', since),
          { maxRows: 50000 }
        ),
        readAllPages(
          () => sb
            .from('commander_system_log')
            .select('id, details, created_at')
            .eq('venue_id', venueId)
            .eq('action', VISIT_ACTION)
            .gte('created_at', since),
          { maxRows: 50000 }
        ),
        readAllPages(
          () => sb
            .from('commander_system_log')
            .select('id, action, details, created_at')
            .eq('venue_id', venueId)
            .in('action', [TOOL_USE_ACTION, TOOL_SEEN_ACTION])
            .gte('created_at', since),
          { maxRows: 50000 }
        ),
      ]);
      return res.status(200).json({ success: true, data: { days, screens: summarizeScreenUsage(data || []), visits: summarizeScreenVisits(visitRows || []), tools: summarizeToolUsage(toolRows || []) } });
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[usage] report failed:', _e?.message || _e); }
    console.warn('[usage] error:', err);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Record Usage' } });
  }
}
