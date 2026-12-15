/**
 * Kiosk rewards view (Phase 4, 2026-12-14).
 * POST /api/commander/kiosk/rewards
 *   { venue_id, qr_code, action: 'read' }
 *       The scanned player's tier, spendable points, active store items and
 *       recent points activity.
 *   { venue_id, qr_code, action: 'redeem', item_id, operation_id }
 *       Redeem a rewards store item for a printed single-use voucher through
 *       commander_reward_kiosk_redeem (commander_reward_redeem underneath:
 *       balance, stock, restrictions, idempotent operation id) with a
 *       per-member cooldown of one kiosk redemption every 10 minutes.
 *
 * A paired kiosk staff session AND the player's own card (static CMD- card or
 * signed rotating mobile pass) are required on every call; member numbers,
 * phone numbers and UUIDs are never accepted as a key. The response carries
 * the player's first name only and never a staff name.
 */
// Auth: STAFF (guardStaff + denyCrossVenue: the paired kiosk) + the player's own card scan.
import { createClient } from '../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../../src/lib/commander/rateLimit';
import { lookupVenueMemberByScan, checkMemberScanEligibility, parseScanPayload } from '../../../src/lib/commander/memberQrLookup';
import { loadPlayerRewardActivity } from '../../../src/lib/commander/playerRewardActivity';
import { readMemberPlayRewards } from '../../../src/lib/commander/sisterClubs';
import { checkRgSuppression, stripRewardsEncouragement } from '../../../src/lib/commander/rgSuppression';
import { emitMemberEvent } from '../../../src/lib/commander/memberEvents';
import { createSignedReceiptVerification } from '../../../src/lib/commander/receiptVerification';
import { logAction } from '../../../src/lib/commander/audit';

export const KIOSK_REDEEM_COOLDOWN_MINUTES = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let client;
function db() {
  if (!client) client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('kiosk/rewards'));
  return client;
}

/** Short printed code for a voucher: the first 8 hex digits of its redemption id. */
export function voucherCode(redemptionId) {
  return String(redemptionId || '').replace(/-/g, '').slice(0, 8).toUpperCase();
}

async function findPlayer(req, res, sb, venueId) {
  const lookup = await lookupVenueMemberByScan(sb, {
    venueId, rawInput: req.body?.qr_code, allowMemberNumber: false, allowUuid: false, allowPhone: false, detectOtherClubQr: false,
  });
  if (!lookup.ok) {
    if ([400, 503].includes(lookup.status) || (lookup.status === 403 && lookup.code !== 'CARD_OTHER_VENUE') || (lookup.status === 409 && lookup.code === 'CARD_REPLACED')) {
      res.status(lookup.status).json({ success: false, ...(lookup.code ? { code: lookup.code } : {}), error: lookup.error });
      return null;
    }
    res.status(404).json({ success: false, error: 'QR Card Not Recognized At This Venue. Please Scan Your Card Or See The Desk.' });
    return null;
  }
  const member = lookup.member;
  const elig = await checkMemberScanEligibility(sb, { member, venueId });
  if (!elig.ok && elig.code !== 'MEMBERSHIP_PAYMENT_REQUIRED') {
    res.status(elig.status).json({ success: false, code: elig.code, error: elig.error });
    return null;
  }
  return member;
}

async function readRules(sb, venueId) {
  const { data, error } = await sb.from('commander_venue_reward_rules')
    .select('enabled, store_enabled, points_per_tournament, max_session_hours, program_name')
    .eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  return data || null;
}

async function read(res, sb, venueId, member, rules) {
  const storeOn = Boolean(rules.store_enabled);
  const [rewards, spendable, items, activity, rg] = await Promise.all([
    // Earned tier with the sister-club minimum, like every other rewards view.
    readMemberPlayRewards(sb, venueId, member.id),
    storeOn ? sb.rpc('commander_reward_spendable', { p_venue: venueId, p_member: member.id }) : { data: null, error: null },
    storeOn
      ? sb.from('commander_reward_store_items').select('id, name, description, cost_points, stock')
        .eq('venue_id', venueId).eq('is_active', true)
        .order('sort_order', { ascending: true }).order('cost_points', { ascending: true }).limit(100)
      : { data: [], error: null },
    loadPlayerRewardActivity(sb, {
      venueId, member, pointsPerTournament: rules.points_per_tournament, maxSessionHours: rules.max_session_hours,
    }),
    // Responsible Gaming: no next-tier nudge or promo for a member who may not be
    // encouraged. Fails closed.
    checkRgSuppression(sb, { venueId, memberId: member.id, member }),
  ]);
  if (rewards.error) throw rewards.error;
  const earned = Array.isArray(rewards.data) ? rewards.data[0] : rewards.data;
  return sendOk(res, {
    member_first_name: member.first_name || 'Member',
    rewards: earned ? (rg?.suppressed ? stripRewardsEncouragement(earned) : earned) : null,
    encouragement_suppressed: Boolean(rg?.suppressed),
    store_enabled: storeOn && !items.error,
    spendable: spendable.error || !spendable.data ? null : Number(spendable.data.spendable) || 0,
    store_items: items.error ? [] : (items.data || []),
    activity: activity.items,
    activity_unavailable: activity.unavailable,
    cooldown_minutes: KIOSK_REDEEM_COOLDOWN_MINUTES,
  });
}

async function redeem(req, res, sb, venueId, member, rules, staff) {
  if (!rules.store_enabled) return res.status(409).json({ success: false, error: 'The Rewards Store Is Off At This Club' });
  const itemId = String(req.body?.item_id || '');
  const operationId = String(req.body?.operation_id || '');
  if (!UUID.test(itemId) || !UUID.test(operationId)) return res.status(400).json({ success: false, error: 'Invalid Redemption' });
  const { data, error } = await sb.rpc('commander_reward_kiosk_redeem', {
    p_venue: venueId, p_member: member.id, p_item: itemId, p_actor: staff.id,
    p_operation: operationId, p_cooldown_minutes: KIOSK_REDEEM_COOLDOWN_MINUTES,
  });
  if (error) {
    if (error.code === '22023') return res.status(409).json({ success: false, error: error.message });
    if (error.code === '23505') return res.status(409).json({ success: false, error: 'This Request Key Was Already Used For Something Else' });
    console.warn('[kiosk/rewards] redeem', error.code || 'failed');
    return res.status(500).json({ success: false, error: 'Redemption Unconfirmed. Please Try Again Or See The Desk.' });
  }
  if (data?.cooldown) {
    const wait = Math.max(1, Number(data.retry_after_seconds) || 60);
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({
      success: false, code: 'KIOSK_COOLDOWN', retry_after_seconds: wait, cooldown_minutes: KIOSK_REDEEM_COOLDOWN_MINUTES,
      error: `One Kiosk Redemption Every ${KIOSK_REDEEM_COOLDOWN_MINUTES} Minutes. Try Again In ${Math.ceil(wait / 60)} Min.`,
    });
  }
  const red = data?.redemption || {};
  if (!UUID.test(String(red.id || ''))) {
    return res.status(500).json({ success: false, error: 'Redemption Unconfirmed. Please Try Again Or See The Desk.' });
  }
  const verification = createSignedReceiptVerification({ k: 'perk', id: red.id, v: venueId, a: Number(red.cost_points) || 0 });
  // Member event stream: one reward.redeemed per redemption (a replay writes nothing).
  await emitMemberEvent(sb, {
    venueId, type: 'reward.redeemed', memberId: member.id, subjectId: red.id, dedupeKey: `reward.redeemed:${red.id}`,
    payload: { item_id: red.item_id || itemId, item_name: red.item_name, cost_points: red.cost_points, channel: 'kiosk' },
  });
  if (!data.replayed) {
    await logAction({ action: 'rewards_store_redeem', category: 'members' }, {
      venueId, staffId: staff.id, targetType: 'commander_members', targetId: member.id,
      metadata: { item_id: itemId, cost_points: red.cost_points, channel: 'kiosk' }, req,
    });
  }
  return sendOk(res, {
    replayed: Boolean(data.replayed),
    voucher: {
      redemption_id: red.id,
      voucher_code: voucherCode(red.id),
      item_name: red.item_name || '',
      cost_points: Number(red.cost_points) || 0,
      created_at: red.created_at || new Date().toISOString(),
      member_first_name: member.first_name || 'Member',
      spendable: Number.isFinite(Number(data.spendable)) ? Number(data.spendable) : null,
      verification_token: verification?.token || null,
      verification_url: verification?.url || null,
      verification_qr_data_url: verification?.verification_qr_data_url || null,
    },
  });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.write)) return;
  const staff = await guardStaff(req, res);
  if (!staff) return;
  const venueId = Number(req.body?.venue_id ?? staff.venue_id);
  if (!Number.isSafeInteger(venueId) || venueId <= 0) return res.status(400).json({ success: false, error: 'Venue Is Required' });
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Rewards')) return;
  const action = String(req.body?.action || 'read');
  if (!['read', 'redeem'].includes(action)) return res.status(400).json({ success: false, error: 'Unknown Rewards Action' });
  const token = parseScanPayload(req.body?.qr_code);
  if (!token || token.length > 300) return res.status(400).json({ success: false, error: 'Scan Your Player QR Card' });
  if (action === 'redeem') {
    const fwd = req.headers['x-forwarded-for'];
    const ip = fwd ? String(fwd).split(',')[0].trim() : req.socket?.remoteAddress || '0';
    if (!checkMemoryRateLimit(`kiosk-rewards:${ip}`, 15, 60000)?.allowed) {
      return res.status(429).json({ success: false, error: 'Too Many Requests' });
    }
  }
  try {
    const sb = db();
    const rules = await readRules(sb, venueId);
    if (!rules || !rules.enabled) return res.status(404).json({ success: false, error: 'Earned Rewards Program Is Not Active At This Venue' });
    const member = await findPlayer(req, res, sb, venueId);
    if (!member) return;
    if (action === 'redeem') return await redeem(req, res, sb, venueId, member, rules, staff);
    return await read(res, sb, venueId, member, rules);
  } catch (err) {
    console.warn('[kiosk/rewards]', err?.code || 'failed');
    return res.status(503).json({ success: false, error: 'Rewards Are Unavailable Right Now. Please See The Desk.' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
