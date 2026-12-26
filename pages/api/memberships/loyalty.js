/**
 * Loyalty API (2026-12-14): bonus windows, game multipliers, streak / referral /
 * birthday bonuses, the spendable rewards store and member referrals.
 *
 * GET  ?venue_id                      settings, store items
 * GET  ?venue_id&member_id            spendable balance, redemptions, automatic awards, referrer
 * POST { action: 'settings', expected_revision, ...fields }        manager
 * POST { action: 'store_item', item: { name, description, cost_points, stock } }   manager
 * POST { action: 'store_item_toggle', id, is_active }               manager
 * POST { action: 'redeem', member_id, item_id, operation_id }        cashier or floor
 * POST { action: 'set_referrer', member_id, referrer_member_number } cashier or floor
 * POST { action: 'honor_voucher', redemption_id }                   cashier or floor (single use)
 */
import { randomUUID } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { MANAGER_ROLES, SUPERVISOR_ROLES, CASHIER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { parseLoyaltySettings, parseStoreItem } from '../../../src/lib/commander/loyaltyRules';
import { awardReferral } from '../../../src/lib/commander/loyaltyAwards';
import { ruleChangeAuthor } from '../../../src/lib/commander/rewardRuleHistory';
import { emitMemberEvent } from '../../../src/lib/commander/memberEvents';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DESK_ROLES = [...new Set([...CASHIER_ROLES, ...SUPERVISOR_ROLES])];
const SETTINGS_COLUMNS = 'venue_id, revision, enabled, promo_schedule, game_multipliers, streak_days, streak_bonus, referral_bonus, birthday_bonus, anniversary_bonus, soft_landing_mode, carryover_pct, points_inactivity_expiry_months, store_enabled, points_per_hour, reset_cadence';

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/loyalty'));
  }
  return _supabase;
}

function refusal(res, error, fallback) {
  if (error?.code === '22023') return res.status(409).json({ success: false, error: error.message });
  if (error?.code === '23505') return res.status(409).json({ success: false, error: 'This Request Key Was Already Used For Something Else' });
  console.error('[memberships/loyalty]', fallback, error?.code || error);
  return res.status(500).json({ success: false, error: fallback });
}

async function getVenue(res, venueId) {
  const [rulesRes, itemsRes] = await Promise.all([
    db().from('commander_venue_reward_rules').select(SETTINGS_COLUMNS).eq('venue_id', venueId).maybeSingle(),
    db().from('commander_reward_store_items').select('id, name, description, cost_points, fair_market_value_usd, stock, is_active, sort_order')
      .eq('venue_id', venueId).order('sort_order', { ascending: true }).order('cost_points', { ascending: true }).limit(200),
  ]);
  if (rulesRes.error) throw rulesRes.error;
  if (itemsRes.error) throw itemsRes.error;
  return sendOk(res, { configured: Boolean(rulesRes.data), settings: rulesRes.data || null, store_items: itemsRes.data || [] });
}

async function getMember(res, venueId, memberId) {
  const [balRes, redRes, autoRes, memberRes] = await Promise.all([
    db().rpc('commander_reward_spendable', { p_venue: Number(venueId), p_member: memberId }),
    db().from('commander_reward_redemptions').select('id, item_name, cost_points, created_at, created_by_name, voided_at')
      .eq('venue_id', venueId).eq('member_id', memberId).order('created_at', { ascending: false }).limit(25),
    db().from('commander_reward_point_adjustments').select('id, points_delta, source, reason, created_at')
      .eq('venue_id', venueId).eq('member_id', memberId).like('source', 'auto:%').order('created_at', { ascending: false }).limit(25),
    db().from('commander_members').select('id, referred_by_member_id').eq('id', memberId).eq('venue_id', venueId).maybeSingle(),
  ]);
  if (balRes.error) return refusal(res, balRes.error, 'Points Balance Unavailable');
  for (const r of [redRes, autoRes, memberRes]) if (r.error) throw r.error;
  let referrer = null;
  if (memberRes.data?.referred_by_member_id) {
    const { data, error } = await db().from('commander_members').select('id, first_name, last_name, member_number')
      .eq('id', memberRes.data.referred_by_member_id).eq('venue_id', venueId).maybeSingle();
    if (error) throw error;
    if (data) referrer = { id: data.id, name: [data.first_name, data.last_name].filter(Boolean).join(' '), member_number: data.member_number || '' };
  }
  return sendOk(res, { balance: balRes.data, redemptions: redRes.data || [], awards: autoRes.data || [], referrer });
}

async function post(req, res, staff, venueId) {
  const body = req.body || {};
  const role = String(staff.role || '').toLowerCase();
  const manager = MANAGER_ROLES.includes(role);
  const desk = DESK_ROLES.includes(role);
  const action = String(body.action || '');
  const audit = (name, targetId, metadata) => logAction({ action: name, category: 'settings' }, {
    venueId, staffId: staff.id, targetType: 'commander_venue_reward_rules', targetId: String(targetId), metadata, req,
  });

  if (action === 'settings') {
    if (!manager) return res.status(403).json({ success: false, error: 'Manager Role Required' });
    const expected = body.expected_revision;
    if (typeof expected !== 'string' || !UUID.test(expected)) {
      return res.status(409).json({ success: false, error: 'Set Up The Rewards Program First, Then Refresh' });
    }
    const parsed = parseLoyaltySettings(body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const { data, error } = await db().from('commander_venue_reward_rules')
      .update({ ...parsed.changes, revision: randomUUID(), ...ruleChangeAuthor(staff, 'loyalty') })
      .eq('venue_id', venueId).eq('revision', expected).select(SETTINGS_COLUMNS).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(409).json({ success: false, error: 'Rewards Rules Changed Since You Opened Them. Refresh And Try Again.' });
    await audit('rewards_loyalty_update', venueId, { fields: Object.keys(parsed.changes) });
    return sendOk(res, data);
  }

  if (action === 'store_item' || action === 'store_item_toggle') {
    if (!manager) return res.status(403).json({ success: false, error: 'Manager Role Required' });
    if (action === 'store_item') {
      const parsed = parseStoreItem(body.item);
      if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
      const { data, error } = await db().from('commander_reward_store_items')
        .insert({ ...parsed.value, venue_id: Number(venueId) }).select().maybeSingle();
      if (error) throw error;
      await audit('rewards_store_item_create', data.id, { cost_points: data.cost_points });
      return sendOk(res, data);
    }
    if (!UUID.test(String(body.id || '')) || typeof body.is_active !== 'boolean') {
      return res.status(400).json({ success: false, error: 'Invalid Store Update' });
    }
    const { data, error } = await db().from('commander_reward_store_items')
      .update({ is_active: body.is_active, updated_at: new Date().toISOString() })
      .eq('id', body.id).eq('venue_id', venueId).select().maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ success: false, error: 'Reward Not Found' });
    await audit('rewards_store_item_toggle', data.id, { is_active: body.is_active });
    return sendOk(res, data);
  }

  if (action === 'honor_voucher') {
    // Single-use rewards store voucher: the desk marks it honoured once.
    if (!desk) return res.status(403).json({ success: false, error: 'Cashier Or Floor Role Required' });
    if (!UUID.test(String(body.redemption_id || ''))) return res.status(400).json({ success: false, error: 'Invalid Voucher' });
    const { data, error } = await db().rpc('commander_reward_voucher_honor', {
      p_venue: Number(venueId), p_redemption: body.redemption_id, p_actor: staff.id,
    });
    if (error) return refusal(res, error, 'Voucher Unconfirmed. Try Again.');
    if (!data?.honored) return res.status(409).json({ success: false, code: 'VOUCHER_USED', error: 'This Voucher Was Already Used' });
    await logAction({ action: 'rewards_voucher_honor', category: 'members' }, {
      venueId, staffId: staff.id, targetType: 'commander_reward_redemptions', targetId: String(body.redemption_id), metadata: {}, req,
    });
    return sendOk(res, data);
  }

  const memberId = String(body.member_id || '');
  if (!UUID.test(memberId)) return res.status(400).json({ success: false, error: 'Member ID Is Required' });
  if (!desk) return res.status(403).json({ success: false, error: 'Cashier Or Floor Role Required' });

  if (action === 'redeem') {
    if (!UUID.test(String(body.item_id || '')) || !UUID.test(String(body.operation_id || ''))) {
      return res.status(400).json({ success: false, error: 'Invalid Redemption' });
    }
    const { data, error } = await db().rpc('commander_reward_redeem', {
      p_venue: Number(venueId), p_member: memberId, p_item: body.item_id, p_actor: staff.id,
      p_actor_name: staff.display_name || 'Staff', p_operation: body.operation_id,
    });
    if (error) return refusal(res, error, 'Redemption Unconfirmed. Retry The Same Request.');
    if (!data?.replayed) await logAction({ action: 'rewards_store_redeem', category: 'members' }, {
      venueId, staffId: staff.id, targetType: 'commander_members', targetId: memberId,
      metadata: { item_id: body.item_id, cost_points: data?.redemption?.cost_points }, req,
    });
    const red = data?.redemption;
    if (red?.id) await emitMemberEvent(db(), {
      venueId, type: 'reward.redeemed', memberId, subjectId: red.id, dedupeKey: `reward.redeemed:${red.id}`,
      payload: { item_id: red.item_id, item_name: red.item_name, cost_points: red.cost_points, fair_market_value_usd: Number(red.fair_market_value_usd || 0), cadence_bucket: red.cadence_bucket },
    });
    let fmvYtdUsd = 0;
    try {
      const yearStart = new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1)).toISOString();
      const fmvQ = db().from('commander_reward_redemptions')
        .select('fair_market_value_usd')
        .eq('venue_id', Number(venueId))
        .eq('member_id', memberId)
        .is('voided_at', null);
      if (typeof fmvQ.gte === 'function') {
        const { data: fmvRows, error: fmvErr } = await fmvQ.gte('created_at', yearStart);
        if (fmvErr) console.warn('[memberships/loyalty] fmv ytd warning:', fmvErr.message || fmvErr);
        else if (Array.isArray(fmvRows)) {
          fmvYtdUsd = Math.round(fmvRows.reduce((s, r) => s + Number(r.fair_market_value_usd || 0), 0) * 100) / 100;
        }
      }
    } catch { /* non-fatal */ }
    return sendOk(res, { ...data, fmv_ytd_usd: fmvYtdUsd, tax_1099_warning: fmvYtdUsd >= 600 });
  }

  if (action === 'set_referrer') {
    const number = String(body.referrer_member_number || '').trim().slice(0, 40);
    if (!number) return res.status(400).json({ success: false, error: 'Enter The Referring Member Number' });
    const [{ data: member, error: mErr }, { data: referrer, error: rErr }] = await Promise.all([
      db().from('commander_members').select('id, referred_by_member_id').eq('id', memberId).eq('venue_id', venueId).maybeSingle(),
      db().from('commander_members').select('id, first_name, last_name, member_number').eq('venue_id', venueId).eq('member_number', number).maybeSingle(),
    ]);
    if (mErr) throw mErr;
    if (rErr) throw rErr;
    if (!member) return res.status(404).json({ success: false, error: 'Member Not Found' });
    if (!referrer) return res.status(404).json({ success: false, error: 'No Member With That Number At This Club' });
    if (referrer.id === memberId) return res.status(400).json({ success: false, error: 'A Member Cannot Refer Themselves' });
    if (member.referred_by_member_id) return res.status(409).json({ success: false, error: 'This Member Already Has A Referrer' });
    const { data: updated, error } = await db().from('commander_members')
      .update({ referred_by_member_id: referrer.id }).eq('id', memberId).eq('venue_id', venueId)
      .is('referred_by_member_id', null).select('id').maybeSingle();
    if (error) throw error;
    if (!updated) return res.status(409).json({ success: false, error: 'This Member Already Has A Referrer' });
    await logAction({ action: 'member_referrer_set', category: 'members' }, {
      venueId, staffId: staff.id, targetType: 'commander_members', targetId: memberId, metadata: { referrer: referrer.id }, req,
    });
    const award = await awardReferral(db(), venueId, memberId);
    return sendOk(res, { referrer: { id: referrer.id, name: [referrer.first_name, referrer.last_name].filter(Boolean).join(' '), member_number: referrer.member_number }, awarded: Boolean(award?.awarded) });
  }

  return res.status(400).json({ success: false, error: 'Unknown Action' });
}

// Auth: STAFF (guardStaff + denyCrossVenue; settings and store need a manager, redeem and referrals a cashier or floor role)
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
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Rewards')) return;
    if (req.method === 'POST') return await post(req, res, staff, venueId);
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Loyalty Rewards')) return;
    const memberId = String(req.query.member_id || '');
    if (memberId) {
      if (!UUID.test(memberId)) return res.status(400).json({ success: false, error: 'Invalid Member ID' });
      return await getMember(res, venueId, memberId);
    }
    return await getVenue(res, venueId);
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Rewards Details Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
