/**
 * Jackpot Solvency & Reserve Risk Forecasting API
 * GET /api/promotions/solvency-forecast?venue_id=...&days=30
 *
 * Reads 30-day commander_jackpot_ledger drops & payouts, active progressive &
 * reserve pool balances, 30-day promotion/high-hand payouts, and 30-day comp
 * awards/redemptions to compute:
 *  - daily_drop_velocity_cents
 *  - projected_days_to_seed_recovery
 *  - double_hit_house_exposure_cents (if primary BBJ hits twice in 30 days)
 *  - promo_net_margin_30d
 *  - pool_forecasts
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnless } from '../../../src/lib/commander/promotionRoles';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { isCompAwardReversal } from '../../../src/lib/commander/compVoids';
import { fromCents, readDedicatedRows, toCents, toVenueIdInt } from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { progressivePoolKey } from '../../../src/lib/commander/progressiveJackpotLedger';

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);
const RESERVE_POOL_KEYS = Object.freeze(['primary_bbj', 'backup_bbj', 'high_hand_pool', 'splash_pot_pool']);
const RESERVE_POOL_LABELS = Object.freeze({
  primary_bbj: 'Primary Bad Beat',
  backup_bbj: 'Backup Seed Pool',
  high_hand_pool: 'High Hand Fund',
  splash_pot_pool: 'Splash Pot Fund',
});
const FORECAST_MAX_ROWS = 20000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/solvency-forecast');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function isMissingTable(error) {
  return Boolean(error && MISSING_TABLE_CODES.has(String(error.code || '')));
}

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function firstParam(val) {
  if (Array.isArray(val)) return val[0] ? String(val[0]).trim() : '';
  return val !== undefined && val !== null ? String(val).trim() : '';
}

/**
 * Pure deterministic jackpot solvency & reserve risk forecast engine.
 */
export function computeJackpotSolvencyForecast({
  ledgerRows = [],
  progressiveJackpots = [],
  reservePools = {},
  compLogs = [],
  compRedemptions = [],
  promotionAwards = [],
  highHands = [],
  windowDays = 30,
} = {}) {
  const days = Math.max(1, Math.min(365, Math.round(Number(windowDays) || 30)));
  const safeLedger = Array.isArray(ledgerRows) ? ledgerRows.filter(Boolean) : [];
  const safeProgressive = (Array.isArray(progressiveJackpots) ? progressiveJackpots.filter(Boolean) : [])
    .filter((j) => String(j.status || 'active').trim().toLowerCase() === 'active');
  const safeCompLogs = Array.isArray(compLogs) ? compLogs.filter(Boolean) : [];
  const safeCompRedemptions = Array.isArray(compRedemptions) ? compRedemptions.filter(Boolean) : [];
  const safeAwards = (Array.isArray(promotionAwards) ? promotionAwards.filter(Boolean) : [])
    .filter((a) => String(a.status || '').trim().toLowerCase() === 'paid');
  const safeHands = (Array.isArray(highHands) ? highHands.filter(Boolean) : [])
    .filter((h) => String(h.status || '').trim().toLowerCase() === 'paid');

  // Aggregate 30d drops and payouts per pool_key
  const dropsByPoolCents = new Map();
  const payoutsByPoolCents = new Map();
  let totalDropsCents = 0;
  let totalJackpotPayoutsCents = 0;

  for (const row of safeLedger) {
    const key = String(row.pool_key || 'primary_bbj');
    const entryType = String(row.entry_type || '').trim().toLowerCase();
    const amtCents = Math.max(0, Math.round(Number(row.amount_cents) || 0));
    if (entryType === 'drop') {
      totalDropsCents += amtCents;
      dropsByPoolCents.set(key, (dropsByPoolCents.get(key) || 0) + amtCents);
    } else if (entryType === 'payout') {
      totalJackpotPayoutsCents += amtCents;
      payoutsByPoolCents.set(key, (payoutsByPoolCents.get(key) || 0) + amtCents);
    }
  }

  const dailyDropVelocityCents = Math.round(totalDropsCents / days);

  // Deduplicate high hands and progressive BBJ payouts from promotion awards
  const linkedHighHandIds = new Set();
  for (const a of safeAwards) {
    const metaId = a?.metadata && typeof a.metadata === 'object' ? a.metadata.high_hand_id : null;
    if (metaId !== null && metaId !== undefined && String(metaId).trim()) {
      linkedHighHandIds.add(String(metaId).trim());
    }
    const m = /High Hand ID (\S+)/i.exec(String(a?.notes || ''));
    if (m && m[1]) linkedHighHandIds.add(m[1].replace(/[.,;)]+$/, ''));
  }
  const paidProgressiveIds = new Set();
  for (const r of safeLedger) {
    if (String(r.entry_type || '').trim().toLowerCase() !== 'payout') continue;
    const pk = String(r.pool_key || '');
    if (pk.startsWith('progressive:')) paidProgressiveIds.add(pk.slice('progressive:'.length));
  }
  const isLinkedBbjAward = (a) => {
    if (String(a.award_type || '').trim().toLowerCase() !== 'bad_beat') return false;
    const jid = a?.metadata && typeof a.metadata === 'object' ? a.metadata.jackpot_id : null;
    return jid !== null && jid !== undefined && paidProgressiveIds.has(String(jid).trim());
  };

  const unlinkedAwardsCents = safeAwards
    .filter((a) => !isLinkedBbjAward(a))
    .reduce((sum, a) => sum + toCents(Math.max(0, Number(a.prize_value) || 0)), 0);
  const standaloneHandsCents = safeHands
    .filter((h) => !linkedHighHandIds.has(String(h.id)))
    .reduce((sum, h) => sum + toCents(Math.max(0, Number(h.prize_amount) || 0)), 0);

  // 30-day comp awards & redemptions
  const compAwardRows = safeCompLogs.filter((c) => {
    const t = String(c.type || '').trim().toLowerCase();
    return t === 'award' || t === 'auto_hourly' || !t;
  });
  const compVoidRows = safeCompLogs.filter((c) => isCompAwardReversal(c));
  const compLogRedeemRows = safeCompLogs.filter((c) => String(c.type || '').trim().toLowerCase() === 'redeem');

  const compsAwardedGrossCents = compAwardRows.reduce((s, c) => s + toCents(Math.abs(Number(c.amount) || 0)), 0);
  const compsVoidedCents = compVoidRows.reduce((s, c) => s + toCents(Math.abs(Number(c.amount) || 0)), 0);
  const compsAwardedNetCents = Math.max(0, compsAwardedGrossCents - compsVoidedCents);

  const validRedemptions = safeCompRedemptions.filter(
    (r) => !['denied', 'voided'].includes(String(r.status || '').trim().toLowerCase())
  );
  const redemptionsTableCents = validRedemptions.reduce(
    (s, r) => s + toCents(Math.max(0, Number(r.cash_value ?? r.comp_amount) || 0)),
    0
  );
  const redemptionsLogCents = compLogRedeemRows.reduce((s, c) => s + toCents(Math.abs(Number(c.amount) || 0)), 0);
  const compsRedeemedCents = Math.max(redemptionsTableCents, redemptionsLogCents);
  const compRedemptionRatePct = compsAwardedNetCents > 0
    ? roundMoney((compsRedeemedCents / compsAwardedNetCents) * 100)
    : (compsRedeemedCents > 0 ? 100 : 0);

  // Build per-pool forecasts across active progressive jackpots and reserve pools
  const poolForecasts = [];
  let totalProgressiveReservesCents = 0;
  let totalReservePoolsCents = 0;

  for (const jp of safeProgressive) {
    const poolKey = progressivePoolKey(jp.id);
    const balCents = toCents(Math.max(0, Number(jp.current_amount) || 0));
    const seedCents = toCents(Math.max(0, Number(jp.seed_amount) || 0));
    const poolDropsCents = dropsByPoolCents.get(poolKey) || 0;
    const poolPayoutsCents = payoutsByPoolCents.get(poolKey) || 0;
    const poolDailyDropCents = Math.round(poolDropsCents / days);
    const recoveryDays = seedCents <= 0
      ? 0
      : (poolDailyDropCents > 0 ? Math.ceil(seedCents / poolDailyDropCents) : null);

    totalProgressiveReservesCents += balCents;

    let riskStatus = 'healthy';
    if (balCents < seedCents || (seedCents > 0 && recoveryDays === null)) {
      riskStatus = 'critical';
    } else if (poolPayoutsCents > poolDropsCents || (recoveryDays !== null && recoveryDays > 60)) {
      riskStatus = 'watch';
    }

    poolForecasts.push({
      pool_key: poolKey,
      pool_name: String(jp.name || 'Progressive Jackpot'),
      pool_type: 'progressive',
      current_balance_cents: balCents,
      current_balance: roundMoney(fromCents(balCents)),
      seed_amount_cents: seedCents,
      seed_amount: roundMoney(fromCents(seedCents)),
      drops_30d_cents: poolDropsCents,
      payouts_30d_cents: poolPayoutsCents,
      daily_drop_velocity_cents: poolDailyDropCents,
      projected_days_to_seed_recovery: recoveryDays,
      risk_status: riskStatus,
    });
  }

  const normalizedReserves = {};
  for (const key of RESERVE_POOL_KEYS) {
    const balCents = toCents(Math.max(0, Number(reservePools?.[key]) || 0));
    normalizedReserves[key] = balCents;
    totalReservePoolsCents += balCents;

    const poolDropsCents = dropsByPoolCents.get(key) || 0;
    const poolPayoutsCents = payoutsByPoolCents.get(key) || 0;
    if (balCents === 0 && poolDropsCents === 0 && poolPayoutsCents === 0) continue;

    const poolDailyDropCents = Math.round(poolDropsCents / days);
    const seedTargetCents = key === 'primary_bbj' ? balCents : 0;
    const recoveryDays = seedTargetCents <= 0
      ? 0
      : (poolDailyDropCents > 0 ? Math.ceil(seedTargetCents / poolDailyDropCents) : null);

    let riskStatus = 'healthy';
    if (poolPayoutsCents > poolDropsCents + balCents) {
      riskStatus = 'critical';
    } else if (poolPayoutsCents > poolDropsCents && poolPayoutsCents > 0) {
      riskStatus = 'watch';
    }

    poolForecasts.push({
      pool_key: key,
      pool_name: RESERVE_POOL_LABELS[key] || key,
      pool_type: 'reserve',
      current_balance_cents: balCents,
      current_balance: roundMoney(fromCents(balCents)),
      seed_amount_cents: seedTargetCents,
      seed_amount: roundMoney(fromCents(seedTargetCents)),
      drops_30d_cents: poolDropsCents,
      payouts_30d_cents: poolPayoutsCents,
      daily_drop_velocity_cents: poolDailyDropCents,
      projected_days_to_seed_recovery: recoveryDays,
      risk_status: riskStatus,
    });
  }

  const totalReservesCents = totalProgressiveReservesCents + totalReservePoolsCents;

  // Primary BBJ double-hit risk calculation (if primary BBJ hits twice in 30 days)
  const sortedProgressive = [...poolForecasts]
    .filter((p) => p.pool_type === 'progressive')
    .sort((a, b) => b.current_balance_cents - a.current_balance_cents);
  const primaryProgressive = sortedProgressive[0] || null;
  const primaryReserveCents = normalizedReserves.primary_bbj || 0;
  const backupReserveCents = normalizedReserves.backup_bbj || 0;

  let primaryBalanceCents = 0;
  let primarySeedTargetCents = 0;
  let secondaryBackupCents = backupReserveCents;
  if (primaryProgressive) {
    primaryBalanceCents = primaryProgressive.current_balance_cents;
    primarySeedTargetCents = primaryProgressive.seed_amount_cents > 0
      ? primaryProgressive.seed_amount_cents
      : primaryProgressive.current_balance_cents;
    // Secondary progressive pools beyond primary can act as backup only if configured;
    // conservatively count only explicit backup_bbj reserve pool for house exposure.
  } else if (primaryReserveCents > 0) {
    primaryBalanceCents = primaryReserveCents;
    primarySeedTargetCents = primaryReserveCents;
  }

  // Hit #1 is funded by primaryBalanceCents; Hit #2 within 30 days requires
  // re-seeding primarySeedTargetCents. Any shortfall beyond backup_bbj is
  // immediate house exposure. Normalize window drops to a 30-day projection so
  // 7d, 30d, and 90d windows at the same daily rate yield identical 30d exposure.
  const projectedDrops30dCents = Math.round((totalDropsCents / days) * 30);
  const doubleHitHouseExposureCents = Math.max(0, primarySeedTargetCents - secondaryBackupCents);
  const doubleHit30dOffsetExposureCents = Math.max(
    0,
    primarySeedTargetCents - secondaryBackupCents - projectedDrops30dCents
  );

  // Overall seed recovery days at current venue daily drop velocity
  const aggregateSeedTargetCents = sortedProgressive.length > 0
    ? sortedProgressive.reduce((s, p) => s + (p.seed_amount_cents || 0), 0)
    : primarySeedTargetCents;
  const projectedDaysToSeedRecovery = aggregateSeedTargetCents <= 0
    ? 0
    : (dailyDropVelocityCents > 0 ? Math.ceil(aggregateSeedTargetCents / dailyDropVelocityCents) : null);

  // Selected-window totals plus 30-day normalized projections
  const totalPayoutsWindowCents = totalJackpotPayoutsCents + unlinkedAwardsCents + standaloneHandsCents;
  const totalPromoOutflowsWindowCents = totalPayoutsWindowCents + compsRedeemedCents;
  const promoNetMarginWindowCents = totalDropsCents - totalPromoOutflowsWindowCents;
  const promoNetMarginWindow = roundMoney(fromCents(promoNetMarginWindowCents));

  const projectedPayouts30dCents = Math.round((totalPayoutsWindowCents / days) * 30);
  const promoNetMargin30dCents = Math.round((promoNetMarginWindowCents / days) * 30);
  const promoNetMargin30d = roundMoney(fromCents(promoNetMargin30dCents));

  let solvencyStatus = 'healthy';
  if (doubleHitHouseExposureCents > 0 && secondaryBackupCents < Math.round(primarySeedTargetCents * 0.5)) {
    solvencyStatus = 'critical';
  } else if (promoNetMargin30dCents < 0) {
    solvencyStatus = totalReservesCents < Math.abs(promoNetMargin30dCents) ? 'critical' : 'deficit';
  } else if (doubleHitHouseExposureCents > 0 || (projectedDaysToSeedRecovery !== null && projectedDaysToSeedRecovery > 45)) {
    solvencyStatus = 'watch';
  }

  return {
    window_days: days,
    solvency_status: solvencyStatus,
    total_reserves_cents: totalReservesCents,
    total_reserves: roundMoney(fromCents(totalReservesCents)),
    total_drops_window_cents: totalDropsCents,
    total_payouts_window_cents: totalPayoutsWindowCents,
    promo_net_margin_window_cents: promoNetMarginWindowCents,
    promo_net_margin_window: promoNetMarginWindow,
    total_drops_30d_cents: projectedDrops30dCents,
    total_payouts_30d_cents: projectedPayouts30dCents,
    daily_drop_velocity_cents: dailyDropVelocityCents,
    daily_drop_velocity: roundMoney(fromCents(dailyDropVelocityCents)),
    projected_days_to_seed_recovery: projectedDaysToSeedRecovery,
    primary_bbj_balance_cents: primaryBalanceCents,
    primary_bbj_seed_target_cents: primarySeedTargetCents,
    backup_reserve_available_cents: secondaryBackupCents,
    double_hit_house_exposure_cents: doubleHitHouseExposureCents,
    double_hit_house_exposure: roundMoney(fromCents(doubleHitHouseExposureCents)),
    double_hit_30d_offset_exposure_cents: doubleHit30dOffsetExposureCents,
    promo_net_margin_30d_cents: promoNetMargin30dCents,
    promo_net_margin_30d: promoNetMargin30d,
    comps_awarded_30d_cents: compsAwardedNetCents,
    comps_awarded_30d: roundMoney(fromCents(compsAwardedNetCents)),
    comps_redeemed_30d_cents: compsRedeemedCents,
    comps_redeemed_30d: roundMoney(fromCents(compsRedeemedCents)),
    comp_redemption_rate_pct: compRedemptionRatePct,
    pool_forecasts: poolForecasts,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnless(res, staff, 'promotion.view')) return;

    const venueId = firstParam(req.query.venue_id) || staff.venue_id;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_FIELDS', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Jackpot Solvency Forecast')) return;

    const rawDays = parseInt(firstParam(req.query.days), 10);
    const windowDays = Number.isInteger(rawDays) ? Math.max(7, Math.min(90, rawDays)) : 30;
    const windowStartIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

    const supabase = getSupabase();
    const venueInt = toVenueIdInt(venueId);

    const paged = (buildQuery, { allowMissingTable = false } = {}) => readAllPages(buildQuery, { maxRows: FORECAST_MAX_ROWS })
      .then(
        (r) => ({ data: r.rows, truncated: r.truncated, error: null }),
        (error) => (
          allowMissingTable && isMissingTable(error)
            ? { data: [], truncated: false, error: null }
            : { data: null, truncated: false, error }
        )
      );

    const [
      ledgerRes,
      progressiveRes,
      settingsRes,
      dedicatedReservesRes,
      compLogRes,
      compRedemptionsRes,
      awardsRes,
      highHandsRes,
    ] = await Promise.all([
      paged(() => supabase
        .from('commander_jackpot_ledger')
        .select('id, pool_key, entry_type, amount_cents, balance_after_cents, created_at')
        .eq('venue_id', venueInt !== null ? venueInt : venueId)
        .gte('created_at', windowStartIso), { allowMissingTable: true }),
      paged(() => supabase
        .from('commander_progressive_jackpots')
        .select('id, name, current_amount, seed_amount, status, venue_id')
        .eq('venue_id', venueId), { allowMissingTable: true }),
      supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', venueId)
        .maybeSingle(),
      // Read the latest balance row per reserve pool independently (indexed on
      // venue_id, pool_key, created_at DESC) so high drop volume in one pool can
      // never evict quiet reserve pools out of a combined row limit.
      Promise.all(
        RESERVE_POOL_KEYS.map((poolKey) =>
          readDedicatedRows(supabase, 'jackpot_ledger', venueId, {
            filters: { pool_key: poolKey },
            limit: 1,
          }).catch(() => ({ available: false, rows: [] }))
        )
      ),
      paged(() => supabase
        .from('commander_member_comp_log')
        .select('id, type, amount, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', windowStartIso)),
      paged(() => supabase
        .from('commander_comp_redemptions')
        .select('id, comp_amount, cash_value, status, processed_at, created_at')
        .eq('venue_id', venueId)
        .gte('created_at', windowStartIso), { allowMissingTable: true }),
      paged(() => supabase
        .from('commander_promotion_awards')
        .select('id, award_type, prize_value, status, paid_at, metadata, notes')
        .eq('venue_id', venueId)
        .eq('status', 'paid')
        .gte('paid_at', windowStartIso)),
      paged(() => supabase
        .from('commander_high_hands')
        .select('id, prize_amount, status, updated_at, created_at')
        .eq('venue_id', venueId)
        .eq('status', 'paid')
        .gte('updated_at', windowStartIso)),
    ]);

    for (const [label, qRes] of [
      ['jackpot_ledger', ledgerRes],
      ['progressive_jackpots', progressiveRes],
      ['venue_settings', settingsRes],
      ['comp_log', compLogRes],
      ['comp_redemptions', compRedemptionsRes],
      ['promotion_awards', awardsRes],
      ['high_hands', highHandsRes],
    ]) {
      if (qRes?.error) {
        console.error(`[promotions/solvency-forecast] ${label} query error:`, qRes.error.message || qRes.error);
        throw qRes.error;
      }
    }

    const desk = settingsRes.data?.desk_customization && typeof settingsRes.data.desk_customization === 'object'
      ? settingsRes.data.desk_customization
      : {};
    const jsonPools = desk.tc_config?.jackpot_pools && typeof desk.tc_config.jackpot_pools === 'object'
      ? desk.tc_config.jackpot_pools
      : {};
    const reserveSource = jsonPools.pools && typeof jsonPools.pools === 'object' ? jsonPools.pools : jsonPools;
    const reservePools = {};
    for (const key of RESERVE_POOL_KEYS) {
      const v = Number(reserveSource[key]);
      reservePools[key] = Number.isFinite(v) && v > 0 ? roundMoney(v) : 0;
    }
    if (Array.isArray(dedicatedReservesRes)) {
      for (let i = 0; i < RESERVE_POOL_KEYS.length; i += 1) {
        const poolKey = RESERVE_POOL_KEYS[i];
        const poolRead = dedicatedReservesRes[i];
        const latestRow = poolRead?.available && Array.isArray(poolRead.rows) ? poolRead.rows[0] : null;
        if (latestRow && latestRow.pool_key === poolKey) {
          reservePools[poolKey] = roundMoney(Math.max(0, fromCents(latestRow.balance_after_cents)));
        }
      }
    }

    const forecast = computeJackpotSolvencyForecast({
      ledgerRows: ledgerRes.data || [],
      progressiveJackpots: progressiveRes.data || [],
      reservePools,
      compLogs: compLogRes.data || [],
      compRedemptions: compRedemptionsRes.data || [],
      promotionAwards: awardsRes.data || [],
      highHands: highHandsRes.data || [],
      windowDays,
    });

    return res.status(200).json({
      success: true,
      data: {
        ...forecast,
        window_start: windowStartIso,
        rows_truncated: Boolean(
          ledgerRes.truncated
          || progressiveRes.truncated
          || compLogRes.truncated
          || compRedemptionsRes.truncated
          || awardsRes.truncated
          || highHandsRes.truncated
        ),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] promotions/solvency-forecast:', err?.code || 'error');
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Compute Jackpot Solvency Forecast' },
      });
    }
  }
}
