/**
 * Charity-only Hard Stop access policy.
 * Clubs, home games, and casinos do not have hard stops; only Charity accounts do.
 */
import { hasFeature, normalizeTier } from '@smarter-poker/commander-shared/lib/commander/tierConfig';

export const HARD_STOP_CHARITY_ONLY_ERROR = 'Hard Stop Is Available For Charity Accounts Only';

export function canVenueUseHardStop(tier) {
  if (!tier) return false;
  return hasFeature(normalizeTier(tier), 'hard_stop');
}

export function maskHardStopFields(row) {
  if (!row || typeof row !== 'object') return row;
  return {
    ...row,
    hard_stop_enabled: false,
    hard_stop_time: null,
    last_hard_stop_date: null,
  };
}

export function stripHardStopFields(fields) {
  if (!fields || typeof fields !== 'object') return fields;
  const out = { ...fields };
  delete out.hard_stop_enabled;
  delete out.hard_stop_time;
  delete out.last_hard_stop_date;
  return out;
}

/**
 * Resolve whether a venue is eligible for Hard Stop (Charity tier only).
 * Uses commander_subscriptions (active/trialing), falling back to poker_venues.commander_tier
 * only when no subscription row exists. Fails closed on missing or unreadable records.
 */
export async function resolveVenueHardStopEligibility(supabase, venueId, venueRow = null) {
  if (!supabase || venueId === undefined || venueId === null) {
    return { allowed: false, tier: null };
  }
  try {
    const subQuery = supabase
      .from('commander_subscriptions')
      .select('tier, status, created_at')
      .eq('venue_id', venueId);
    const subRes = typeof subQuery?.order === 'function'
      ? await subQuery.order('created_at', { ascending: false }).limit(1)
      : await subQuery;
    const subRows = Array.isArray(subRes?.data)
      ? subRes.data
      : (subRes?.data ? [subRes.data] : []);
    const sub = subRows[0];
    if (sub) {
      if (['active', 'trialing'].includes(sub.status)) {
        const tier = normalizeTier(sub.tier);
        return { allowed: canVenueUseHardStop(tier), tier };
      }
      return { allowed: false, tier: normalizeTier(sub.tier) };
    }

    let venueTier = venueRow?.commander_tier;
    if (venueTier === undefined && !venueRow) {
      const vQuery = supabase
        .from('poker_venues')
        .select('commander_tier')
        .eq('id', venueId);
      const vRes = typeof vQuery?.maybeSingle === 'function'
        ? await vQuery.maybeSingle()
        : await vQuery;
      venueTier = vRes?.data?.commander_tier;
    }

    if (venueTier) {
      const tier = normalizeTier(venueTier);
      return { allowed: canVenueUseHardStop(tier), tier };
    }
    return { allowed: false, tier: null };
  } catch {
    return { allowed: false, tier: null };
  }
}

export default {
  HARD_STOP_CHARITY_ONLY_ERROR,
  canVenueUseHardStop,
  maskHardStopFields,
  stripHardStopFields,
  resolveVenueHardStopEligibility,
};
