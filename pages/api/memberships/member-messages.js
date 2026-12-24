/**
 * Member Texts settings (2026-12-14, Phase 5)
 *
 * GET  /api/commander/memberships/member-messages?venue_id
 *        The room's member text settings and how many texts went out in the
 *        last 7 days by kind (counts only; no phone numbers, no text).
 *        Staff who can see member rewards (CASHIER_VIEW_ROLES).
 * POST /api/commander/memberships/member-messages
 *        { venue_id, settings: { enabled, almost_next_tier, tier_up, expiring,
 *          near_tier_hours, quiet_start, quiet_end, cooldown_hours } }   manager
 *
 * Stored in commander_venue_settings.desk_customization.tc_config.member_messages
 * with the room's optimistic desk write (a stale page gets 409). Off by default.
 * The sends themselves run from pages/api/internal/member-messages.js.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, hasRole, MANAGER_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { readMemberMessageSettings, normalizeMemberMessageSettings, MEMBER_MESSAGE_KINDS } from '../../../src/lib/commander/memberMessages';

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/member-messages'));
  }
  return _supabase;
}

async function readRow(venueId) {
  const { data, error } = await db().from('commander_venue_settings')
    .select(DESK_VERSION_COLUMNS).eq('venue_id', Number(venueId)).maybeSingle();
  if (error) throw error;
  return data;
}

async function weekCounts(venueId) {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const { rows } = await readAllPages(() => db().from('commander_member_message_log')
    .select('id, kind, status')
    .eq('venue_id', Number(venueId))
    .gte('claimed_at', since), { maxRows: 20000 });
  const sent = Object.fromEntries(MEMBER_MESSAGE_KINDS.map((k) => [k, 0]));
  let notSent = 0;
  for (const r of rows) {
    if (r.status === 'sent' && r.kind in sent) sent[r.kind] += 1;
    else if (r.status === 'skipped' || r.status === 'retry') notSent += 1;
  }
  return { sent, not_sent: notSent };
}

// Auth: STAFF (guardStaff + denyCrossVenue; reads need a rewards-view role, writes a manager)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const venueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venueId || !/^[1-9]\d{0,15}$/.test(String(venueId))) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Membership')) return;

    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Texts')) return;
      const row = await readRow(venueId);
      let counts = null;
      try { counts = await weekCounts(venueId); } catch { counts = null; }
      return sendOk(res, {
        settings: readMemberMessageSettings(row?.desk_customization),
        last_7_days: counts,
        can_edit: hasRole(staff, MANAGER_ROLES),
      });
    }

    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Member Texts')) return;
    const { value, error } = normalizeMemberMessageSettings(req.body?.settings);
    if (error) return res.status(400).json({ success: false, error });
    const row = await readRow(venueId);
    const saved = await patchDeskKeyIfUnchanged(db(), {
      venueId, readRow: row || null, path: ['tc_config', 'member_messages'], value, updatedBy: staff.id || null,
    });
    if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (saved.error) throw saved.error;
    await logAction({ action: 'member_messages_settings_update', category: 'settings' }, {
      venueId, staffId: staff.id, targetType: 'commander_venue_settings', targetId: String(venueId), metadata: value, req,
    });
    return sendOk(res, { settings: value });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Member Text Settings Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
