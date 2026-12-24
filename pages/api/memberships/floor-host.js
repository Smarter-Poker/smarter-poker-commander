/**
 * Floor Host settings (Phase 4, 2026-12-14): the host alert tier and sister
 * clubs, shown on Membership Plans.
 *
 * GET  ?venue_id=N
 *   Managers: rewards state, tier options, the host alert tier. Owners also
 *   get the sister-club links (linked / waiting / invited) with room names.
 * POST { venue_id, action: 'host_alert_tier', tier: 'off'|'Gold'|'Platinum'|'VIP'|'Tier5'|null }   manager
 *   null returns to the default (the program's top tier).
 * POST { venue_id, action: 'sister_add' | 'sister_remove', sister_venue_id }   owner only
 *   A link is mutual only when the other room's owner adds this room too.
 *
 * Both settings live in commander_venue_settings.desk_customization:
 * tc_config.vip_host_alert_tier (setDeskKey) and reward_reciprocity
 * (patchDeskKeyIfUnchanged, so two saves cannot erase each other).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { DESK_CONFLICT_BODY, DESK_VERSION_COLUMNS, patchDeskKeyIfUnchanged, setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { getActiveRewardTierFields } from '../../../src/lib/commander/venueRewards';
import { HOST_ALERT_SETTING, HOST_ALERT_TIERS, hostAlertThresholdRank, readHostAlertSetting } from '../../../src/lib/commander/hostAlerts';
import { MAX_SISTER_CLUBS, RECIPROCITY_KEY, __resetSisterCache, readSisterIds, sisterLinkStatuses } from '../../../src/lib/commander/sisterClubs';

const VENUE = /^[1-9]\d{0,15}$/;
const OWNER_ROLES = ['owner'];

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/floor-host'));
  }
  return _supabase;
}

async function readSettingsRow(venueId) {
  const { data, error } = await db().from('commander_venue_settings').select(DESK_VERSION_COLUMNS).eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function sisterRows(venueId, desk) {
  const own = readSisterIds(desk);
  const { data: inviters, error } = await db().from('commander_venue_settings')
    .select('venue_id')
    .contains('desk_customization', { [RECIPROCITY_KEY]: { sister_venue_ids: [venueId] } })
    .limit(50);
  if (error) throw error;
  const rows = sisterLinkStatuses(venueId, own, (inviters || []).map((r) => r.venue_id));
  if (!rows.length) return [];
  const { data: venues, error: vErr } = await db().from('poker_venues').select('id, name, city, state')
    .in('id', rows.map((r) => r.venue_id)).limit(60);
  if (vErr) throw vErr;
  const byId = new Map((venues || []).map((v) => [Number(v.id), v]));
  return rows.map((r) => {
    const v = byId.get(r.venue_id);
    return { ...r, name: v?.name || `Club ${r.venue_id}`, place: [v?.city, v?.state].filter(Boolean).join(', ') };
  });
}

async function getSettings(res, staff, venueId) {
  const sb = db();
  const [row, rulesRes] = await Promise.all([
    readSettingsRow(venueId),
    sb.from('commander_venue_reward_rules').select('*').eq('venue_id', venueId).maybeSingle(),
  ]);
  if (rulesRes.error) throw rulesRes.error;
  const rules = rulesRes.data || null;
  const desk = row?.desk_customization || {};
  const tierCount = rules?.tier_count || 4;
  const tiers = getActiveRewardTierFields(tierCount)
    .filter((f) => f.rank > 1)
    .map((f) => ({ tier: f.tier, label: String(rules?.[f.labelKey] || f.defaultLabel) }));
  const isOwner = hasRole(staff, OWNER_ROLES);
  return sendOk(res, {
    rewards_enabled: Boolean(rules?.enabled),
    tiers,
    host_alert_tier: readHostAlertSetting(desk),
    host_alert_rank: hostAlertThresholdRank(desk, tierCount),
    is_owner: isOwner,
    max_sister_clubs: MAX_SISTER_CLUBS,
    sisters: isOwner ? await sisterRows(venueId, desk) : null,
  });
}

async function post(req, res, staff, venueId) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.action === 'host_alert_tier') {
    const tier = body.tier === null || body.tier === undefined || body.tier === '' ? null : body.tier;
    if (tier !== null && tier !== 'off' && !HOST_ALERT_TIERS.includes(tier)) {
      return res.status(400).json({ success: false, error: 'Choose A Tier Or Off' });
    }
    const out = await setDeskKey(db(), { venueId, path: ['tc_config', HOST_ALERT_SETTING], value: tier, updatedBy: staff.id });
    if (out.error) throw out.error;
    try {
      await recordStaffAction({
        staff, req, category: 'settings', action: 'host_alert_tier_update', targetType: 'venue_settings',
        targetId: String(venueId), targetName: 'Host Alerts', changes: { [HOST_ALERT_SETTING]: tier },
        message: 'Updated Host Alert Tier', detail: tier === null ? 'Top Tier' : tier,
      });
    } catch { /* audit is best-effort */ }
    return sendOk(res, { host_alert_tier: tier });
  }

  if (body.action === 'sister_add' || body.action === 'sister_remove') {
    if (denyUnlessRole(res, staff, OWNER_ROLES, 'Sister Clubs')) return undefined;
    const raw = String(body.sister_venue_id ?? '');
    if (!VENUE.test(raw) || Number(raw) === venueId) {
      return res.status(400).json({ success: false, error: 'Enter Another Club ID' });
    }
    const sisterId = Number(raw);
    const row = await readSettingsRow(venueId);
    const current = readSisterIds(row?.desk_customization);
    let next;
    if (body.action === 'sister_add') {
      if (current.includes(sisterId)) return sendOk(res, { sister_venue_ids: current });
      if (current.length >= MAX_SISTER_CLUBS) {
        return res.status(409).json({ success: false, error: `Up To ${MAX_SISTER_CLUBS} Sister Clubs` });
      }
      const { data: venue, error: vErr } = await db().from('poker_venues').select('id').eq('id', sisterId).maybeSingle();
      if (vErr) throw vErr;
      if (!venue) return res.status(404).json({ success: false, error: 'No Club Has That ID' });
      next = [...current, sisterId];
    } else {
      next = current.filter((id) => id !== sisterId);
    }
    const out = await patchDeskKeyIfUnchanged(db(), {
      venueId,
      readRow: row,
      path: [RECIPROCITY_KEY],
      value: { sister_venue_ids: next },
      updatedBy: staff.id,
    });
    if (out.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (out.error) throw out.error;
    __resetSisterCache();
    try {
      await recordStaffAction({
        staff, req, category: 'settings', action: body.action === 'sister_add' ? 'sister_club_add' : 'sister_club_remove',
        targetType: 'venue_settings', targetId: String(sisterId), targetName: 'Sister Clubs',
        changes: { sister_venue_ids: next },
        message: body.action === 'sister_add' ? 'Opted In To A Sister Club' : 'Removed A Sister Club',
        detail: `Club ${sisterId}`,
      });
    } catch { /* audit is best-effort */ }
    return sendOk(res, { sister_venue_ids: next });
  }

  return res.status(400).json({ success: false, error: 'Unknown Action' });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
  try {
    const staff = await guardStaff(req, res);
    if (!staff) return;
    const rawVenue = String((req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id ?? '');
    if (!VENUE.test(rawVenue)) return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
    const venueId = Number(rawVenue);
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Floor Host Settings')) return;
    if (req.method === 'GET') return await getSettings(res, staff, venueId);
    return await post(req, res, staff, venueId);
  } catch (err) {
    reportApiError(err, req);
    return res.status(500).json({ success: false, error: 'Floor Host Settings Unavailable' });
  }
}

function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
