/**
 * Membership Lifecycle API (2026-12-14)
 *
 * GET  /api/commander/memberships/lifecycle?venue_id&member_id[&plan_id&promo_code]
 *        Member lifecycle: price quote for a plan (early renewal days kept,
 *        unused-term credit, promo), open hold, hold days used this year,
 *        guest passes this month, grace state.
 * GET  /api/commander/memberships/lifecycle?venue_id&view=expiring
 *        Members expiring in the next 7 days and members inside the grace window.
 * POST /api/commander/memberships/lifecycle
 *        { venue_id, member_id, action: 'hold_start', days, reason, operation_id }   manager
 *        { venue_id, member_id, action: 'hold_end' }                               manager
 *        { venue_id, member_id, action: 'guest_pass', guest_name, operation_id }   cashier/floor
 *        { venue_id, action: 'grace_hours', hours }                                manager
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueTimeZone } from '../../../src/lib/commander/venueTimeZone';
import { MANAGER_ROLES, SUPERVISOR_ROLES, CASHIER_ROLES, CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { logAction } from '../../../src/lib/commander/audit';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { emitMemberEvent } from '../../../src/lib/commander/memberEvents';
import {
  GRACE_HOUR_CHOICES, readGraceHours, normalizePromoCode, membershipState, openHold, heldDaysThisYear,
  monthKeyIn, bucketExpiring,
} from '../../../src/lib/commander/membershipLifecycle';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUEST_ROLES = [...new Set([...CASHIER_ROLES, ...SUPERVISOR_ROLES])];

let _supabase = null;
function db() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('memberships/lifecycle'));
  }
  return _supabase;
}

function rpcRefusal(res, error, fallback) {
  if (error?.code === '22023') return res.status(409).json({ success: false, error: error.message });
  if (error?.code === '23505') return res.status(409).json({ success: false, error: 'This Request Key Was Already Used For Something Else' });
  console.error('[memberships/lifecycle]', fallback, error?.code || error);
  return res.status(500).json({ success: false, error: fallback });
}

async function readMember(venueId, memberId) {
  const { data, error } = await db().from('commander_members')
    .select('id, venue_id, first_name, last_name, membership_tier, membership_status, membership_expires')
    .eq('id', memberId).eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  return data;
}

async function readGrace(venueId) {
  const { data, error } = await db().from('commander_venue_settings')
    .select(DESK_VERSION_COLUMNS).eq('venue_id', venueId).maybeSingle();
  if (error) throw error;
  return { row: data, graceHours: readGraceHours(data?.desk_customization) };
}

async function getMember(req, res, venueId) {
  const memberId = String(req.query.member_id || '');
  if (!UUID.test(memberId)) return res.status(400).json({ success: false, error: 'Member ID Is Required' });
  const [member, grace, timeZone] = await Promise.all([readMember(venueId, memberId), readGrace(venueId), fetchVenueTimeZone(db(), venueId)]);
  if (!member) return res.status(404).json({ success: false, error: 'Member Not Found' });

  const [holdsRes, planRes] = await Promise.all([
    db().from('commander_membership_holds')
      .select('id, starts_at, ends_at, days, reason, ended_early_at, days_returned, created_at, created_by_name')
      .eq('venue_id', venueId).eq('member_id', memberId).order('created_at', { ascending: false }).limit(20),
    member.membership_tier
      // Same rule as the database: two active plans on one tier use the smaller allowance.
      ? db().from('commander_membership_plans').select('tier, name, guest_passes_per_month')
          .eq('venue_id', venueId).eq('tier', member.membership_tier).eq('is_active', true)
          .order('guest_passes_per_month', { ascending: true }).limit(1)
          .then(({ data, error }) => ({ data: Array.isArray(data) ? data[0] || null : null, error }))
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (holdsRes.error) throw holdsRes.error;
  if (planRes.error) throw planRes.error;
  const month = monthKeyIn(timeZone);
  const usesRes = await db().from('commander_guest_pass_uses')
    .select('id, guest_name, used_at, used_by_name')
    .eq('venue_id', venueId).eq('member_id', memberId).eq('month_key', month).is('voided_at', null)
    .order('used_at', { ascending: false }).limit(50);
  if (usesRes.error) throw usesRes.error;
  const allowance = Number(planRes.data?.guest_passes_per_month || 0);

  let quote = null;
  let quote_error = null;
  const planId = String(req.query.plan_id || '');
  if (UUID.test(planId)) {
    const promo = normalizePromoCode(req.query.promo_code);
    if (promo === null) {
      quote_error = 'Promo Codes Are 3 To 24 Letters, Numbers Or Dashes';
    } else {
      const { data, error } = await db().rpc('commander_membership_quote', {
        p_venue: Number(venueId), p_member: memberId, p_plan: planId, p_promo_code: promo || null, p_timezone: timeZone,
      });
      if (error) quote_error = error.code === '22023' ? error.message : 'Price Check Unavailable';
      else quote = data;
    }
  }

  return sendOk(res, {
    member_id: memberId,
    state: membershipState(member, { graceHours: grace.graceHours }),
    grace_hours: grace.graceHours,
    hold: openHold(holdsRes.data),
    hold_days_used_this_year: heldDaysThisYear(holdsRes.data),
    holds: holdsRes.data || [],
    guest_passes: { allowance, used: (usesRes.data || []).length, remaining: Math.max(0, allowance - (usesRes.data || []).length), uses: usesRes.data || [], month },
    quote,
    quote_error,
  });
}

async function getExpiring(res, venueId, staff) {
  const showPhone = GUEST_ROLES.includes(String(staff?.role || '').toLowerCase());
  const { graceHours } = await readGrace(venueId);
  const now = Date.now();
  const from = new Date(now - Math.max(graceHours, 0) * 3600 * 1000).toISOString();
  const until = new Date(now + 7 * 24 * 3600 * 1000).toISOString();
  const { rows } = await readAllPages(() => db().from('commander_members')
    .select('id, first_name, last_name, member_number, phone, membership_tier, membership_status, membership_expires')
    .eq('venue_id', venueId).eq('membership_status', 'active')
    .gte('membership_expires', from).lte('membership_expires', until)
    .order('membership_expires', { ascending: true }), { maxRows: 5000 });
  const buckets = bucketExpiring(rows, { graceHours, nowMs: now });
  const strip = (m) => ({
    id: m.id, name: [m.first_name, m.last_name].filter(Boolean).join(' ') || 'Member', member_number: m.member_number || '',
    phone: showPhone ? (m.phone || '') : '', tier: m.membership_tier, expires_at: m.membership_expires,
    ...(m.days_left !== undefined ? { days_left: m.days_left } : {}), ...(m.grace_ends_at ? { grace_ends_at: m.grace_ends_at } : {}),
  });
  return sendOk(res, { grace_hours: graceHours, soon: buckets.soon.map(strip), grace: buckets.grace.map(strip) });
}

async function post(req, res, staff, venueId) {
  const body = req.body || {};
  const action = String(body.action || '');
  const role = String(staff.role || '').toLowerCase();
  const actorName = staff.display_name || 'Staff';

  if (action === 'grace_hours') {
    if (!MANAGER_ROLES.includes(role)) return res.status(403).json({ success: false, error: 'Manager Role Required' });
    const hours = Number(body.hours);
    if (!GRACE_HOUR_CHOICES.includes(hours)) return res.status(400).json({ success: false, error: 'Grace Period Must Be 0, 24, 48 Or 72 Hours' });
    const { row } = await readGrace(venueId);
    const saved = await patchDeskKeyIfUnchanged(db(), {
      venueId, readRow: row || null, path: ['tc_config', 'membership_grace_hours'], value: hours, updatedBy: staff.id || null,
    });
    if (saved.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    if (saved.error) throw saved.error;
    await logAction({ action: 'membership_grace_hours_update', category: 'settings' }, {
      venueId, staffId: staff.id, targetType: 'commander_venue_settings', targetId: String(venueId), metadata: { hours }, req,
    });
    return sendOk(res, { grace_hours: hours });
  }

  const memberId = String(body.member_id || '');
  if (!UUID.test(memberId)) return res.status(400).json({ success: false, error: 'Member ID Is Required' });

  if (action === 'hold_start' || action === 'hold_end') {
    if (!MANAGER_ROLES.includes(role)) return res.status(403).json({ success: false, error: 'Manager Role Required' });
    if (action === 'hold_start') {
      const days = Number(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 90 || !UUID.test(String(body.operation_id || ''))) {
        return res.status(400).json({ success: false, error: 'Hold Must Be 1 To 90 Days' });
      }
      const { data, error } = await db().rpc('commander_membership_hold_start', {
        p_venue: Number(venueId), p_member: memberId, p_days: days, p_reason: String(body.reason || '').slice(0, 200),
        p_actor: staff.id, p_actor_name: actorName, p_operation: body.operation_id,
      });
      if (error) return rpcRefusal(res, error, 'Hold Unconfirmed. Retry The Same Request.');
      if (!data?.replayed) await logAction({ action: 'membership_hold_start', category: 'members' }, {
        venueId, staffId: staff.id, targetType: 'commander_members', targetId: memberId, metadata: { days }, req,
      });
      // Written on a replay too: the dedupe key keeps it once, and a retry
      // repairs an event whose first write failed.
      if (data?.hold?.id) await emitMemberEvent(db(), {
        venueId, type: 'membership.held', memberId, subjectId: data.hold.id, dedupeKey: `membership.held:${data.hold.id}`,
        payload: { days: data.hold.days, ends_at: data.hold.ends_at, expires_after: data.hold.expires_after },
      });
      return sendOk(res, data);
    }
    const { data, error } = await db().rpc('commander_membership_hold_end', {
      p_venue: Number(venueId), p_member: memberId, p_actor: staff.id, p_actor_name: actorName,
    });
    if (error) return rpcRefusal(res, error, 'Hold End Unconfirmed. Refresh And Check The Member.');
    await logAction({ action: 'membership_hold_end', category: 'members' }, {
      venueId, staffId: staff.id, targetType: 'commander_members', targetId: memberId, metadata: { days_returned: data?.days_returned }, req,
    });
    return sendOk(res, data);
  }

  if (action === 'guest_pass') {
    if (!GUEST_ROLES.includes(role)) return res.status(403).json({ success: false, error: 'Cashier Or Floor Role Required' });
    if (!UUID.test(String(body.operation_id || ''))) return res.status(400).json({ success: false, error: 'Invalid Guest Pass Request' });
    const timeZone = await fetchVenueTimeZone(db(), venueId);
    const { data, error } = await db().rpc('commander_guest_pass_redeem', {
      p_venue: Number(venueId), p_member: memberId, p_guest_name: String(body.guest_name || ''), p_actor: staff.id,
      p_actor_name: actorName, p_operation: body.operation_id, p_timezone: timeZone,
    });
    if (error) return rpcRefusal(res, error, 'Guest Pass Unconfirmed. Retry The Same Request.');
    if (!data?.replayed) await logAction({ action: 'membership_guest_pass', category: 'members' }, {
      venueId, staffId: staff.id, targetType: 'commander_members', targetId: memberId, metadata: { remaining: data?.remaining }, req,
    });
    return sendOk(res, data);
  }

  return res.status(400).json({ success: false, error: 'Unknown Action' });
}

// Auth: STAFF (guardStaff + denyCrossVenue; holds and grace need a manager role)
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
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Membership')) return;
    if (req.method === 'POST') return await post(req, res, staff, venueId);
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Membership Lifecycle')) return;
    if (req.query.view === 'expiring') return await getExpiring(res, venueId, staff);
    return await getMember(req, res, venueId);
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Membership Details Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
