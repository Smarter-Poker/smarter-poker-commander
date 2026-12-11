/**
 * The room switch for Urgent Call Phone Alerts (on unless a manager turns it off).
 * GET /api/commander/floor-call-alerts  - any staff of the room: { enabled }
 * PUT /api/commander/floor-call-alerts  - manager or owner: { enabled: boolean }
 *
 * Stored as desk_customization.tc_config.urgent_call_phone_alerts through the
 * one desk writer (only that key changes). Read by
 * src/lib/commander/floorCallAlerts.js before any alert is sent.
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../src/lib/commander/deskCustomizationWrite';
import { ALERTS_SETTING, alertsEnabled } from '../../src/lib/commander/floorCallAlerts';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('floor-call-alerts'));
  }
  return _supabase;
}

async function readSwitch(req, res) {
  if (!applyRateLimit(req, res, LIMITS.read)) return;
  const staff = await guardStaff(req, res);
  if (!staff) return;
  const { data, error } = await getSupabase()
    .from('commander_venue_settings')
    .select('venue_id, desk_customization')
    .eq('venue_id', staff.venue_id)
    .maybeSingle();
  if (error) return res.status(500).json({ success: false, error: 'Could Not Load Phone Alert Setting' });
  const answer = { success: true, data: { enabled: alertsEnabled(data) } };
  return res.status(200).json(answer);
}

async function saveSwitch(req, res) {
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  const staff = await guardManager(req, res);
  if (!staff) return;
  const enabled = req.body && typeof req.body === 'object' ? req.body.enabled : undefined;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ success: false, error: 'Enabled Must Be True Or False' });
  }
  const saved = await setDeskKey(getSupabase(), {
    venueId: staff.venue_id,
    path: ['tc_config', ALERTS_SETTING],
    value: enabled,
    updatedBy: staff.linked_user_id || staff.user_id || null,
  });
  if (saved.error) return res.status(500).json({ success: false, error: 'Could Not Save Phone Alert Setting' });
  const answer = { success: true, data: { enabled } };
  return res.status(200).json(answer);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method === 'GET') return await readSwitch(req, res);
    if (req.method === 'PUT') return await saveSwitch(req, res);
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.warn('[floor-call-alerts] switch error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
    return undefined;
  }
}
