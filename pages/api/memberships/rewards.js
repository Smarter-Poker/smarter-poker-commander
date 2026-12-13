import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager, guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { hasRole, MANAGER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { DEFAULT_REWARD_RULES, parseRewardRules } from '../../../src/lib/commander/venueRewards';

const RULES_TABLE = 'commander_venue_reward_rules';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let client;
function database() {
  return client ||= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    requireServiceRoleKey('memberships/rewards'),
  );
}

function sendSuccess(res, data) {
  return res.status(200).json({ success: true, data });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'PUT'].includes(req.method)) {
    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  const reading = req.method === 'GET';
  if (!applyRateLimit(req, res, reading ? LIMITS.read : LIMITS.write)) return;
  const { venue_id, member_id } = req.query;
  if (typeof venue_id !== 'string' || !/^[1-9]\d{0,15}$/.test(venue_id) || !Number.isSafeInteger(Number(venue_id))) {
    return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
  }
  try {
    const staff = reading ? await guardStaff(req, res) : await guardManager(req, res, venue_id);
    if (!staff || denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;
    const db = database();
    if (reading && member_id !== undefined) {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Member Rewards')) return;
      if (typeof member_id !== 'string' || !UUID.test(member_id)) {
        return res.status(400).json({ success: false, error: 'A Valid Member ID Is Required' });
      }
      const { data, error } = await db.rpc('commander_member_play_rewards', { p_venue: Number(venue_id), p_member: member_id });
      if (error) throw error;
      if (!data) return res.status(404).json({ success: false, error: 'Member Not Found At This Venue' });
      return sendSuccess(res, data);
    }
    if (reading) {
      const { data, error } = await db.from(RULES_TABLE).select('*').eq('venue_id', venue_id).maybeSingle();
      if (error) throw error;
      return sendSuccess(res, {
        configured: Boolean(data),
        rules: data
          ? { ...DEFAULT_REWARD_RULES, ...data }
          : { ...DEFAULT_REWARD_RULES, enabled: false, revision: null },
        can_edit: hasRole(staff, MANAGER_ROLES),
      });
    }
    const rules = parseRewardRules(req.body);
    const revision = req.body?.expected_revision;
    if (!rules || (revision !== null && (typeof revision !== 'string' || !UUID.test(revision)))) {
      return res.status(400).json({ success: false, error: 'Enter A Valid Hourly Rate, Tier Names, And Increasing Tier Thresholds' });
    }
    const changes = { ...rules, revision: randomUUID() };
    const write = revision === null
      ? db.from(RULES_TABLE).insert({ venue_id: Number(venue_id), ...changes })
      : db.from(RULES_TABLE).update(changes).eq('venue_id', venue_id).eq('revision', revision);
    const { data, error } = await write.select('*').maybeSingle();
    if (error?.code !== '23505' && error) throw error;
    if (!data) return res.status(409).json({ success: false, error: 'Rewards Rules Changed. Reload Before Saving.' });
    return sendSuccess(res, { configured: true, rules: { ...DEFAULT_REWARD_RULES, ...data }, can_edit: true });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Could Not Verify Venue Rewards' });
  }
}
