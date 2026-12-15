import { kioskMembershipNeedsPayment } from './kioskMembership';
import { normalizeShotClockConfig } from './tournamentAnalytics';

const PLAN_TIERS = new Set(['daily', 'weekly', 'monthly', 'yearly']);
const PUBLIC_POLICY_ERRORS = new Map([
  ['TABLE_POLICY_UNAVAILABLE', { status: 503, message: 'Unable To Check Venue Membership And Time Policy' }],
  ['MEMBERSHIP_CHECK_UNAVAILABLE', { status: 503, message: 'Unable To Check Membership. Please Try Again' }],
  ['TIME_BILLING_NOT_REQUIRED', { status: 400, message: 'Billable Time Is Not Used At This Venue' }],
  ['MEMBERSHIP_NOT_ACTIVE', { status: 400, message: 'Membership Is Not Active Or Has Expired' }],
]);

/** Only intentional policy failures have a public status and message. */
export function tablePolicyErrorResponse(error) {
  const detail = PUBLIC_POLICY_ERRORS.get(error?.code);
  if (!detail) return null;
  return {
    status: detail.status,
    body: { success: false, code: error.code, error: detail.message },
  };
}

/** The account's venue type is authoritative; legacy settings are a fallback. */
export function tableVenuePolicy(venue, settings) {
  const venueType = String(venue?.venue_type || settings?.venue_type || 'texas')
    .trim().toLowerCase().replace(/[ -]/g, '_');
  const required = kioskMembershipNeedsPayment(venueType);
  return {
    venue_type: venueType,
    membership_required: required,
    cash_time_billing_required: required,
  };
}

export function tablePolicyUnavailable() {
  const error = new Error('Unable To Check Venue Membership And Time Policy');
  error.code = 'TABLE_POLICY_UNAVAILABLE';
  error.status = 503;
  return error;
}

export async function loadTableVenuePolicy(supabase, venueId, { settings, settingsColumns = 'venue_type' } = {}) {
  const [venueResult, settingsResult] = await Promise.all([
    supabase.from('poker_venues').select('venue_type').eq('id', venueId).maybeSingle(),
    settings !== undefined
      ? { data: settings }
      : supabase.from('commander_venue_settings').select(settingsColumns).eq('venue_id', venueId).maybeSingle(),
  ]);
  // A failed read is not evidence that a venue is exempt. Unknown legacy
  // types still require membership and time, matching the signup policy.
  if (venueResult.error || settingsResult.error) throw tablePolicyUnavailable();
  return { ...tableVenuePolicy(venueResult.data, settingsResult.data), settings: settingsResult.data || null };
}

/** Avoid querying membership or prepaid balances for non-club cash tables. */
export function tableMemberColumns(policy) {
  return policy.membership_required
    ? 'id, user_id, time_balance_minutes, membership_tier, membership_status, membership_active, membership_expires'
    : 'id, user_id';
}

/** Verify venue and membership before a billable-time write, never afterward. */
export async function assertCashTimeAllowed(supabase, session) {
  const policy = await loadTableVenuePolicy(supabase, session.venue_id);
  if (!policy.cash_time_billing_required) {
    const error = new Error('Billable Time Is Not Used At This Venue');
    error.status = 400;
    error.code = 'TIME_BILLING_NOT_REQUIRED';
    throw error;
  }
  let member = null;
  if (session.member_id) {
    const result = await supabase.from('commander_members')
      .select(tableMemberColumns(policy))
      .eq('id', session.member_id).eq('venue_id', session.venue_id).maybeSingle();
    if (result.error) {
      const error = new Error('Unable To Check Membership. Please Try Again');
      error.status = 503;
      error.code = 'MEMBERSHIP_CHECK_UNAVAILABLE';
      throw error;
    }
    member = result.data;
  }
  if (tableMembershipFields(member, policy).membership_valid !== true) {
    const error = new Error('Membership Is Not Active Or Has Expired');
    error.status = 400;
    error.code = 'MEMBERSHIP_NOT_ACTIVE';
    throw error;
  }
  return policy;
}

/** Refreshed on every authorized roster read, independent of seat verification. */
export function tableMembershipFields(member, policy, { available = true, now = Date.now() } = {}) {
  const base = {
    membership_required: policy.membership_required === true,
    membership_valid: null,
    membership_status: null,
    membership_expires: null,
    membership_check_status: 'not_required',
    membership_expired: false,
  };
  if (!base.membership_required) return base;
  if (!available) return { ...base, membership_check_status: 'unavailable' };
  let status = String(member?.membership_status || 'inactive').trim().toLowerCase();
  if (!member) status = 'missing';
  else if (status === 'active') {
    const expires = member.membership_expires;
    if (member.membership_active === false) status = 'inactive';
    else if (expires != null && expires !== '') {
      const expiry = Date.parse(expires);
      if (!Number.isFinite(expiry)) status = 'inactive';
      else if (expiry <= Number(now)) status = 'expired';
    } else if (PLAN_TIERS.has(String(member.membership_tier || '').toLowerCase())) status = 'inactive';
  }
  return {
    ...base,
    membership_valid: status === 'active',
    membership_status: status,
    membership_expires: member?.membership_expires || null,
    membership_check_status: 'checked',
    membership_expired: status === 'expired',
  };
}

/** Billable cash time only; tournament, call-clock and away timers are separate. */
export function cashTableClockFields(session, policy, now = Date.now()) {
  const hasTimeClock = policy.cash_time_billing_required === true
    && session?.is_untimed_seat !== true && session?.is_tournament !== true;
  const base = { has_time_clock: hasTimeClock, time_remaining: null, is_low: false, is_critical: false, is_expired: false };
  if (!hasTimeClock) return base;
  const startedAt = Date.parse(session?.started_at);
  const pausedAt = session?.paused_at ? Date.parse(session.paused_at) : null;
  if (!Number.isFinite(startedAt) || (pausedAt !== null && !Number.isFinite(pausedAt))) return base;
  const allocated = Number(session.time_allocated_minutes || 0) + Number(session.time_added_minutes || 0);
  const paused = Number(session.total_paused_minutes || 0);
  if (!Number.isFinite(allocated) || !Number.isFinite(paused)) return base;
  const pausedSeconds = paused * 60 + (pausedAt !== null ? Math.max(0, Math.floor((Number(now) - pausedAt) / 1000)) : 0);
  const elapsed = Math.max(0, Math.floor((Number(now) - startedAt) / 1000) - pausedSeconds);
  const remaining = Math.max(0, allocated * 60 - elapsed);
  return {
    ...base,
    time_remaining: remaining,
    is_low: remaining <= 900 && remaining > 0,
    is_critical: remaining <= 300 && remaining > 0,
    is_expired: remaining <= 0,
  };
}

/** Entry pricing follows registration: buy-in plus fee; bounty is included. */
export function tableTournamentDetails(tournament) {
  if (!tournament) return null;
  const buyin = tournament.buyin_amount == null ? null : Number(tournament.buyin_amount);
  const fee = tournament.buyin_fee == null ? 0 : Number(tournament.buyin_fee);
  const known = Number.isFinite(buyin) && buyin >= 0 && Number.isFinite(fee) && fee >= 0;
  return {
    id: tournament.id,
    name: tournament.name,
    buyin_amount: Number.isFinite(buyin) ? buyin : null,
    buyin_fee: Number.isFinite(fee) ? fee : null,
    entry_cost: known ? buyin + fee : null,
    currency: tournament.settings?.currency || 'USD',
    shot_clock: normalizeShotClockConfig(tournament),
  };
}
