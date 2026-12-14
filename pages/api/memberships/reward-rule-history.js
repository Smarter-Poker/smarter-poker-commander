/**
 * Reward rule version history (2026-12-14, Phase 4).
 *
 * Every save of commander_venue_reward_rules (rewards rules and loyalty
 * settings) is recorded by a database trigger as a version holding the row it
 * replaced, the fields that changed and who changed them; the last 50 per venue
 * are kept.
 *
 * GET  ?venue_id                                   the versions, newest first
 * POST { action: 'restore', venue_id, version_id, expected_revision }   manager:
 *      writes that version's values back under the same revision check the
 *      rules editor uses; the restore itself becomes a new version.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasRole, denyUnlessRole, MANAGER_ROLES, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { DEFAULT_REWARD_RULES } from '../../../src/lib/commander/venueRewards';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VENUE = /^[1-9]\d{0,15}$/;

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/reward-rule-history'));
  }
  return _supabase;
}

async function listVersions(res, staff, venueId) {
  const { data, error } = await db().from('commander_venue_reward_rule_versions')
    .select('id, created_at, created_by_name, changed_via, restored_from, changes, replaced_revision, new_revision')
    .eq('venue_id', Number(venueId))
    .order('seq', { ascending: false })
    .limit(50);
  if (error) throw error;
  return sendOk(res, { versions: data || [], can_restore: hasRole(staff, MANAGER_ROLES) });
}

async function restore(req, res, staff, venueId) {
  if (!hasRole(staff, MANAGER_ROLES)) return res.status(403).json({ success: false, error: 'Manager Role Required' });
  const versionId = String(req.body?.version_id || '');
  const expected = String(req.body?.expected_revision || '');
  if (!UUID.test(versionId) || !UUID.test(expected)) {
    return res.status(400).json({ success: false, error: 'Choose A Version To Restore' });
  }
  const actorId = UUID.test(String(staff.id || '')) ? staff.id : null;
  const actorName = String(staff.display_name || staff.name || 'Manager').slice(0, 120);
  const { data, error } = await db().rpc('commander_reward_rules_restore', {
    p_venue: Number(venueId),
    p_version: versionId,
    p_expected_revision: expected,
    p_actor: actorId,
    p_actor_name: actorName,
  });
  if (error) {
    if (error.code === '22023') return res.status(409).json({ success: false, error: error.message });
    if (error.code === '23514') {
      return res.status(409).json({ success: false, error: 'That Version No Longer Passes The Current Rules Checks' });
    }
    throw error;
  }
  await logAction({ action: 'rewards_rules_restore', category: 'settings' }, {
    venueId,
    staffId: actorId,
    targetType: 'commander_venue_reward_rules',
    targetId: String(venueId),
    metadata: { version_id: versionId, new_revision: data?.rules?.revision || null },
    req,
  });
  return sendOk(res, { rules: { ...DEFAULT_REWARD_RULES, ...(data?.rules || {}) }, restored_from: versionId });
}

// Auth: STAFF (guardStaff + denyCrossVenue; any desk role may read the history, only a manager may restore)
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
    const venueId = String((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id || '');
    if (!VENUE.test(venueId) || !Number.isSafeInteger(Number(venueId))) {
      return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Rewards')) return;
    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Rewards History')) return;
      return await listVersions(res, staff, venueId);
    }
    if (req.body?.action !== 'restore') return res.status(400).json({ success: false, error: 'Unknown Action' });
    return await restore(req, res, staff, venueId);
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Rewards History Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
