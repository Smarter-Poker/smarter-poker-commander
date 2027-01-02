/**
 * Public Venue Offerings API (Opt-In Poker Near Me & Public Club Page Feed)
 * GET /api/commander/public/venue-offerings?venue_id=...
 *
 * Strictly zero-PII and opt-in only:
 * - Membership plans are returned ONLY when `publish_membership_plans === true`
 *   AND `paid_memberships_enabled !== false`, omitting subscriber counts and
 *   internal staff metadata.
 * - Earned Venue Rewards are returned ONLY when `commander_venue_reward_rules`
 *   exists, `enabled === true`, AND `publish_on_public_page === true`.
 */
// Auth: PUBLIC - Opt-in Poker Near Me and public venue offerings feed (zero PII).
import { createHash } from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { isPublicVenueRow } from '../../../src/lib/commander/publicVisibility';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { normalizeSdColor } from '../../../src/lib/commander/sdPalette';
import {
  DEFAULT_REWARD_RULES,
  getActiveRewardTierFields,
  isEarnedRewardPlan,
} from '../../../src/lib/commander/venueRewards';
import { getScoringLabel, parseLeagueConfig } from '../../../src/lib/commander/leagueConfig';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { leagueMatchesVenue } from '../../../src/lib/commander/leagueEscrow';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('public/venue-offerings');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

async function fetchPublicVenueFreerolls(db, venueId) {
  try {
    const q = db
      .from('commander_freerolls')
      .select('id, name, qualification_type, qualification_threshold, scheduled_date, prize_pool, progressive_pool_accrued, status')
      .eq('venue_id', venueId)
      .eq('is_public', true);
    if (!q || typeof q.in !== 'function') return [];
    const { data, error } = await q
      .in('status', ['upcoming', 'qualifying', 'running'])
      .order('scheduled_date', { ascending: true, nullsFirst: false })
      .limit(20);
    if (error) {
      console.warn('[public/venue-offerings] public freerolls lookup skipped:', error?.message || error);
      return [];
    }
    return data || [];
  } catch {
    return [];
  }
}

export function isPublicVenueLeague(league) {
  if (!league || typeof league !== 'object') return false;
  if (league.is_public === false) return false;
  const cfg = parseLeagueConfig(league.scoring_system);
  if (cfg.practice === true) return false;
  if (cfg.is_public === false || cfg.public_standings === false || cfg.visibility === 'private') return false;
  return true;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  if (!applyRateLimit(req, res, LIMITS.read)) return;

  const venueIdStr = String(req.query?.venue_id ?? '');
  if (!/^[1-9]\d{0,15}$/.test(venueIdStr) || !Number.isSafeInteger(Number(venueIdStr))) {
    return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
  }
  const venueId = Number(venueIdStr);

  try {
    const db = getSupabase();
    const [venueRes, settingsRes, rulesRes, plansRes, freerollRows] = await Promise.all([
      db.from('poker_venues').select('id, name, city, state, is_active, is_suppressed, canonical_venue_id').eq('id', venueId).maybeSingle(),
      db.from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle(),
      db.from('commander_venue_reward_rules').select('*').eq('venue_id', venueId).maybeSingle(),
      db.from('commander_membership_plans')
        .select('tier, name, description, color, sort_order, price_daily, price_weekly, price_monthly, price_yearly, comp_multiplier, seat_fee_discount_pct, tournament_discount_pct, priority_waitlist, reserved_seating, free_food_drinks, free_parking, guest_passes_per_month, custom_perks, is_active')
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .limit(50),
      fetchPublicVenueFreerolls(db, venueId),
    ]);

    if (venueRes.error) throw venueRes.error;
    if (settingsRes.error) throw settingsRes.error;
    if (rulesRes.error) throw rulesRes.error;
    if (plansRes.error) throw plansRes.error;
    const freerollsRes = { data: freerollRows };

    const isJaqkDirectVenue = Number(venueRes.data?.id) === 1996 && venueRes.data?.canonical_venue_id == null;
    if ((!venueRowActive(venueRes.data) || !isPublicVenueRow(venueRes.data)) && !isJaqkDirectVenue) {
      return res.status(404).json({ success: false, error: 'Venue Not Found' });
    }

    const tcCfg = settingsRes.data?.desk_customization?.tc_config || {};
    const paidMembershipsEnabled = tcCfg.paid_memberships_enabled !== false;
    const publishPlans = tcCfg.publish_membership_plans === true && paidMembershipsEnabled;

    const publicPlans = publishPlans
      ? (plansRes.data || [])
          .filter((p) => !isEarnedRewardPlan(p))
          .map((p) => ({
            tier: p.tier,
            name: p.name,
            description: p.description || '',
            color: normalizeSdColor(p.color, '#1054AE'),
            price_daily: p.price_daily ?? null,
            price_weekly: p.price_weekly ?? null,
            price_monthly: p.price_monthly ?? null,
            price_yearly: p.price_yearly ?? null,
            comp_multiplier: Number(p.comp_multiplier || 1),
            seat_fee_discount_pct: Number(p.seat_fee_discount_pct || 0),
            tournament_discount_pct: Number(p.tournament_discount_pct || 0),
            priority_waitlist: Boolean(p.priority_waitlist),
            reserved_seating: Boolean(p.reserved_seating),
            free_food_drinks: Boolean(p.free_food_drinks),
            free_parking: Boolean(p.free_parking),
            guest_passes_per_month: Number(p.guest_passes_per_month || 0),
            custom_perks: Array.isArray(p.custom_perks) ? p.custom_perks : [],
          }))
      : null;

    const rulesRow = rulesRes.data;
    let publicRewards = null;
    if (rulesRow && rulesRow.enabled === true && rulesRow.publish_on_public_page === true) {
      const merged = { ...DEFAULT_REWARD_RULES, ...rulesRow };
      const fields = getActiveRewardTierFields(merged.tier_count);
      publicRewards = {
        program_name: merged.program_name,
        points_per_hour: merged.points_per_hour,
        points_per_tournament: merged.points_per_tournament || 0,
        promo_multiplier: Number(merged.promo_multiplier || 1),
        promo_multiplier_label: merged.promo_multiplier_label || '',
        reset_cadence: merged.reset_cadence || 'lifetime',
        tier_count: merged.tier_count || 4,
        tiers: fields.map((f) => ({
          tier: f.tier,
          label: merged[f.labelKey] || f.defaultLabel,
          points: f.pointsKey ? Number(merged[f.pointsKey]) : 0,
          perk: merged[f.perkKey] || '',
          color: normalizeSdColor(merged[f.colorKey], '#1054AE'),
          comp_multiplier: f.compMultKey ? Number(merged[f.compMultKey] || 1) : 1,
          seat_fee_discount_pct: f.seatDiscKey ? Number(merged[f.seatDiscKey] || 0) : 0,
          priority_waitlist: f.priorityKey ? Boolean(merged[f.priorityKey]) : false,
        })),
      };
    }

    let publicLeagues = [];
    try {
      let lQuery = db
        .from('commander_leagues')
        .select('id, name, season, status, venue_id, venues, prize_pool, season_start, season_end, start_date, end_date, scoring_system, created_at')
        .in('status', ['active', 'upcoming']);
      if (typeof lQuery.or === 'function') {
        lQuery = lQuery.or(`venue_id.eq.${venueId},venues.cs.[${venueId}]`);
      } else {
        lQuery = lQuery.eq('venue_id', venueId);
      }
      const { data: rawLeagues, error: leaguesErr } = await lQuery
        .order('created_at', { ascending: false })
        .limit(20);
      if (leaguesErr) throw leaguesErr;

      const eligibleLeagues = (rawLeagues || []).filter(
        (l) =>
          leagueMatchesVenue(l, venueId) &&
          ['active', 'upcoming'].includes(String(l.status || '').toLowerCase()) &&
          isPublicVenueLeague(l)
      );

      const countByLeague = new Map();
      const leagueIds = eligibleLeagues.map((l) => l.id).filter(Boolean);
      if (leagueIds.length > 0) {
        try {
          const { rows: standingRows } = await readAllPages(
            () => db
              .from('commander_league_standings')
              .select('id, league_id').neq('commander_unlisted', true)
              .in('league_id', leagueIds),
            { maxRows: 20000 }
          );
          for (const row of standingRows) {
            if (!row?.league_id) continue;
            const k = String(row.league_id);
            countByLeague.set(k, (countByLeague.get(k) || 0) + 1);
          }
        } catch (cntErr) {
          console.warn('[public/venue-offerings] league player count unavailable:', cntErr?.message || cntErr);
        }
      }

      publicLeagues = eligibleLeagues.map((l) => ({
        id: l.id,
        name: l.name,
        season: l.season || '',
        status: String(l.status || 'active').toLowerCase(),
        prize_pool: Number(l.prize_pool) || 0,
        season_start: l.season_start || l.start_date || null,
        season_end: l.season_end || l.end_date || null,
        scoring_label: getScoringLabel(l.scoring_system),
        player_count: countByLeague.get(String(l.id)) || 0,
      }));
    } catch (leagueErr) {
      console.warn('[public/venue-offerings] leagues lookup skipped:', leagueErr?.message || leagueErr);
      publicLeagues = [];
    }

    const publicFreerolls = (freerollsRes.data || []).map((f) => ({
      id: f.id,
      name: f.name,
      qualification_type: f.qualification_type,
      qualification_threshold: Number(f.qualification_threshold) || 0,
      scheduled_date: f.scheduled_date || null,
      prize_pool: Number(f.prize_pool) || 0,
      progressive_pool_accrued: Math.max(0, Number(f.progressive_pool_accrued) || 0),
      status: f.status,
    }));

    const responseBody = {
      success: true,
      data: {
        venue: {
          id: venueRes.data.id,
          name: venueRes.data.name,
          city: venueRes.data.city || '',
          state: venueRes.data.state || '',
        },
        membership_plans_published: Boolean(publishPlans),
        membership_plans: publicPlans,
        earned_rewards_published: Boolean(publicRewards),
        earned_rewards: publicRewards,
        public_freerolls: publicFreerolls,
        leagues: publicLeagues,
      },
    };

    // B4: Weak ETag + conditional 304 Not Modified
    const digest = createHash('sha256').update(JSON.stringify(responseBody.data)).digest('hex').slice(0, 24);
    const etag = `W/"${digest}"`;
    res.setHeader('ETag', etag);
    const ifNoneMatch = String(req.headers?.['if-none-match'] || '').trim();
    if (
      ifNoneMatch &&
      ifNoneMatch
        .split(',')
        .map((s) => s.trim())
        .some((tag) => tag === etag || tag === `"${digest}"`)
    ) {
      return res.status(304).end();
    }

    return res.status(200).json(responseBody);
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Could Not Load Public Venue Offerings' });
  }
}

function venueRowActive(row) {
  return Boolean(row && row.id && row.is_active !== false);
}
