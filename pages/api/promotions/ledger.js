// @ts-check
/**
 * Promotions Ledger and Daily Report (2026-12-11, lane 3)
 * GET /api/commander/promotions/ledger?venue_id=...&from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * Every award, cage payout, void and jackpot pool entry in the venue's
 * business days `from` through `to` (default today), with who, when, amount
 * and source, plus the daily report (jackpot money held vs paid out, high
 * hand prizes paid, awards paid and voided). Read only; built from existing
 * tables (src/lib/commander/promotionsLedger.js says which).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, businessDayRange, isDateKey, diffDaysKeys } from '../../../src/lib/commander/businessDate';
import { readDedicatedRows, fromCents, toVenueIdInt } from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { PROGRESSIVE_POOL_PREFIX } from '../../../src/lib/commander/progressiveJackpotLedger';
import { canDo, reasonFor } from '../../../src/lib/commander/promotionRoles';
import { buildPromotionsLedger } from '../../../src/lib/commander/promotionsLedger';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

const MAX_DAYS = 93;
const ROW_CAP = 50000;
/** @type {Record<string, string>} */
const POOL_LABELS = {
  primary_bbj: 'Primary Bad Beat',
  backup_bbj: 'Backup Seed Pool',
  high_hand_pool: 'High Hand Fund',
  splash_pot_pool: 'Splash Pot Fund',
};

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/ledger');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function okOrMissing(read) {
  if (read.error && !['42P01', 'PGRST205'].includes(String(read.error.code))) throw read.error;
  return read.data || [];
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (!canDo(staff, 'ledger.view')) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: reasonFor('ledger.view') });
    }
    const venueId = req.query.venue_id || staff.venue_id || null;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Promotions Ledger')) return undefined;

    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const today = businessDateKey(new Date(), timeZone, rolloverHour);
    const from = isDateKey(String(req.query.from || '')) ? String(req.query.from) : today;
    const to = isDateKey(String(req.query.to || '')) ? String(req.query.to) : from;
    if (to < from) return res.status(400).json({ success: false, error: 'The End Date Is Before The Start Date' });
    if (diffDaysKeys(from, to) >= MAX_DAYS) {
      return res.status(400).json({ success: false, error: `Choose ${MAX_DAYS} Days Or Fewer` });
    }
    const rangeBounds = businessDayRange(from, timeZone, rolloverHour);
    const endRangeBounds = businessDayRange(to, timeZone, rolloverHour);
    const startIso = rangeBounds ? rangeBounds.start : new Date(0).toISOString();
    const endIso = endRangeBounds ? endRangeBounds.end : new Date().toISOString();

    /**
     * @param {() => any} buildQuery
     * @param {Array<[string, 'asc' | 'desc']> | null} [sortKeys]
     */
    const paged = (buildQuery, sortKeys = null) => readAllPages(buildQuery, { maxRows: ROW_CAP })
      .then(
        (r) => ({ data: sortKeys ? sortRows(r.rows, sortKeys) : r.rows, truncated: r.truncated, error: null }),
        (error) => ({ data: null, truncated: false, error })
      );
    const awardCols = 'id, promotion_id, player_id, player_name, award_type, prize_value, prize_description, status, approved_by, approved_at, paid_at, created_at, metadata, game_details, notes';
    const progressiveCols = 'id, pool_key, entry_type, amount_cents, balance_after_cents, notes, created_by, created_at';
    const [awardsCreated, awardsPaid, awardsTouched, payoutsMade, payoutsVoided, hands, jackpots, promos, settings, progressiveRead, firstProgressive, taxEventsRead] = await Promise.all([
      paged(() => sb.from('commander_promotion_awards').select(awardCols).eq('venue_id', venueId).gte('created_at', startIso).lt('created_at', endIso)),
      paged(() => sb.from('commander_promotion_awards').select(awardCols).eq('venue_id', venueId).gte('paid_at', startIso).lt('paid_at', endIso)),
      // A void stamps metadata.updated_at; void rows recorded before the range are found here.
      paged(() => sb.from('commander_promotion_awards').select(awardCols).eq('venue_id', venueId).eq('status', 'void').lt('created_at', endIso), [['created_at', 'desc']]),
      paged(() => sb.from('commander_cash_transactions').select('id, amount, player_name, notes, idempotency_key, processed_by, created_at, voided_at, voided_by, void_reason, table_number')
        .eq('venue_id', venueId).like('idempotency_key', 'promo-payout:%').gte('created_at', startIso).lt('created_at', endIso)),
      paged(() => sb.from('commander_cash_transactions').select('id, amount, player_name, notes, idempotency_key, processed_by, created_at, voided_at, voided_by, void_reason, table_number')
        .eq('venue_id', venueId).like('idempotency_key', 'promo-payout:%').gte('voided_at', startIso).lt('voided_at', endIso)),
      paged(() => sb.from('commander_high_hands').select('id, player_name, prize_amount, status, verified_by, updated_at, created_at, notes')
        .eq('venue_id', venueId).eq('status', 'paid').gte('updated_at', startIso).lt('updated_at', endIso)),
      sb.from('commander_progressive_jackpots').select('id, name, current_amount, status').eq('venue_id', venueId).limit(500),
      sb.from('commander_promotions').select('id, name').eq('venue_id', venueId).limit(1000),
      sb.from('commander_venue_settings').select('desk_customization').eq('venue_id', venueId).maybeSingle(),
      // The progressive jackpot cards' money rows in the range, and the
      // first one ever (drops before it were never itemized).
      paged(() => sb.from('commander_jackpot_ledger').select(progressiveCols).eq('venue_id', toVenueIdInt(venueId))
        .like('pool_key', `${PROGRESSIVE_POOL_PREFIX}%`).gte('created_at', startIso).lt('created_at', endIso), [['created_at', 'desc']]),
      sb.from('commander_jackpot_ledger').select('created_at').eq('venue_id', toVenueIdInt(venueId))
        .like('pool_key', `${PROGRESSIVE_POOL_PREFIX}%`).order('created_at', { ascending: true }).limit(1),
      paged(() => sb.from('commander_tax_events')
        .select('id, event_type, event_date, gross_amount, net_amount, w2g_generated, notes, created_at')
        .eq('venue_id', toVenueIdInt(venueId))
        .gte('event_date', from)
        .lte('event_date', to)),
    ]);

    const byId = (lists) => {
      const m = new Map();
      for (const list of lists) for (const r of list) m.set(r.id, r);
      return [...m.values()];
    };
    const awards = byId([okOrMissing(awardsCreated), okOrMissing(awardsPaid), okOrMissing(awardsTouched)]);
    const payouts = byId([okOrMissing(payoutsMade), okOrMissing(payoutsVoided)]);

    // Jackpot pool ledger: the dedicated table when installed, else its JSON mirror.
    const desk = settings.data?.desk_customization && typeof settings.data.desk_customization === 'object' ? settings.data.desk_customization : {};
    const jsonPools = desk.tc_config?.jackpot_pools && typeof desk.tc_config.jackpot_pools === 'object' ? desk.tc_config.jackpot_pools : {};
    const jsonEntries = Array.isArray(jsonPools.entries) ? jsonPools.entries : [];
    /** @type {Record<string, number>} */
    const pools = {};
    for (const key of Object.keys(POOL_LABELS)) {
      const v = Number((jsonPools.pools || jsonPools)[key]);
      pools[key] = Number.isFinite(v) && v > 0 ? v : 0;
    }
    // Reserve pools only: progressive:<id> rows are read above.
    const dedicated = await readDedicatedRows(sb, 'jackpot_ledger', venueId, { limit: 1000, in: { pool_key: Object.keys(POOL_LABELS) } });
    let poolEntries = jsonEntries;
    if (dedicated.available && dedicated.rows.length > 0) {
      const seen = new Set();
      for (const r of dedicated.rows) {
        if (POOL_LABELS[r.pool_key] && !seen.has(r.pool_key)) {
          pools[r.pool_key] = Math.max(0, fromCents(r.balance_after_cents));
          seen.add(r.pool_key);
        }
      }
      const ids = new Set(dedicated.rows.map((r) => String(r.id)));
      poolEntries = [
        ...dedicated.rows.filter((r) => r.entry_type !== 'transfer_in').map((r) => ({
          id: String(r.id), at: r.created_at, pool: r.pool_key, entry_type: r.entry_type,
          amount: fromCents(r.amount_cents), actor: r.created_by || 'Manager', note: r.notes || '',
        })),
        ...jsonEntries.filter((e) => !ids.has(String(e.id))),
      ];
    }
    poolEntries = poolEntries.map((e) => ({ ...e, pool_label: POOL_LABELS[e.pool] || e.pool }));

    const staffIds = [...new Set([
      ...awards.flatMap((a) => [a.approved_by, a.metadata?.updated_by]),
      ...payouts.flatMap((p) => [p.processed_by, p.voided_by]),
      ...okOrMissing(hands).map((h) => h.verified_by),
    ].filter(Boolean))];
    let staffNames = new Map();
    if (staffIds.length) {
      const { data: staffRows, error: staffErr } = await sb.from('commander_staff').select('id, display_name').in('id', staffIds).limit(500);
      // Names are a convenience; the ledger still loads without them.
      if (staffErr) console.warn('[promotions/ledger] staff names failed:', staffErr.message || staffErr);
      staffNames = new Map((staffRows || []).map((/** @type {any} */ s) => [s.id, s.display_name || 'Staff']));
    }

    const built = buildPromotionsLedger({
      startIso,
      endIso,
      awards,
      payouts,
      highHands: okOrMissing(hands),
      poolEntries,
      jackpots: okOrMissing(jackpots),
      pools,
      staffNames,
      promoNames: new Map(okOrMissing(promos).map((/** @type {any} */ p) => [p.id, p.name])),
      progressiveEntries: okOrMissing(progressiveRead),
      taxEvents: okOrMissing(taxEventsRead),
      itemizedSince: (() => {
        const first = okOrMissing(firstProgressive)[0];
        return first?.created_at ? businessDateKey(new Date(first.created_at), timeZone, rolloverHour) : today;
      })(),
    });

    return res.status(200).json({
      success: true,
      data: {
        from,
        to,
        time_zone: timeZone,
        range: { start: startIso, end: endIso },
        ...built,
        capped: [awardsCreated, awardsPaid, awardsTouched, payoutsMade, payoutsVoided, hands, progressiveRead, taxEventsRead].some((r) => r.truncated),
      },
    });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[promotions/ledger] report failed'); }
    console.warn('[promotions/ledger] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load The Promotions Ledger' });
    return undefined;
  }
}
