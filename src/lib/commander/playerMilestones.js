/**
 * Player Milestone, Monthly Hours Tier, Birthday & Front-Desk Win-Back Auto-Redemption Engine
 *
 * Configurable per-venue policy stored in:
 *   commander_venue_settings.desk_customization.milestone_rewards
 *
 * Disabled by default unless explicitly enabled by a venue manager/owner.
 * All comp awards execute strictly through `commander_txn_award_comp` with
 * deterministic idempotency keys and fail-closed self-exclusion / ban enforcement.
 */
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
} from './selfExclusionGuard';
import {
  isChurnWinbackRow,
  extractOutreachMemberKeys,
} from './churnOutreach';
import { noteWrite } from './writeGuard';
import { businessDateKey } from './businessDate';
import { isAutomationPaused } from './automationPause';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_COMP_AMOUNT = 500;
const MAX_TIERS = 10;
const WINBACK_ATTRIBUTION_WINDOW_DAYS = 14;

export const DEFAULT_MILESTONE_POLICY = Object.freeze({
  enabled: false,
  visit_milestones: Object.freeze([
    Object.freeze({ visits: 10, comp: 10 }),
    Object.freeze({ visits: 25, comp: 25 }),
    Object.freeze({ visits: 50, comp: 50 }),
    Object.freeze({ visits: 100, comp: 100 }),
  ]),
  monthly_hours_tiers: Object.freeze([
    Object.freeze({ hours: 40, comp: 25 }),
    Object.freeze({ hours: 100, comp: 75 }),
  ]),
  birthday_comp_amount: 25,
  auto_redeem_winback: true,
});

function round2(n) {
  const val = Number(n);
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function round1(n) {
  const val = Number(n);
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 10) / 10;
}

export function buildVisitMilestoneKey(memberId, count) {
  return `milestone:visit:${String(memberId)}:${Math.floor(Number(count))}`;
}

export function buildMonthlyHoursMilestoneKey(memberId, yyyyMm, tierHours) {
  return `milestone:hours:${String(memberId)}:${String(yyyyMm)}:${Number(tierHours)}`;
}

export function buildBirthdayMilestoneKey(memberId, year) {
  return `milestone:birthday:${String(memberId)}:${String(year)}`;
}

/**
 * Extract venue-local calendar date components safely without UTC off-by-one drift.
 */
export function getVenueLocalDateParts(now = new Date(), timeZone = 'America/Chicago') {
  const d = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date(now || Date.now());
  const safeDate = Number.isFinite(d.getTime()) ? d : new Date();
  let formatted = '';
  try {
    formatted = businessDateKey(safeDate, timeZone || 'America/Chicago', 0);
  } catch {
    formatted = businessDateKey(safeDate, 'America/Chicago', 0);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(formatted);
  if (!match) {
    const year = safeDate.getUTCFullYear();
    const month = safeDate.getUTCMonth() + 1;
    const day = safeDate.getUTCDate();
    return {
      year,
      month,
      day,
      yyyy: String(year),
      yyyyMm: `${year}-${String(month).padStart(2, '0')}`,
      yyyyMmDd: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return {
    year,
    month,
    day,
    yyyy: match[1],
    yyyyMm: `${match[1]}-${match[2]}`,
    yyyyMmDd: formatted,
  };
}

function parseDobMonthDay(dateOfBirth) {
  if (!dateOfBirth) return null;
  const raw = String(dateOfBirth).trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (isoMatch) {
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { month, day };
    }
  }
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(raw);
  if (usMatch) {
    const month = Number(usMatch[1]);
    const day = Number(usMatch[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { month, day };
    }
  }
  return null;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function isBirthdayToday(dateOfBirth, now = new Date(), timeZone = 'America/Chicago') {
  const dob = parseDobMonthDay(dateOfBirth);
  if (!dob) return false;
  const local = getVenueLocalDateParts(now, timeZone);
  if (dob.month === local.month && dob.day === local.day) return true;
  if (dob.month === 2 && dob.day === 29 && !isLeapYear(local.year) && local.month === 2 && local.day === 28) {
    return true;
  }
  return false;
}

export function isBirthdayMonth(dateOfBirth, now = new Date(), timeZone = 'America/Chicago') {
  const dob = parseDobMonthDay(dateOfBirth);
  if (!dob) return false;
  const local = getVenueLocalDateParts(now, timeZone);
  return dob.month === local.month;
}

function normalizeVisitMilestones(raw, fallbackComp = 10) {
  if (!Array.isArray(raw)) {
    return DEFAULT_MILESTONE_POLICY.visit_milestones.map((t) => ({ visits: t.visits, comp: t.comp }));
  }
  const byVisits = new Map();
  for (const item of raw) {
    if (typeof item === 'number' || typeof item === 'string') {
      const visits = Math.floor(Number(item));
      if (Number.isInteger(visits) && visits >= 1 && visits <= 10000) {
        byVisits.set(visits, { visits, comp: round2(Math.max(0, Math.min(MAX_COMP_AMOUNT, Number(fallbackComp) || 0))) });
      }
    } else if (item && typeof item === 'object') {
      const visits = Math.floor(Number(item.visits ?? item.count));
      const comp = round2(Number(item.comp ?? item.comp_amount ?? fallbackComp ?? 0));
      if (Number.isInteger(visits) && visits >= 1 && visits <= 10000 && Number.isFinite(comp) && comp >= 0 && comp <= MAX_COMP_AMOUNT) {
        byVisits.set(visits, { visits, comp });
      }
    }
  }
  return Array.from(byVisits.values())
    .sort((a, b) => a.visits - b.visits)
    .slice(0, MAX_TIERS);
}

function normalizeMonthlyHoursTiers(raw) {
  if (!Array.isArray(raw)) {
    return DEFAULT_MILESTONE_POLICY.monthly_hours_tiers.map((t) => ({ hours: t.hours, comp: t.comp }));
  }
  const byHours = new Map();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const hours = round1(Number(item.hours));
    const comp = round2(Number(item.comp ?? item.comp_amount ?? 0));
    if (Number.isFinite(hours) && hours >= 1 && hours <= 744 && Number.isFinite(comp) && comp >= 0 && comp <= MAX_COMP_AMOUNT) {
      byHours.set(hours, { hours, comp });
    }
  }
  return Array.from(byHours.values())
    .sort((a, b) => a.hours - b.hours)
    .slice(0, MAX_TIERS);
}

/**
 * Read milestone rewards policy from `commander_venue_settings.desk_customization`.
 * Defaults to disabled (`enabled: false`) unless configured by a manager.
 */
export function readMilestonePolicy(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const raw = desk.milestone_rewards && typeof desk.milestone_rewards === 'object' ? desk.milestone_rewards : null;
  if (!raw) {
    return {
      enabled: DEFAULT_MILESTONE_POLICY.enabled,
      visit_milestones: DEFAULT_MILESTONE_POLICY.visit_milestones.map((t) => ({ ...t })),
      monthly_hours_tiers: DEFAULT_MILESTONE_POLICY.monthly_hours_tiers.map((t) => ({ ...t })),
      birthday_comp_amount: DEFAULT_MILESTONE_POLICY.birthday_comp_amount,
      auto_redeem_winback: DEFAULT_MILESTONE_POLICY.auto_redeem_winback,
    };
  }
  const birthdayRaw = raw.birthday_comp_amount !== undefined ? Number(raw.birthday_comp_amount) : DEFAULT_MILESTONE_POLICY.birthday_comp_amount;
  const birthdayComp = Number.isFinite(birthdayRaw) && birthdayRaw >= 0 && birthdayRaw <= MAX_COMP_AMOUNT
    ? round2(birthdayRaw)
    : DEFAULT_MILESTONE_POLICY.birthday_comp_amount;

  return {
    enabled: raw.enabled === true,
    visit_milestones: normalizeVisitMilestones(raw.visit_milestones, raw.visit_comp_amount ?? 10),
    monthly_hours_tiers: normalizeMonthlyHoursTiers(raw.monthly_hours_tiers),
    birthday_comp_amount: birthdayComp,
    auto_redeem_winback: raw.auto_redeem_winback !== false,
  };
}

/**
 * Validate manager/owner PUT payload for milestone rewards policy.
 */
export function validateMilestonePolicy(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Milestone Policy Object Is Required' };
  }
  const src = input.policy && typeof input.policy === 'object' && !Array.isArray(input.policy)
    ? input.policy
    : input;

  if (src.enabled !== undefined && typeof src.enabled !== 'boolean') {
    return { ok: false, error: 'Enabled Flag Must Be True Or False' };
  }
  if (src.auto_redeem_winback !== undefined && typeof src.auto_redeem_winback !== 'boolean') {
    return { ok: false, error: 'Auto Redeem Win-Back Flag Must Be True Or False' };
  }

  let birthdayComp = DEFAULT_MILESTONE_POLICY.birthday_comp_amount;
  if (src.birthday_comp_amount !== undefined) {
    const b = Number(src.birthday_comp_amount);
    if (!Number.isFinite(b) || b < 0 || b > MAX_COMP_AMOUNT) {
      return { ok: false, error: `Birthday Comp Amount Must Be Between $0 And $${MAX_COMP_AMOUNT}` };
    }
    birthdayComp = round2(b);
  }

  let visitMilestones = DEFAULT_MILESTONE_POLICY.visit_milestones.map((t) => ({ ...t }));
  if (src.visit_milestones !== undefined) {
    if (!Array.isArray(src.visit_milestones) || src.visit_milestones.length > MAX_TIERS) {
      return { ok: false, error: `Visit Milestones Must Be A List Of At Most ${MAX_TIERS} Tiers` };
    }
    const defaultVisitComp = src.visit_comp_amount !== undefined ? Number(src.visit_comp_amount) : 10;
    if (!Number.isFinite(defaultVisitComp) || defaultVisitComp < 0 || defaultVisitComp > MAX_COMP_AMOUNT) {
      return { ok: false, error: `Visit Comp Amount Must Be Between $0 And $${MAX_COMP_AMOUNT}` };
    }
    const seen = new Set();
    const parsed = [];
    for (const item of src.visit_milestones) {
      const visits = typeof item === 'number' || typeof item === 'string'
        ? Number(item)
        : Number(item?.visits ?? item?.count);
      const comp = typeof item === 'number' || typeof item === 'string'
        ? defaultVisitComp
        : Number(item?.comp ?? item?.comp_amount ?? defaultVisitComp);
      if (!Number.isInteger(visits) || visits < 1 || visits > 10000) {
        return { ok: false, error: 'Each Visit Milestone Count Must Be A Whole Number Between 1 And 10000' };
      }
      if (!Number.isFinite(comp) || comp < 0 || comp > MAX_COMP_AMOUNT) {
        return { ok: false, error: `Each Visit Milestone Comp Must Be Between $0 And $${MAX_COMP_AMOUNT}` };
      }
      if (seen.has(visits)) {
        return { ok: false, error: `Duplicate Visit Milestone Tier: ${visits}` };
      }
      seen.add(visits);
      parsed.push({ visits, comp: round2(comp) });
    }
    visitMilestones = parsed.sort((a, b) => a.visits - b.visits);
  }

  let monthlyHoursTiers = DEFAULT_MILESTONE_POLICY.monthly_hours_tiers.map((t) => ({ ...t }));
  if (src.monthly_hours_tiers !== undefined) {
    if (!Array.isArray(src.monthly_hours_tiers) || src.monthly_hours_tiers.length > MAX_TIERS) {
      return { ok: false, error: `Monthly Hours Tiers Must Be A List Of At Most ${MAX_TIERS} Tiers` };
    }
    const seen = new Set();
    const parsed = [];
    for (const item of src.monthly_hours_tiers) {
      if (!item || typeof item !== 'object') {
        return { ok: false, error: 'Each Monthly Hours Tier Must Specify Hours And Comp Amount' };
      }
      const hours = Number(item.hours);
      const comp = Number(item.comp ?? item.comp_amount);
      if (!Number.isFinite(hours) || hours < 1 || hours > 744) {
        return { ok: false, error: 'Each Monthly Hours Threshold Must Be Between 1 And 744 Hours' };
      }
      if (!Number.isFinite(comp) || comp < 0 || comp > MAX_COMP_AMOUNT) {
        return { ok: false, error: `Each Monthly Hours Comp Must Be Between $0 And $${MAX_COMP_AMOUNT}` };
      }
      const cleanHours = round1(hours);
      if (seen.has(cleanHours)) {
        return { ok: false, error: `Duplicate Monthly Hours Tier: ${cleanHours}` };
      }
      seen.add(cleanHours);
      parsed.push({ hours: cleanHours, comp: round2(comp) });
    }
    monthlyHoursTiers = parsed.sort((a, b) => a.hours - b.hours);
  }

  return {
    ok: true,
    policy: {
      enabled: src.enabled === true,
      visit_milestones: visitMilestones,
      monthly_hours_tiers: monthlyHoursTiers,
      birthday_comp_amount: birthdayComp,
      auto_redeem_winback: src.auto_redeem_winback !== false,
    },
  };
}

/**
 * Sum played hours for sessions whose start timestamp falls in the venue-local month.
 */
export function computeMonthlyHoursFromSessions(sessions = [], now = new Date(), timeZone = 'America/Chicago') {
  const local = getVenueLocalDateParts(now, timeZone);
  let totalMinutes = 0;
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || typeof s !== 'object') continue;
    const startRaw = s.started_at || s.created_at;
    if (!startRaw) continue;
    const sessionParts = getVenueLocalDateParts(new Date(startRaw), timeZone);
    if (sessionParts.yyyyMm !== local.yyyyMm) continue;

    let mins = Number(s.duration_minutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      const startMs = new Date(startRaw).getTime();
      const endMs = s.ended_at ? new Date(s.ended_at).getTime() : NaN;
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        const paused = Math.max(0, Number(s.total_paused_minutes) || 0);
        mins = Math.max(0, (endMs - startMs) / 60000 - paused);
      } else {
        mins = 0;
      }
    }
    if (Number.isFinite(mins) && mins > 0) {
      totalMinutes += mins;
    }
  }
  return round1(totalMinutes / 60);
}

/**
 * Compute player-facing milestone progress & birthday reward summary for /commander/my-promos.
 */
export function computeMemberMilestoneProgress({
  policy,
  member,
  monthlyHours = 0,
  awardedKeys = [],
  now = new Date(),
  timeZone = 'America/Chicago',
} = {}) {
  const resolvedPolicy = policy || readMilestonePolicy(null);
  const local = getVenueLocalDateParts(now, timeZone);
  const awardedSet = new Set(Array.isArray(awardedKeys) ? awardedKeys.map(String) : []);
  const memberId = member?.id ? String(member.id) : '';
  const totalVisits = Math.max(0, Math.floor(Number(member?.total_visits) || 0));
  const cleanMonthlyHours = round1(Math.max(0, Number(monthlyHours) || 0));

  const visitMilestones = resolvedPolicy.visit_milestones.map((tier) => {
    const key = memberId ? buildVisitMilestoneKey(memberId, tier.visits) : '';
    const achieved = totalVisits >= tier.visits || (key && awardedSet.has(key));
    return {
      visits: tier.visits,
      comp: tier.comp,
      achieved: Boolean(achieved),
    };
  });

  const nextVisit = visitMilestones.find((t) => !t.achieved) || null;
  const nextVisitMilestone = nextVisit
    ? {
        target_visits: nextVisit.visits,
        remaining_visits: Math.max(0, nextVisit.visits - totalVisits),
        comp_amount: nextVisit.comp,
      }
    : null;

  const monthlyHoursTiers = resolvedPolicy.monthly_hours_tiers.map((tier) => {
    const key = memberId ? buildMonthlyHoursMilestoneKey(memberId, local.yyyyMm, tier.hours) : '';
    const achieved = cleanMonthlyHours >= tier.hours || (key && awardedSet.has(key));
    return {
      hours: tier.hours,
      comp: tier.comp,
      achieved: Boolean(achieved),
    };
  });

  const nextHours = monthlyHoursTiers.find((t) => !t.achieved) || null;
  const nextHoursTier = nextHours
    ? {
        target_hours: nextHours.hours,
        remaining_hours: round1(Math.max(0, nextHours.hours - cleanMonthlyHours)),
        comp_amount: nextHours.comp,
      }
    : null;

  const dobOnFile = Boolean(parseDobMonthDay(member?.date_of_birth));
  const birthdayKey = memberId ? buildBirthdayMilestoneKey(memberId, local.yyyy) : '';
  const birthdayClaimedThisYear = Boolean(birthdayKey && awardedSet.has(birthdayKey));

  return {
    enabled: Boolean(resolvedPolicy.enabled),
    month_key: local.yyyyMm,
    total_visits: totalVisits,
    visit_milestones: visitMilestones,
    next_visit_milestone: nextVisitMilestone,
    monthly_hours: cleanMonthlyHours,
    monthly_hours_tiers: monthlyHoursTiers,
    next_hours_tier: nextHoursTier,
    birthday: {
      on_file: dobOnFile,
      is_birthday_month: dobOnFile && isBirthdayMonth(member?.date_of_birth, now, timeZone),
      is_birthday_today: dobOnFile && isBirthdayToday(member?.date_of_birth, now, timeZone),
      birthday_comp_amount: resolvedPolicy.birthday_comp_amount,
      claimed_this_year: birthdayClaimedThisYear,
    },
  };
}

/**
 * Fail-closed compliance gate: returns true only when member is strictly eligible
 * (not banned, not suspended, no note-tag exclusion, no active DB exclusion).
 */
async function isMemberEligibleForRewards(supabase, { venueId, member }) {
  if (!supabase || !venueId || !member?.id) return false;
  const status = String(member.membership_status || 'active').trim().toLowerCase();
  if (status === 'banned' || status === 'suspended' || status === 'self_excluded') {
    return false;
  }
  if (evaluateMemberExclusionRecord({ member }).excluded) {
    return false;
  }

  try {
    const candidateIds = Array.from(new Set([member.id, member.user_id].filter(Boolean).map(String)));
    const [byPlayerRes, byMemberRes] = await Promise.all([
      candidateIds.length > 0
        ? supabase
            .from('commander_self_exclusions')
            .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
            .in('player_id', candidateIds)
            .is('lifted_at', null)
            .limit(20)
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from('commander_self_exclusions')
        .select('id, player_id, member_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
        .eq('member_id', member.id)
        .is('lifted_at', null)
        .limit(20),
    ]);

    if (byPlayerRes.error || byMemberRes.error) {
      console.warn('[playerMilestones] self-exclusion check failed (fail-closed):', (byPlayerRes.error || byMemberRes.error)?.message);
      return false;
    }

    const nowMs = Date.now();
    const combined = [...(byPlayerRes.data || []), ...(byMemberRes.data || [])];
    const hasExclusion = combined.some((row) => {
      const scope = String(row?.scope || '').trim().toLowerCase();
      const applies = scope === 'global' || scope === 'all' || exclusionAppliesToVenue(row, venueId);
      return applies && evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded;
    });

    return !hasExclusion;
  } catch (err) {
    console.warn('[playerMilestones] self-exclusion check exception (fail-closed):', err?.message || err);
    return false;
  }
}

/**
 * Idempotently evaluate and award visit milestones, monthly hours milestones,
 * and birthday comp rewards via `commander_txn_award_comp`.
 * Never throws; never awards to banned, suspended, or self-excluded members.
 */
export async function evaluateAndAwardMemberMilestones(supabase, {
  venueId,
  member,
  now = new Date(),
  processedBy = null,
} = {}) {
  try {
    if (!supabase || !venueId || !member?.id) {
      return { awarded: [], skipped: 'invalid_input', monthly_hours: 0 };
    }

    if (await isAutomationPaused(supabase, venueId)) {
      return { awarded: [], skipped: 'automation_paused', monthly_hours: 0 };
    }

    const eligible = await isMemberEligibleForRewards(supabase, { venueId, member });
    if (!eligible) {
      return { awarded: [], skipped: 'member_ineligible', monthly_hours: 0 };
    }

    const [settingsRes, venueRes] = await Promise.all([
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      supabase
        .from('poker_venues')
        .select('timezone')
        .eq('id', venueId)
        .maybeSingle(),
    ]);

    if (settingsRes.error) {
      console.warn('[playerMilestones] settings read warning:', settingsRes.error.message || settingsRes.error);
      return { awarded: [], skipped: 'settings_error', monthly_hours: 0 };
    }
    if (venueRes.error) {
      console.warn('[playerMilestones] venue timezone read warning:', venueRes.error.message || venueRes.error);
    }

    const policy = readMilestonePolicy(settingsRes.data?.desk_customization);
    if (!policy.enabled) {
      return { awarded: [], skipped: 'disabled', monthly_hours: 0 };
    }

    const timeZone = venueRes.data?.timezone || 'America/Chicago';
    const nowDate = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date(now || Date.now());
    const local = getVenueLocalDateParts(nowDate, timeZone);
    const totalVisits = Math.max(0, Math.floor(Number(member.total_visits) || 0));

    // Read current month table sessions (bounded window starting 35 days ago to cover timezone edge)
    let monthlyHours = 0;
    if (policy.monthly_hours_tiers.length > 0) {
      const lookbackIso = new Date(nowDate.getTime() - 35 * DAY_MS).toISOString();
      const { data: sessRows, error: sessErr } = await supabase
        .from('commander_table_sessions')
        .select('id, duration_minutes, started_at, ended_at, total_paused_minutes, status')
        .eq('venue_id', venueId)
        .eq('member_id', member.id)
        .gte('started_at', lookbackIso)
        .limit(500);
      if (sessErr) {
        console.warn('[playerMilestones] monthly sessions lookup warning:', sessErr.message || sessErr);
      } else {
        monthlyHours = computeMonthlyHoursFromSessions(sessRows || [], nowDate, timeZone);
      }
    }

    // Build eligible milestone candidates
    const candidates = [];

    for (const tier of policy.visit_milestones) {
      if (tier.comp > 0 && totalVisits === tier.visits) {
        candidates.push({
          kind: 'visit',
          tier_value: tier.visits,
          amount: tier.comp,
          idempotency_key: buildVisitMilestoneKey(member.id, tier.visits),
          reason: `Visit Milestone Bonus (${tier.visits} Visits)`,
          notes: `Automatic Visit Milestone Award (${tier.visits} Visits)`,
          title: `${tier.visits}-Visit Milestone Bonus`,
          message: `Congratulations! You Reached ${tier.visits} Visits And Earned $${tier.comp.toFixed(2)} In Comps.`,
        });
      }
    }

    for (const tier of policy.monthly_hours_tiers) {
      if (tier.comp > 0 && monthlyHours >= tier.hours) {
        candidates.push({
          kind: 'monthly_hours',
          tier_value: tier.hours,
          amount: tier.comp,
          idempotency_key: buildMonthlyHoursMilestoneKey(member.id, local.yyyyMm, tier.hours),
          reason: `Monthly Play Milestone (${tier.hours} Hours - ${local.yyyyMm})`,
          notes: `Automatic Monthly Hours Milestone Award (${tier.hours}h In ${local.yyyyMm})`,
          title: `${tier.hours}-Hour Monthly Milestone Bonus`,
          message: `Congratulations! You Played ${tier.hours}+ Hours This Month And Earned $${tier.comp.toFixed(2)} In Comps.`,
        });
      }
    }

    if (policy.birthday_comp_amount > 0 && isBirthdayToday(member.date_of_birth, nowDate, timeZone)) {
      candidates.push({
        kind: 'birthday',
        tier_value: local.year,
        amount: policy.birthday_comp_amount,
        idempotency_key: buildBirthdayMilestoneKey(member.id, local.yyyy),
        reason: `Birthday Bonus Comp (${local.yyyy})`,
        notes: `Automatic Birthday Comp Award (${local.yyyyMmDd})`,
        title: 'Happy Birthday Comp Bonus',
        message: `Happy Birthday! We Added $${policy.birthday_comp_amount.toFixed(2)} In Birthday Comps To Your Account.`,
      });
    }

    if (candidates.length === 0) {
      return { awarded: [], skipped: null, monthly_hours: monthlyHours };
    }

    const awarded = [];
    const linkedUserId = member.user_id && UUID_RE.test(String(member.user_id)) ? String(member.user_id) : null;
    const staffActor = processedBy && UUID_RE.test(String(processedBy)) ? String(processedBy) : null;

    for (const c of candidates) {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('commander_txn_award_comp', {
        p_member_id: member.id,
        p_venue_id: Number(venueId),
        p_log_amount: c.amount,
        p_comp_delta: c.amount,
        p_time_delta: 0,
        p_earned_delta: c.amount,
        p_redeemed_delta: 0,
        p_type: 'award',
        p_reason: c.reason,
        p_authorized_by: 'Milestone Rewards',
        p_authorized_pin: false,
        p_processed_by: staffActor,
        p_comp_category: 'cash_bonus',
        p_notes: c.notes,
        p_idempotency_key: c.idempotency_key,
      });

      if (rpcErr) {
        console.warn('[playerMilestones] comp RPC warning:', c.idempotency_key, rpcErr.message || rpcErr);
        continue;
      }
      if (rpcData?.replayed === true) {
        continue;
      }

      const newCompBalance = rpcData?.member?.comp_balance !== undefined && rpcData?.member?.comp_balance !== null
        ? Number(rpcData.member.comp_balance)
        : null;

      awarded.push({
        kind: c.kind,
        tier_value: c.tier_value,
        reason: c.reason,
        amount: c.amount,
        idempotency_key: c.idempotency_key,
        ...(newCompBalance !== null ? { new_comp_balance: newCompBalance } : {}),
      });

      if (linkedUserId) {
        const nowIso = nowDate.toISOString();
        const notifRes = await supabase
          .from('commander_notifications')
          .insert({
            venue_id: Number(venueId),
            player_id: linkedUserId,
            notification_type: 'promotion',
            channel: 'in_app',
            title: c.title,
            message: c.message,
            status: 'sent',
            sent_at: nowIso,
            metadata: {
              source: 'player_milestone',
              milestone_kind: c.kind,
              member_id: member.id,
              comp_amount: c.amount,
              idempotency_key: c.idempotency_key,
            },
          });
        noteWrite(notifRes, 'playerMilestones:commander_notifications.insert');
      }
    }

    return { awarded, skipped: null, monthly_hours: monthlyHours };
  } catch (err) {
    console.warn('[playerMilestones] evaluateAndAwardMemberMilestones warning:', err?.message || err);
    return { awarded: [], skipped: 'error', monthly_hours: 0 };
  }
}

/**
 * Attribute a returning member's front-desk check-in or QR scan against a recent
 * (14-day) `churn_winback` outreach notification.
 * Strictly idempotent: marks unattributed win-back campaign metadata once with
 * `returned_at`, `return_checkin_source`, and `redeemed: true`.
 */
export async function attributeFrontDeskWinBackReturn(supabase, {
  venueId,
  member,
  now = new Date(),
  source = 'front_desk_checkin',
} = {}) {
  try {
    if (!supabase || !venueId || !member?.id) {
      return { redeemed_offer: null };
    }

    if (await isAutomationPaused(supabase, venueId)) {
      return { redeemed_offer: null, skipped: 'automation_paused' };
    }

    const eligible = await isMemberEligibleForRewards(supabase, { venueId, member });
    if (!eligible) {
      return { redeemed_offer: null, skipped: 'member_ineligible' };
    }

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[playerMilestones] win-back settings read warning:', settingsErr.message || settingsErr);
    } else {
      const policy = readMilestonePolicy(settingsRow?.desk_customization);
      if (policy.auto_redeem_winback === false) {
        return { redeemed_offer: null, skipped: 'disabled' };
      }
    }

    const nowDate = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date(now || Date.now());
    const nowIso = nowDate.toISOString();
    const cutoffIso = new Date(nowDate.getTime() - WINBACK_ATTRIBUTION_WINDOW_DAYS * DAY_MS).toISOString();

    const { data: notifRows, error: notifErr } = await supabase
      .from('commander_notifications')
      .select('id, venue_id, player_id, notification_type, channel, title, message, status, sent_at, created_at, metadata')
      .eq('venue_id', venueId)
      .eq('notification_type', 'promotion')
      .in('status', ['sent', 'delivered'])
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(200);

    if (notifErr) {
      console.warn('[playerMilestones] win-back notification lookup warning:', notifErr.message || notifErr);
      return { redeemed_offer: null };
    }

    const targetKeys = extractOutreachMemberKeys({
      member_id: member.id,
      player_id: member.user_id || null,
      metadata: { linked_user_id: member.user_id || null },
    });
    if (targetKeys.size === 0) {
      return { redeemed_offer: null };
    }

    const matchingRows = (notifRows || []).filter((row) => {
      const statusLower = String(row?.status || '').trim().toLowerCase();
      if (statusLower !== 'sent' && statusLower !== 'delivered') return false;
      if (!isChurnWinbackRow(row)) return false;
      const sentMs = new Date(row.sent_at || row.created_at || 0).getTime();
      if (!Number.isFinite(sentMs) || sentMs > nowDate.getTime() + 60000) return false;
      const rowKeys = extractOutreachMemberKeys(row);
      for (const k of targetKeys) {
        if (rowKeys.has(k)) return true;
      }
      return false;
    });

    if (matchingRows.length === 0) {
      return { redeemed_offer: null };
    }

    // Group by idempotency_key (multi-channel win-back sends share one campaign key)
    const latestRow = matchingRows[0];
    const latestMeta = latestRow.metadata && typeof latestRow.metadata === 'object' ? latestRow.metadata : {};
    const campaignKey = latestMeta.idempotency_key ? String(latestMeta.idempotency_key) : null;
    const campaignRows = campaignKey
      ? matchingRows.filter((r) => String(r?.metadata?.idempotency_key || '') === campaignKey)
      : [latestRow];

    // Idempotency guard: if ANY row in this win-back campaign was already attributed, stop
    const alreadyRedeemed = campaignRows.some(
      (r) => r?.metadata?.redeemed === true || Boolean(r?.metadata?.returned_at)
    );
    if (alreadyRedeemed) {
      return { redeemed_offer: null, already_redeemed: true };
    }

    for (const row of campaignRows) {
      const prevMeta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      const nextMeta = {
        ...prevMeta,
        returned_at: nowIso,
        return_checkin_source: source,
        redeemed: true,
        redeemed_at: nowIso,
      };
      const { error: updErr } = await supabase
        .from('commander_notifications')
        .update({ metadata: nextMeta })
        .eq('id', row.id)
        .eq('venue_id', venueId);
      if (updErr) {
        console.warn('[playerMilestones] win-back attribution update warning:', row.id, updErr.message || updErr);
      }
    }

    return {
      redeemed_offer: {
        notification_id: latestRow.id,
        offer_title: String(latestMeta.offer_title || latestRow.title || 'Win-Back Offer').trim(),
        offer_code: String(latestMeta.offer_code || 'WINBACK').trim(),
        comp_amount: round2(Number(latestMeta.comp_amount || 0)),
        sent_at: latestRow.sent_at || latestRow.created_at || null,
        returned_at: nowIso,
        return_checkin_source: source,
        banner: 'Welcome Back! Win-Back Offer Redeemed',
      },
    };
  } catch (err) {
    console.warn('[playerMilestones] attributeFrontDeskWinBackReturn warning:', err?.message || err);
    return { redeemed_offer: null };
  }
}

export default {
  DEFAULT_MILESTONE_POLICY,
  readMilestonePolicy,
  validateMilestonePolicy,
  getVenueLocalDateParts,
  isBirthdayToday,
  isBirthdayMonth,
  buildVisitMilestoneKey,
  buildMonthlyHoursMilestoneKey,
  buildBirthdayMilestoneKey,
  computeMonthlyHoursFromSessions,
  computeMemberMilestoneProgress,
  evaluateAndAwardMemberMilestones,
  attributeFrontDeskWinBackReturn,
};
