/**
 * Inactivity Comp Expiry Policy & Liability Aging Rules. Pure functions, no I/O.
 *
 * Venue policy lives inside commander_venue_settings.desk_customization:
 *   - comp_expiry_days: integer 0..3650 (0 = never expire; e.g., 90, 180, 365)
 *   - comp_expiry_warning_days: integer 1..90 (default 14)
 *
 * Expiry warnings and balance expirations are explicit manager/owner actions
 * triggered from /commander/comps (never background crons or repair loops).
 */

export const DEFAULT_COMP_EXPIRY_DAYS = 0;
export const DEFAULT_COMP_EXPIRY_WARNING_DAYS = 14;
export const MAX_COMP_EXPIRY_DAYS = 3650;
export const MAX_COMP_EXPIRY_WARNING_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const round2 = (n) => Math.round(n * 100) / 100;

/** Read sanitized expiry policy from commander_venue_settings.desk_customization. */
export function readCompExpiryPolicy(deskCustomization) {
  const dc = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const nested = dc.comp_expiry_policy && typeof dc.comp_expiry_policy === 'object'
    ? dc.comp_expiry_policy
    : null;
  const rawDaysInput = nested && nested.comp_expiry_days !== undefined
    ? nested.comp_expiry_days
    : dc.comp_expiry_days;
  const rawWarnInput = nested && nested.comp_expiry_warning_days !== undefined
    ? nested.comp_expiry_warning_days
    : dc.comp_expiry_warning_days;

  const rawDays = Number(rawDaysInput);
  const comp_expiry_days = Number.isInteger(rawDays) && rawDays >= 0 && rawDays <= MAX_COMP_EXPIRY_DAYS
    ? rawDays
    : DEFAULT_COMP_EXPIRY_DAYS;

  const rawWarn = Number(rawWarnInput);
  const comp_expiry_warning_days = Number.isInteger(rawWarn) && rawWarn >= 1 && rawWarn <= MAX_COMP_EXPIRY_WARNING_DAYS
    ? rawWarn
    : DEFAULT_COMP_EXPIRY_WARNING_DAYS;

  return { comp_expiry_days, comp_expiry_warning_days };
}

/** Validate incoming policy update. Returns a Title Case error message or null. */
export function validateCompExpiryPolicy(input = {}) {
  if (input.comp_expiry_days !== undefined) {
    const n = Number(input.comp_expiry_days);
    if (!Number.isInteger(n) || n < 0 || n > MAX_COMP_EXPIRY_DAYS) {
      return `Comp Expiry Days Must Be A Whole Number Between 0 And ${MAX_COMP_EXPIRY_DAYS}`;
    }
  }
  if (input.comp_expiry_warning_days !== undefined) {
    const w = Number(input.comp_expiry_warning_days);
    if (!Number.isInteger(w) || w < 1 || w > MAX_COMP_EXPIRY_WARNING_DAYS) {
      return `Expiry Warning Days Must Be A Whole Number Between 1 And ${MAX_COMP_EXPIRY_WARNING_DAYS}`;
    }
  }
  if (input.comp_expiry_days !== undefined && input.comp_expiry_warning_days !== undefined) {
    const days = Number(input.comp_expiry_days);
    const warn = Number(input.comp_expiry_warning_days);
    if (days > 0 && warn >= days) {
      return 'Expiry Warning Days Must Be Less Than Comp Expiry Days';
    }
  }
  return null;
}

/** Parse a timestamp to ms, or null if invalid. */
function toMs(val) {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  const ms = d.getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Determine a member's latest poker/comp activity timestamp.
 * Uses the latest valid date among last_visit and the member's most recent
 * comp activity log entry; falls back to created_at when neither exists.
 */
export function resolveMemberLastActivity(member, lastLogIso = null) {
  const candidates = [
    toMs(member?.last_visit),
    toMs(lastLogIso),
  ].filter((ms) => ms !== null);

  if (candidates.length > 0) {
    return new Date(Math.max(...candidates)).toISOString();
  }
  const createdMs = toMs(member?.created_at);
  return createdMs !== null ? new Date(createdMs).toISOString() : null;
}

/**
 * Classify a single member's unredeemed comp balance for aging & expiry.
 * Returns null if the member has no positive comp balance.
 */
export function classifyMemberCompAging(
  member,
  { lastActivityIso = null, expiryDays = DEFAULT_COMP_EXPIRY_DAYS, warningDays = DEFAULT_COMP_EXPIRY_WARNING_DAYS, nowMs = Date.now() } = {}
) {
  const balance = round2(Number(member?.comp_balance) || 0);
  if (!(balance > 0)) return null;

  const activityIso = lastActivityIso || resolveMemberLastActivity(member, null);
  const activityMs = toMs(activityIso);
  const inactiveDays = activityMs !== null
    ? Math.max(0, Math.floor((nowMs - activityMs) / DAY_MS))
    : 0;

  let status = 'active';
  let daysUntilExpiry = null;
  let eligibleForExpiry = false;
  let expiringSoon = false;

  if (expiryDays > 0 && activityMs !== null) {
    const remaining = expiryDays - inactiveDays;
    if (remaining <= 0) {
      status = 'eligible_for_expiry';
      daysUntilExpiry = 0;
      eligibleForExpiry = true;
    } else if (remaining <= warningDays) {
      status = 'expiring_soon';
      daysUntilExpiry = remaining;
      expiringSoon = true;
    } else {
      daysUntilExpiry = remaining;
    }
  }

  return {
    id: member.id,
    user_id: member.user_id || null,
    first_name: member.first_name || '',
    last_name: member.last_name || '',
    member_name: `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member',
    member_number: member.member_number || null,
    email: member.email || null,
    phone: member.phone || null,
    comp_balance: balance,
    last_activity_at: activityIso,
    inactive_days: inactiveDays,
    days_until_expiry: daysUntilExpiry,
    status,
    eligible_for_expiry: eligibleForExpiry,
    expiring_soon: expiringSoon,
  };
}

/**
 * Compute full venue comp liability, aging buckets, expiring-soon roster,
 * and eligible-for-expiry roster. Pure function.
 */
export function summarizeCompLiabilityAging(
  members = [],
  {
    lastLogByMember = {},
    expiryDays = DEFAULT_COMP_EXPIRY_DAYS,
    warningDays = DEFAULT_COMP_EXPIRY_WARNING_DAYS,
    now = new Date(),
  } = {}
) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const lookup = lastLogByMember instanceof Map
    ? (id) => lastLogByMember.get(String(id)) || null
    : (id) => (lastLogByMember && lastLogByMember[String(id)]) || null;

  let totalLiability = 0;
  let activeMemberCount = 0;
  let expiringSoonAmount = 0;
  let eligibleExpiryAmount = 0;
  const agingBuckets = {
    under_30: 0,
    days_30_89: 0,
    days_90_179: 0,
    days_180_plus: 0,
  };
  const expiringSoonMembers = [];
  const eligibleMembers = [];

  for (const member of Array.isArray(members) ? members : []) {
    if (!member || !member.id) continue;
    const lastLogIso = lookup(member.id);
    const lastActivityIso = resolveMemberLastActivity(member, lastLogIso);
    const classified = classifyMemberCompAging(member, {
      lastActivityIso,
      expiryDays,
      warningDays,
      nowMs,
    });
    if (!classified) continue;

    activeMemberCount += 1;
    totalLiability += classified.comp_balance;

    if (classified.inactive_days < 30) agingBuckets.under_30 += classified.comp_balance;
    else if (classified.inactive_days < 90) agingBuckets.days_30_89 += classified.comp_balance;
    else if (classified.inactive_days < 180) agingBuckets.days_90_179 += classified.comp_balance;
    else agingBuckets.days_180_plus += classified.comp_balance;

    if (classified.eligible_for_expiry) {
      eligibleExpiryAmount += classified.comp_balance;
      eligibleMembers.push(classified);
    } else if (classified.expiring_soon) {
      expiringSoonAmount += classified.comp_balance;
      expiringSoonMembers.push(classified);
    }
  }

  expiringSoonMembers.sort((a, b) =>
    (a.days_until_expiry ?? 9999) - (b.days_until_expiry ?? 9999)
    || b.comp_balance - a.comp_balance
    || String(a.id).localeCompare(String(b.id))
  );
  eligibleMembers.sort((a, b) =>
    b.comp_balance - a.comp_balance
    || b.inactive_days - a.inactive_days
    || String(a.id).localeCompare(String(b.id))
  );

  return {
    policy: {
      comp_expiry_days: expiryDays,
      comp_expiry_warning_days: warningDays,
    },
    total_liability: round2(totalLiability),
    active_member_count: activeMemberCount,
    expiring_soon_count: expiringSoonMembers.length,
    expiring_soon_amount: round2(expiringSoonAmount),
    eligible_expiry_count: eligibleMembers.length,
    eligible_expiry_amount: round2(eligibleExpiryAmount),
    aging_buckets: {
      under_30: round2(agingBuckets.under_30),
      days_30_89: round2(agingBuckets.days_30_89),
      days_90_179: round2(agingBuckets.days_90_179),
      days_180_plus: round2(agingBuckets.days_180_plus),
    },
    expiring_soon_members: expiringSoonMembers,
    eligible_members: eligibleMembers,
  };
}

/** Deterministic idempotency key for an inactivity expiry ledger entry. */
export function buildExpiryIdempotencyKey(venueId, memberId, dateKey) {
  return `comp-expiry:${venueId}:${memberId}:${dateKey}`;
}

/** Deterministic key for warning deduplication window. */
export function buildWarningWindowKey(expiryDays, dateKey) {
  return `comp-expiry-warn:${expiryDays}d:${dateKey}`;
}
