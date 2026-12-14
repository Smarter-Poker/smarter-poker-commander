/**
 * Tournament tool switches (2026-12-14)
 * GET /api/commander/tournaments/tool-switches  - every tool and whether it is on for the staff member's room
 * PUT /api/commander/tournaments/tool-switches  - { key, enabled } (owners and managers)
 *
 * Writes go through fn_commander_desk_patch (setDeskKey) so switching one tool
 * can never erase another room setting saved at the same moment.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  TOURNAMENT_TOOLS,
  TOURNAMENT_TOOL_KEYS,
  fetchTournamentToolSwitches,
  isToolOn,
} from '../../../src/lib/commander/tournamentToolSwitches';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('tournaments/tool-switches'));
  }
  return _supabase;
}

function describe(switches) {
  return TOURNAMENT_TOOLS.map((t) => ({ ...t, enabled: isToolOn(switches, t.key) }));
}

// Auth: STAFF on every method; PUT is owners and managers only.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'PUT') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const venueId = staff.venue_id;
    if (venueId === undefined || venueId === null || venueId === '') {
      return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Staff Session Has No Room' } });
    }

    if (req.method === 'GET') {
      const switches = await fetchTournamentToolSwitches(getSupabase(), venueId);
      const listing = { success: true, data: { tools: describe(switches), switches } };
      return res.status(200).json(listing);
    }

    if (req.method === 'PUT') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Switching Tournament Tools')) return;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const key = typeof body.key === 'string' ? body.key.trim() : '';
      if (!TOURNAMENT_TOOL_KEYS.includes(key) || typeof body.enabled !== 'boolean') {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'A Known Tool Key And enabled true Or false Are Required' } });
      }
      // Only OFF is stored; switching back on removes the key.
      const write = await setDeskKey(getSupabase(), {
        venueId,
        path: ['tournament_tools', key],
        value: body.enabled ? null : false,
        updatedBy: staff.id,
      });
      if (write.error || !write.ok) {
        console.error('[tool-switches] save failed:', write.error?.message || write.error || 'no answer');
        return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Could Not Save The Tool Switch' } });
      }
      await logAction({ action: 'tournament_tool_switch', category: 'tournament' }, {
        venueId,
        staffId: staff.id,
        targetId: key,
        targetType: 'tournament_tool',
        targetName: (TOURNAMENT_TOOLS.find((t) => t.key === key) || {}).label || key,
        changes: { key, enabled: body.enabled },
        req,
      });
      const switches = await fetchTournamentToolSwitches(getSupabase(), venueId);
      const saved = { success: true, data: { tools: describe(switches), switches } };
      return res.status(200).json(saved);
    }

    res.setHeader('Allow', ['GET', 'PUT']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[tool-switches] unexpected error:', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
