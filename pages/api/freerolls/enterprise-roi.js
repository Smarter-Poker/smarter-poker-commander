/**
 * Multi-Venue Enterprise Freeroll ROI Rollup API
 * GET /api/commander/freerolls/enterprise-roi
 *
 * Scoped strictly to authenticated supervisor staff and verified same-operator
 * sister venues (`verifySameOperatorSisterVenues` + server-verified operator link).
 * Aggregates per-venue and network-wide promotional spend, sponsor offsets,
 * dealer add-on collections, club comp vouchers, qualifying cash game hours,
 * incremental room revenue lift, show-up rates, and cross-venue qualifiers.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { verifySameOperatorSisterVenues } from '../../../src/lib/commander/freerollSecurity';
import { normalizeFreerollSettings } from '../../../src/lib/commander/freerollTemplates';
import { computeProgressivePool } from '../../../src/lib/commander/freerollOperations';
import { businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/enterprise-roi');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function round2(val) {
  const n = Number(val) || 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseVenueIdsQuery(raw, primaryVenueId) {
  if (raw === undefined || raw === null || raw === '') return null;
  const parts = Array.isArray(raw) ? raw.flatMap((v) => String(v).split(',')) : String(raw).split(',');
  const out = [];
  for (const p of parts) {
    const trimmed = p.trim();
    if (!trimmed) continue;
    const n = parseInt(trimmed, 10);
    if (!Number.isInteger(n) || n <= 0 || String(n) !== trimmed) {
      return { invalid: true };
    }
    if (n !== primaryVenueId && !out.includes(n)) {
      out.push(n);
    }
  }
  return { ids: out.slice(0, 19) };
}

async function safeRows(buildQuery) {
  try {
    const q = buildQuery();
    if (!q || typeof q.then !== 'function') return [];
    const res = await q.then((r) => r, () => ({ data: [], error: null }));
    if (res?.error || !Array.isArray(res?.data)) return [];
    return res.data;
  } catch {
    return [];
  }
}

async function discoverOperatorGroupOnVenuesTable(supabase, primaryVenueRow) {
  if (!primaryVenueRow || typeof primaryVenueRow !== 'object') return [];
  for (const col of ['operator_id', 'company_id', 'owner_id']) {
    const val = primaryVenueRow[col];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      const peers = await safeRows(() => {
        let q = supabase.from('poker_venues').select('*').eq(col, val);
        if (typeof q?.limit === 'function') q = q.limit(25);
        return q;
      });
      const ids = peers
        .map((v) => parseInt(v?.id, 10))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== parseInt(primaryVenueRow.id, 10));
      if (ids.length > 0) return Array.from(new Set(ids)).slice(0, 19);
    }
  }
  return [];
}

async function discoverOwnerPeerCandidates(supabase, primaryVenueId) {
  const [staffRows, subRows] = await Promise.all([
    safeRows(() => {
      let q = supabase
        .from('commander_staff')
        .select('venue_id, user_id, linked_user_id')
        .eq('venue_id', primaryVenueId)
        .eq('role', 'owner')
        .eq('is_active', true);
      if (typeof q?.limit === 'function') q = q.limit(100);
      return q;
    }),
    safeRows(() => {
      let q = supabase
        .from('commander_subscriptions')
        .select('venue_id, owner_id')
        .eq('venue_id', primaryVenueId)
        .in('status', ['active', 'trialing']);
      if (typeof q?.limit === 'function') q = q.limit(100);
      return q;
    }),
  ]);

  const ownerIds = new Set();
  for (const r of staffRows) {
    if (r?.user_id) ownerIds.add(String(r.user_id));
    if (r?.linked_user_id) ownerIds.add(String(r.linked_user_id));
  }
  for (const r of subRows) {
    if (r?.owner_id) ownerIds.add(String(r.owner_id));
  }
  if (ownerIds.size === 0) return { hasOwnerRecords: false, candidateIds: [] };

  const ownerList = Array.from(ownerIds);
  const [byUser, byLinked, bySub] = await Promise.all([
    safeRows(() => {
      let q = supabase
        .from('commander_staff')
        .select('venue_id')
        .in('user_id', ownerList)
        .eq('role', 'owner')
        .eq('is_active', true);
      if (typeof q?.limit === 'function') q = q.limit(200);
      return q;
    }),
    safeRows(() => {
      let q = supabase
        .from('commander_staff')
        .select('venue_id')
        .in('linked_user_id', ownerList)
        .eq('role', 'owner')
        .eq('is_active', true);
      if (typeof q?.limit === 'function') q = q.limit(200);
      return q;
    }),
    safeRows(() => {
      let q = supabase
        .from('commander_subscriptions')
        .select('venue_id')
        .in('owner_id', ownerList)
        .in('status', ['active', 'trialing']);
      if (typeof q?.limit === 'function') q = q.limit(200);
      return q;
    }),
  ]);

  const candidates = new Set();
  for (const row of [...byUser, ...byLinked, ...bySub]) {
    const vid = parseInt(row?.venue_id, 10);
    if (Number.isInteger(vid) && vid > 0 && vid !== primaryVenueId) {
      candidates.add(vid);
    }
  }
  return {
    hasOwnerRecords: true,
    candidateIds: Array.from(candidates).slice(0, 19),
  };
}

/**
 * Pure multi-venue Enterprise Freeroll ROI aggregation engine.
 */
export function computeEnterpriseFreerollRoi({
  venues = [],
  freerolls = [],
  qualifications = [],
  hourlyRevenueEstimate = 12,
} = {}) {
  const hourlyRate = Math.max(0, Number(hourlyRevenueEstimate) || 12);
  const venueList = Array.isArray(venues) ? venues : [];
  const freerollList = Array.isArray(freerolls) ? freerolls : [];
  const qualList = Array.isArray(qualifications) ? qualifications : [];

  const venueNameById = new Map();
  const orderedVenueIds = [];
  for (const v of venueList) {
    const vid = parseInt(v?.id ?? v?.venue_id, 10);
    if (!Number.isInteger(vid) || vid <= 0) continue;
    if (!venueNameById.has(vid)) orderedVenueIds.push(vid);
    venueNameById.set(vid, String(v?.name || `Venue #${vid}`));
  }
  for (const fr of freerollList) {
    const vid = parseInt(fr?.venue_id, 10);
    if (Number.isInteger(vid) && vid > 0 && !venueNameById.has(vid)) {
      orderedVenueIds.push(vid);
      venueNameById.set(vid, `Venue #${vid}`);
    }
  }

  const qualsByFreerollId = new Map();
  for (const q of qualList) {
    if (!q || !q.freeroll_id) continue;
    const key = String(q.freeroll_id);
    const bucket = qualsByFreerollId.get(key) || [];
    bucket.push(q);
    qualsByFreerollId.set(key, bucket);
  }

  const freerollsByVenueId = new Map();
  for (const fr of freerollList) {
    if (!fr || String(fr.status || '').toLowerCase() === 'cancelled') continue;
    const vid = parseInt(fr.venue_id, 10);
    if (!Number.isInteger(vid) || vid <= 0) continue;
    const bucket = freerollsByVenueId.get(vid) || [];
    bucket.push(fr);
    freerollsByVenueId.set(vid, bucket);
  }

  const venuesByQualifiedPlayer = new Map();
  const networkUniqueQualifiers = new Set();
  let netEventsCount = 0;
  let netPrizePools = 0;
  let netSponsorContribs = 0;
  let netHousePromoSpend = 0;
  let netDealerAddonRev = 0;
  let netVouchersClaimed = 0;
  let netCashHours = 0;
  let netQualifiedSeats = 0;
  let netCheckedInSeats = 0;

  const perVenue = orderedVenueIds.map((vid) => {
    const venueFreerolls = freerollsByVenueId.get(vid) || [];
    let eventsCount = 0;
    let totalPrizePools = 0;
    let sponsorContributions = 0;
    let netPromoSpend = 0;
    let dealerAddonRevenue = 0;
    let vouchersClaimedTotal = 0;
    let totalCashHours = 0;
    let qualifiedSeats = 0;
    let checkedInSeats = 0;
    const venueUniqueQualifiers = new Set();

    for (const fr of venueFreerolls) {
      eventsCount += 1;
      const settings = normalizeFreerollSettings(fr.settings);
      const rows = qualsByFreerollId.get(String(fr.id)) || [];
      const eventHours = rows.reduce((s, r) => s + Math.max(0, Number(r?.hours_logged) || 0), 0);
      const prog = computeProgressivePool(fr, eventHours);
      const effectivePool = Math.max(
        prog.effectivePrizePool,
        (Number(fr.prize_pool) || 0) + (Number(fr.progressive_pool_accrued) || 0)
      );
      const sponsorAmt = settings.sponsor?.enabled
        ? Math.max(0, Number(settings.sponsor.contribution_amount) || 0)
        : 0;
      const eventNetCost = Math.max(0, effectivePool - sponsorAmt);

      totalPrizePools += effectivePool;
      sponsorContributions += sponsorAmt;
      netPromoSpend += eventNetCost;
      totalCashHours += eventHours;

      const defaultAddonFee = settings.bonus_chips?.dealer_addon_enabled
        ? Math.max(0, Number(settings.bonus_chips.dealer_addon_fee) || 0)
        : 0;

      for (const r of rows) {
        if (r?.dealer_addon_paid) {
          const explicitAmt = Number(r.dealer_addon_amount);
          dealerAddonRevenue +=
            Number.isFinite(explicitAmt) && explicitAmt > 0 ? explicitAmt : defaultAddonFee;
        }
        if (Number(r?.voucher_claimed_amount) > 0) {
          vouchersClaimedTotal += Math.max(0, Number(r.voucher_claimed_amount) || 0);
        }

        const isCheckedIn = Boolean(
          r?.checked_in_at ||
            (Array.isArray(r?.attendance) ? r.attendance[0]?.checked_in_at : r?.attendance?.checked_in_at)
        );
        if (isCheckedIn) checkedInSeats += 1;

        if (r?.is_qualified && !r?.is_alternate) {
          qualifiedSeats += 1;
          const playerKey = r.player_id
            ? `id:${r.player_id}`
            : r.player_name
              ? `name:${String(r.player_name).trim().toLowerCase()}`
              : null;
          if (playerKey) {
            venueUniqueQualifiers.add(playerKey);
            networkUniqueQualifiers.add(playerKey);
            if (!venuesByQualifiedPlayer.has(playerKey)) {
              venuesByQualifiedPlayer.set(playerKey, new Set());
            }
            venuesByQualifiedPlayer.get(playerKey).add(vid);
          }
        }
      }
    }

    const roundedHours = round2(totalCashHours);
    const estIncrementalRev = round2(roundedHours * hourlyRate);
    const roundedNetSpend = round2(netPromoSpend);
    const netRoiRatio = roundedNetSpend > 0 ? round2(estIncrementalRev / roundedNetSpend) : null;
    const showUpRatePct = qualifiedSeats > 0 ? Math.round((checkedInSeats / qualifiedSeats) * 100) : 0;

    netEventsCount += eventsCount;
    netPrizePools += totalPrizePools;
    netSponsorContribs += sponsorContributions;
    netHousePromoSpend += netPromoSpend;
    netDealerAddonRev += dealerAddonRevenue;
    netVouchersClaimed += vouchersClaimedTotal;
    netCashHours += totalCashHours;
    netQualifiedSeats += qualifiedSeats;
    netCheckedInSeats += checkedInSeats;

    return {
      venue_id: vid,
      venue_name: venueNameById.get(vid) || `Venue #${vid}`,
      events_count: eventsCount,
      total_prize_pools: round2(totalPrizePools),
      sponsor_contributions: round2(sponsorContributions),
      net_house_promo_spend: roundedNetSpend,
      dealer_addon_revenue: round2(dealerAddonRevenue),
      vouchers_claimed_total: round2(vouchersClaimedTotal),
      total_qualifying_cash_hours: roundedHours,
      estimated_incremental_room_revenue: estIncrementalRev,
      net_roi_ratio: netRoiRatio,
      unique_qualifiers: venueUniqueQualifiers.size,
      show_up_rate_pct: showUpRatePct,
    };
  });

  let crossVenueQualifiersCount = 0;
  for (const venueSet of venuesByQualifiedPlayer.values()) {
    if (venueSet.size >= 2) crossVenueQualifiersCount += 1;
  }

  const roundedNetHours = round2(netCashHours);
  const netEstRevenue = round2(roundedNetHours * hourlyRate);
  const roundedNetPromoSpend = round2(netHousePromoSpend);
  const networkRoiRatio = roundedNetPromoSpend > 0 ? round2(netEstRevenue / roundedNetPromoSpend) : null;
  const networkShowUpPct =
    netQualifiedSeats > 0 ? Math.round((netCheckedInSeats / netQualifiedSeats) * 100) : 0;

  return {
    venues: perVenue,
    totals: {
      events_count: netEventsCount,
      total_prize_pools: round2(netPrizePools),
      sponsor_contributions: round2(netSponsorContribs),
      net_house_promo_spend: roundedNetPromoSpend,
      dealer_addon_revenue: round2(netDealerAddonRev),
      vouchers_claimed_total: round2(netVouchersClaimed),
      total_qualifying_cash_hours: roundedNetHours,
      estimated_incremental_room_revenue: netEstRevenue,
      net_roi_ratio: networkRoiRatio,
      unique_qualifiers: networkUniqueQualifiers.size,
      show_up_rate_pct: networkShowUpPct,
      cross_venue_qualifiers_count: crossVenueQualifiersCount,
    },
  };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method Not Allowed');
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Enterprise Freeroll ROI')) return;

    const primaryVenueId = parseInt(req.query.venue_id ?? staff.venue_id, 10);
    if (!Number.isInteger(primaryVenueId) || primaryVenueId <= 0) {
      return sendError(res, 400, 'MISSING_FIELDS', 'Valid Venue ID Required');
    }
    if (denyCrossVenue(res, staff, { venue_id: primaryVenueId }, 'Venue')) return;

    const rawHourly = req.query.hourly_revenue_estimate;
    let hourlyEstimate = 12;
    if (rawHourly !== undefined && rawHourly !== null && rawHourly !== '') {
      const parsedRate = Number(rawHourly);
      if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 500) {
        return sendError(res, 400, 'VALIDATION_ERROR', 'Hourly Revenue Estimate Must Be Between 0 And 500');
      }
      hourlyEstimate = parsedRate;
    }

    const fromDate = req.query.from ? String(req.query.from).trim() : '';
    const toDate = req.query.to ? String(req.query.to).trim() : '';
    if ((fromDate && !isDateKey(fromDate)) || (toDate && !isDateKey(toDate))) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Date Filters Must Use YYYY-MM-DD Format');
    }

    const supabase = getSupabase();
    const primaryVenueRes = await supabase
      .from('poker_venues')
      .select('*')
      .eq('id', primaryVenueId)
      .maybeSingle();
    if (primaryVenueRes.error) throw primaryVenueRes.error;
    const primaryVenueRow = primaryVenueRes.data || { id: primaryVenueId, name: `Venue #${primaryVenueId}` };

    const requestedParse = parseVenueIdsQuery(req.query.venue_ids, primaryVenueId);
    if (requestedParse?.invalid) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'venue_ids Must Be Comma-Separated Positive Integers');
    }

    let authorizedSisterIds = [];
    if (requestedParse) {
      if (requestedParse.ids.length > 0) {
        let sisterCheck;
        try {
          sisterCheck = await verifySameOperatorSisterVenues(supabase, primaryVenueId, requestedParse.ids);
        } catch (sisErr) {
          console.warn('[enterprise-roi] sister venue check failed:', sisErr?.message || sisErr);
          return sendError(
            res,
            503,
            'OPERATOR_CHECK_UNAVAILABLE',
            'Sister Venue Ownership Verification Temporarily Unavailable'
          );
        }

        if (sisterCheck.unauthorized.length > 0) {
          const tableDiscovered = new Set(await discoverOperatorGroupOnVenuesTable(supabase, primaryVenueRow));
          const allMatchedViaOperatorCol = sisterCheck.unauthorized.every((id) => tableDiscovered.has(id));
          if (!allMatchedViaOperatorCol) {
            return sendError(
              res,
              403,
              'FORBIDDEN',
              'One Or More Requested Venues Do Not Belong To This Operator'
            );
          }
          authorizedSisterIds = requestedParse.ids;
        } else {
          authorizedSisterIds = sisterCheck.authorized;
        }
      }
    } else {
      const [{ hasOwnerRecords, candidateIds }, tablePeerIds] = await Promise.all([
        discoverOwnerPeerCandidates(supabase, primaryVenueId),
        discoverOperatorGroupOnVenuesTable(supabase, primaryVenueRow),
      ]);

      if (candidateIds.length > 0) {
        try {
          const { authorized } = await verifySameOperatorSisterVenues(supabase, primaryVenueId, candidateIds);
          authorizedSisterIds = authorized;
        } catch (sisErr) {
          console.warn('[enterprise-roi] auto sister check failed:', sisErr?.message || sisErr);
          return sendError(
            res,
            503,
            'OPERATOR_CHECK_UNAVAILABLE',
            'Sister Venue Ownership Verification Temporarily Unavailable'
          );
        }
      } else if (!hasOwnerRecords && tablePeerIds.length > 0) {
        authorizedSisterIds = tablePeerIds;
      }
    }

    const authorizedVenueIds = Array.from(new Set([primaryVenueId, ...authorizedSisterIds])).slice(0, 20);

    let fromStartIso = null;
    let toEndIso = null;
    if (fromDate || toDate) {
      const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, primaryVenueId);
      if (fromDate) {
        fromStartIso = businessDayRange(fromDate, timeZone, rolloverHour)?.start || null;
      }
      if (toDate) {
        toEndIso = businessDayRange(toDate, timeZone, rolloverHour)?.end || null;
      }
    }

    const [venuesRes, freerollsRes] = await Promise.all([
      supabase.from('poker_venues').select('id, name').in('id', authorizedVenueIds),
      (() => {
        let q = supabase
          .from('commander_freerolls')
          .select('id, venue_id, name, status, scheduled_date, prize_pool, progressive_pool_accrued, settings')
          .in('venue_id', authorizedVenueIds);
        if (fromStartIso && typeof q?.gte === 'function') q = q.gte('scheduled_date', fromStartIso);
        if (toEndIso && typeof q?.lt === 'function') q = q.lt('scheduled_date', toEndIso);
        if (typeof q?.limit === 'function') q = q.limit(1000);
        return q;
      })(),
    ]);
    if (venuesRes.error) throw venuesRes.error;
    if (freerollsRes.error) throw freerollsRes.error;

    const venueRows =
      Array.isArray(venuesRes.data) && venuesRes.data.length > 0
        ? venuesRes.data
        : authorizedVenueIds.map((vid) =>
            vid === primaryVenueId ? primaryVenueRow : { id: vid, name: `Venue #${vid}` }
          );
    const freerollRows = Array.isArray(freerollsRes.data) ? freerollsRes.data : [];
    const freerollIds = freerollRows.map((fr) => fr.id).filter(Boolean);

    const qualificationRows = [];
    if (freerollIds.length > 0) {
      const pageSize = 500;
      for (let from = 0; from < 20000; from += pageSize) {
        let q = supabase
          .from('commander_freeroll_qualifications')
          .select(
            'id, freeroll_id, player_id, player_name, hours_logged, is_qualified, is_alternate, dealer_addon_paid, dealer_addon_amount, voucher_claimed_amount, attendance:commander_freeroll_attendance(checked_in_at)'
          )
          .in('freeroll_id', freerollIds);
        if (typeof q?.range === 'function') {
          q = q.range(from, from + pageSize - 1);
        }
        const { data: page, error: qualErr } = await q;
        if (qualErr) throw qualErr;
        const list = Array.isArray(page) ? page : [];
        qualificationRows.push(...list);
        if (list.length < pageSize || typeof q?.range !== 'function') break;
      }
    }

    const rollup = computeEnterpriseFreerollRoi({
      venues: venueRows,
      freerolls: freerollRows,
      qualifications: qualificationRows,
      hourlyRevenueEstimate: hourlyEstimate,
    });

    return res.status(200).json({
      success: true,
      data: {
        primary_venue_id: primaryVenueId,
        venue_ids: authorizedVenueIds,
        hourly_revenue_estimate: hourlyEstimate,
        venues: rollup.venues,
        totals: rollup.totals,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/enterprise-roi] error:', err?.message || err);
    if (!res.headersSent) {
      return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
    }
  }
}
