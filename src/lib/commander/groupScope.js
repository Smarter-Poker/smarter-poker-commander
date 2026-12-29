/**
 * Multi-Venue / Group Scope & Consolidated Reporting Helpers
 *
 * Strictly resolves the set of venues an authenticated owner/manager/group-admin
 * is authorized to inspect (NEVER widening to arbitrary client-supplied venue_ids),
 * consolidates Revenue, Daily Summary, Table Utilization, Waitlist, and Tax metrics
 * across venues, and exports a balanced multi-venue accounting journal CSV.
 */
import { MANAGER_ROLES } from './roleGuard';
import { buildAccountingJournalLines } from './accountingExport';
import { csvSafeCell as csvCell } from './csvSafe';
import { businessDateKey, isDateKey } from './businessDate';

export const MAX_GROUP_VENUES = 25;

const SAFE_USER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing'];

function roundMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function round1(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function toPosInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Strictly resolve every venue_id the authenticated staff member is authorized
 * to view in a consolidated multi-venue financial/tax group report (M-04).
 *
 * Multi-venue rollup authorization rules (verified against live DB records):
 *  1. Every venue included in a multi-venue (`>= 2` venues) financial/tax rollup
 *     MUST have either:
 *       (a) an active `commander_staff` row with `role === 'owner'` and
 *           `is_active === true` for `staff.user_id` / `staff.linked_user_id`
 *           (or `staff.id` for the active primary venue), OR
 *       (b) BOTH `poker_venues.claimed_by === rawUserId` AND an active
 *           `commander_subscriptions` row (`status IN ('active', 'trialing')`
 *           and `owner_id === rawUserId`).
 *     Bare `poker_venues.claimed_by` without an active subscription NEVER grants
 *     financial/tax rollup access, and a non-owner `manager` hired at multiple
 *     independently-owned rooms NEVER consolidates cross-venue financials.
 *  2. A single-venue `manager` (`MANAGER_ROLES`) with zero multi-venue owner
 *     scope sees ONLY their own verified active `staff.venue_id` (1 venue).
 *
 * Client-supplied `venue_ids` are NEVER accepted here; use
 * `validateRequestedGroupVenues()` afterward to refuse any unauthorized ID.
 */
export async function resolveAuthorizedGroupVenues(supabase, staff) {
  if (!supabase || !staff || typeof staff !== 'object') return [];

  const primaryVenueId = toPosInt(staff.venue_id);
  const rawUserId = typeof staff.user_id === 'string' && staff.user_id.trim()
    ? staff.user_id.trim()
    : (typeof staff.linked_user_id === 'string' ? staff.linked_user_id.trim() : '');
  const safeUserId = rawUserId && SAFE_USER_ID_RE.test(rawUserId) ? rawUserId : '';
  const rawStaffId = staff.id !== undefined && staff.id !== null ? String(staff.id).trim() : '';

  const ownerVenueIds = new Set();
  const sessionRole = String(staff.role || '').trim().toLowerCase();
  let primaryManagerVerified = Boolean(primaryVenueId && MANAGER_ROLES.includes(sessionRole));

  if (primaryVenueId && rawStaffId && SAFE_USER_ID_RE.test(rawStaffId)) {
    const { data: primaryRow, error: primaryErr } = await supabase
      .from('commander_staff')
      .select('id, venue_id, role, is_active')
      .eq('id', rawStaffId)
      .eq('venue_id', primaryVenueId)
      .maybeSingle();
    if (primaryErr) {
      console.warn('[groupScope] Primary staff row lookup failed:', primaryErr.message);
      throw primaryErr;
    }
    if (primaryRow) {
      const primaryRole = String(primaryRow.role || '').trim().toLowerCase();
      const isActiveManager = primaryRow.is_active !== false && MANAGER_ROLES.includes(primaryRole);
      primaryManagerVerified = isActiveManager;
      if (primaryRow.is_active !== false && primaryRole === 'owner') {
        ownerVenueIds.add(primaryVenueId);
      }
    } else if (sessionRole === 'owner') {
      ownerVenueIds.add(primaryVenueId);
    }
  } else if (primaryVenueId && sessionRole === 'owner') {
    ownerVenueIds.add(primaryVenueId);
  }

  if (safeUserId) {
    const [staffRowsRes, claimedVenuesRes, subRowsRes] = await Promise.all([
      supabase
        .from('commander_staff')
        .select('venue_id, role')
        .eq('is_active', true)
        .in('role', MANAGER_ROLES)
        .or(`user_id.eq.${safeUserId},linked_user_id.eq.${safeUserId}`)
        .limit(MAX_GROUP_VENUES),
      supabase
        .from('poker_venues')
        .select('id, claimed_by')
        .eq('claimed_by', safeUserId)
        .limit(MAX_GROUP_VENUES),
      supabase
        .from('commander_subscriptions')
        .select('venue_id, owner_id, status')
        .eq('owner_id', safeUserId)
        .in('status', ACTIVE_SUBSCRIPTION_STATUSES)
        .limit(MAX_GROUP_VENUES),
    ]);

    if (staffRowsRes.error) {
      console.warn('[groupScope] Staff membership lookup failed:', staffRowsRes.error.message);
      throw staffRowsRes.error;
    }
    for (const row of staffRowsRes.data || []) {
      const vid = toPosInt(row?.venue_id);
      if (!vid) continue;
      const role = String(row?.role || '').trim().toLowerCase();
      if (role === 'owner') {
        ownerVenueIds.add(vid);
      }
      if (vid === primaryVenueId && MANAGER_ROLES.includes(role)) {
        primaryManagerVerified = true;
      }
    }

    if (claimedVenuesRes.error) {
      console.warn('[groupScope] Claimed venues lookup failed:', claimedVenuesRes.error.message);
      throw claimedVenuesRes.error;
    }
    if (subRowsRes.error && String(subRowsRes.error.code || '') !== '42P01') {
      console.warn('[groupScope] Subscriptions lookup failed:', subRowsRes.error.message);
      throw subRowsRes.error;
    }

    const activeSubscribedVenueIds = new Set();
    for (const sub of subRowsRes.data || []) {
      const vid = toPosInt(sub?.venue_id);
      const st = String(sub?.status || '').trim().toLowerCase();
      if (vid && ACTIVE_SUBSCRIPTION_STATUSES.includes(st)) {
        activeSubscribedVenueIds.add(vid);
      }
    }
    for (const claimed of claimedVenuesRes.data || []) {
      const vid = toPosInt(claimed?.id);
      if (vid && activeSubscribedVenueIds.has(vid)) {
        ownerVenueIds.add(vid);
      }
    }
  }

  let authorizedIds = [];
  if (ownerVenueIds.size >= 2) {
    authorizedIds = [...ownerVenueIds];
  } else if (ownerVenueIds.size === 1) {
    const [onlyOwnedVid] = [...ownerVenueIds];
    if (primaryVenueId && primaryManagerVerified && onlyOwnedVid !== primaryVenueId) {
      // Caller is logged into a venue where they are only a hired manager (not owner);
      // never merge that non-owned venue with another owned venue into a multi-venue rollup.
      authorizedIds = [primaryVenueId];
    } else {
      authorizedIds = [onlyOwnedVid];
    }
  } else if (primaryVenueId && primaryManagerVerified) {
    authorizedIds = [primaryVenueId];
  }

  const idList = authorizedIds.slice(0, MAX_GROUP_VENUES);
  if (idList.length === 0) return [];

  const { data: venuesData, error: venuesErr } = await supabase
    .from('poker_venues')
    .select('id, name, city, state, timezone, venue_type')
    .in('id', idList)
    .limit(MAX_GROUP_VENUES);

  if (venuesErr) {
    console.warn('[groupScope] poker_venues verification failed:', venuesErr.message);
    throw venuesErr;
  }

  const verified = (Array.isArray(venuesData) ? venuesData : [])
    .map((v) => {
      const vid = toPosInt(v?.id);
      if (!vid) return null;
      return {
        venue_id: vid,
        id: vid,
        name: String(v.name || `Venue #${vid}`),
        city: String(v.city || ''),
        state: String(v.state || ''),
        timezone: String(v.timezone || ''),
        venue_type: String(v.venue_type || 'poker_room'),
        is_primary: vid === primaryVenueId,
      };
    })
    .filter(Boolean);

  verified.sort((a, b) => {
    if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return verified;
}

/**
 * Validate an optional client-supplied `venue_ids` filter against the caller's
 * strictly resolved authorized venues. Refuses any ID outside the authorized set.
 *
 * @param {Array<{ venue_id: number }>} authorizedVenues
 * @param {string | number | Array<string | number> | null | undefined} requestedRaw
 * @returns {{ ok: boolean, venues: Array<object>, unauthorized: Array<string | number> }}
 */
export function validateRequestedGroupVenues(authorizedVenues = [], requestedRaw = null) {
  const authorized = Array.isArray(authorizedVenues) ? authorizedVenues : [];
  if (requestedRaw === null || requestedRaw === undefined || requestedRaw === '') {
    return { ok: true, venues: authorized, unauthorized: [] };
  }

  const rawTokens = Array.isArray(requestedRaw)
    ? requestedRaw.flatMap((v) => String(v ?? '').split(','))
    : String(requestedRaw).split(',');

  const tokens = rawTokens.map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) {
    return { ok: true, venues: authorized, unauthorized: [] };
  }

  const authById = new Map(authorized.map((v) => [Number(v.venue_id ?? v.id), v]));
  const selected = [];
  const seen = new Set();
  const unauthorized = [];

  for (const token of tokens) {
    const vid = toPosInt(token);
    if (!vid || !authById.has(vid)) {
      unauthorized.push(vid ?? token);
      continue;
    }
    if (!seen.has(vid)) {
      seen.add(vid);
      selected.push(authById.get(vid));
    }
  }

  if (unauthorized.length > 0) {
    return { ok: false, venues: [], unauthorized };
  }

  return { ok: true, venues: selected, unauthorized: [] };
}

/**
 * Pure multi-venue consolidation aggregator.
 * Combines per-venue Revenue, Daily Summary, Table Utilization, Waitlist, and
 * Tax/Title 31 metrics into side-by-side per-venue rows AND exact consolidated totals.
 *
 * @param {Array<object>} perVenueSummaries
 * @returns {{ venue_count: number, consolidated: object, venues: Array<object> }}
 */
export function consolidateVenueSummaries(perVenueSummaries = []) {
  const list = (Array.isArray(perVenueSummaries) ? perVenueSummaries : [])
    .filter((v) => v && typeof v === 'object')
    .map((v) => {
      const rev = v.revenue || {};
      const daily = v.daily_summary || {};
      const util = v.table_utilization || {};
      const wl = v.waitlist || {};
      const tax = v.tax || {};

      const timeRevenue = roundMoney(rev.time_revenue);
      const membershipRevenue = roundMoney(rev.membership_revenue);
      const tournamentFees = roundMoney(rev.tournament_fees);
      const totalRevenue = rev.total_revenue !== undefined
        ? roundMoney(rev.total_revenue)
        : roundMoney(timeRevenue + membershipRevenue + tournamentFees);
      const compsIssued = roundMoney(rev.comps_issued);
      const compsVoided = roundMoney(rev.comps_voided);
      const compsNet = rev.comps_net !== undefined
        ? roundMoney(rev.comps_net)
        : roundMoney(Math.max(0, compsIssued - compsVoided));
      const netAfterComps = rev.net_after_comps !== undefined
        ? roundMoney(rev.net_after_comps)
        : roundMoney(totalRevenue - compsNet);

      const tableHours = round1(util.table_hours);
      const seatHours = round1(util.seat_hours);
      const revPerTableHr = tableHours > 0
        ? roundMoney(totalRevenue / tableHours)
        : roundMoney(util.revenue_per_table_hour);

      const wlTotal = Math.max(0, Math.round(Number(wl.total_entries) || 0));
      const wlSeated = Math.max(0, Math.round(Number(wl.seated) || 0));
      const wlResolved = Math.max(0, Math.round(Number(wl.resolved_entries) || 0));
      const wlAbandoned = Math.max(0, Math.round(Number(wl.abandoned) || Math.max(0, wlResolved - wlSeated)));
      const wlWaitSamples = Math.max(0, Math.round(Number(wl.wait_samples) || 0));
      const wlAvgWait = round1(wl.avg_wait_minutes);

      return {
        venue_id: Number(v.venue_id ?? v.id) || 0,
        venue_name: String(v.venue_name || v.name || `Venue #${v.venue_id ?? ''}`).trim(),
        city: String(v.city || ''),
        state: String(v.state || ''),
        timezone: String(v.timezone || 'America/Chicago'),
        rollover_hour: Number.isFinite(Number(v.rollover_hour)) ? Number(v.rollover_hour) : 0,
        is_primary: Boolean(v.is_primary),
        date_range: v.date_range || null,
        revenue: {
          total_revenue: totalRevenue,
          time_revenue: timeRevenue,
          membership_revenue: membershipRevenue,
          tournament_fees: tournamentFees,
          tournament_prize_pools: roundMoney(rev.tournament_prize_pools),
          comps_issued: compsIssued,
          comps_voided: compsVoided,
          comps_net: compsNet,
          net_after_comps: netAfterComps,
          cash_in: roundMoney(rev.cash_in),
          cash_out: roundMoney(rev.cash_out),
        },
        daily_summary: {
          total_players: Math.max(0, Math.round(Number(daily.total_players) || 0)),
          cash_players: Math.max(0, Math.round(Number(daily.cash_players) || 0)),
          tournament_entries: Math.max(0, Math.round(Number(daily.tournament_entries) || 0)),
          tournaments_run: Math.max(0, Math.round(Number(daily.tournaments_run) || 0)),
        },
        table_utilization: {
          total_tables: Math.max(0, Math.round(Number(util.total_tables) || 0)),
          active_tables: Math.max(0, Math.round(Number(util.active_tables) || 0)),
          table_hours: tableHours,
          seat_hours: seatHours,
          avg_seat_occupancy_percent: round1(util.avg_seat_occupancy_percent),
          revenue_per_table_hour: revPerTableHr,
        },
        waitlist: {
          total_entries: wlTotal,
          seated: wlSeated,
          resolved_entries: wlResolved,
          abandoned: wlAbandoned,
          conversion_rate: wlResolved > 0 ? Math.round((wlSeated / wlResolved) * 100) : Math.round(Number(wl.conversion_rate) || 0),
          abandonment_rate: wlResolved > 0 ? Math.round((wlAbandoned / wlResolved) * 100) : Math.round(Number(wl.abandonment_rate) || 0),
          avg_wait_minutes: wlAvgWait,
          wait_samples: wlWaitSamples,
        },
        tax: {
          w2g_events: Math.max(0, Math.round(Number(tax.w2g_events) || 0)),
          w2g_generated: Math.max(0, Math.round(Number(tax.w2g_generated) || 0)),
          w2g_pending: Math.max(0, Math.round(Number(tax.w2g_pending) || 0)),
          w2g_net_total: roundMoney(tax.w2g_net_total),
          ctr_filings_total: Math.max(0, Math.round(Number(tax.ctr_filings_total) || 0)),
          ctr_open_count: Math.max(0, Math.round(Number(tax.ctr_open_count) || 0)),
        },
      };
    });

  let totalRevenue = 0;
  let timeRevenue = 0;
  let membershipRevenue = 0;
  let tournamentFees = 0;
  let tournamentPrizePools = 0;
  let compsIssued = 0;
  let compsVoided = 0;
  let compsNet = 0;
  let cashIn = 0;
  let cashOut = 0;

  let totalPlayers = 0;
  let cashPlayers = 0;
  let tournamentEntries = 0;
  let tournamentsRun = 0;

  let totalTables = 0;
  let activeTables = 0;
  let tableHours = 0;
  let seatHours = 0;
  let occupancyWeightedSum = 0;
  let occupancyWeightTotal = 0;

  let wlTotalEntries = 0;
  let wlSeated = 0;
  let wlResolved = 0;
  let wlAbandoned = 0;
  let wlWaitWeightedSum = 0;
  let wlWaitSamplesTotal = 0;

  let w2gEvents = 0;
  let w2gGenerated = 0;
  let w2gPending = 0;
  let w2gNetTotal = 0;
  let ctrFilingsTotal = 0;
  let ctrOpenCount = 0;

  for (const v of list) {
    totalRevenue += v.revenue.total_revenue;
    timeRevenue += v.revenue.time_revenue;
    membershipRevenue += v.revenue.membership_revenue;
    tournamentFees += v.revenue.tournament_fees;
    tournamentPrizePools += v.revenue.tournament_prize_pools;
    compsIssued += v.revenue.comps_issued;
    compsVoided += v.revenue.comps_voided;
    compsNet += v.revenue.comps_net;
    cashIn += v.revenue.cash_in;
    cashOut += v.revenue.cash_out;

    totalPlayers += v.daily_summary.total_players;
    cashPlayers += v.daily_summary.cash_players;
    tournamentEntries += v.daily_summary.tournament_entries;
    tournamentsRun += v.daily_summary.tournaments_run;

    totalTables += v.table_utilization.total_tables;
    activeTables += v.table_utilization.active_tables;
    tableHours += v.table_utilization.table_hours;
    seatHours += v.table_utilization.seat_hours;
    if (v.table_utilization.table_hours > 0) {
      occupancyWeightedSum += v.table_utilization.avg_seat_occupancy_percent * v.table_utilization.table_hours;
      occupancyWeightTotal += v.table_utilization.table_hours;
    }

    wlTotalEntries += v.waitlist.total_entries;
    wlSeated += v.waitlist.seated;
    wlResolved += v.waitlist.resolved_entries;
    wlAbandoned += v.waitlist.abandoned;
    if (v.waitlist.wait_samples > 0) {
      wlWaitWeightedSum += v.waitlist.avg_wait_minutes * v.waitlist.wait_samples;
      wlWaitSamplesTotal += v.waitlist.wait_samples;
    }

    w2gEvents += v.tax.w2g_events;
    w2gGenerated += v.tax.w2g_generated;
    w2gPending += v.tax.w2g_pending;
    w2gNetTotal += v.tax.w2g_net_total;
    ctrFilingsTotal += v.tax.ctr_filings_total;
    ctrOpenCount += v.tax.ctr_open_count;
  }

  const consolidatedTotalRevenue = roundMoney(totalRevenue);
  const consolidatedCompsNet = roundMoney(compsNet);
  const consolidatedTableHours = round1(tableHours);

  const avgSeatOccupancy = occupancyWeightTotal > 0
    ? round1(occupancyWeightedSum / occupancyWeightTotal)
    : 0;
  const avgWaitMinutes = wlWaitSamplesTotal > 0
    ? round1(wlWaitWeightedSum / wlWaitSamplesTotal)
    : 0;

  const sortedVenues = [...list].sort((a, b) => {
    if (b.revenue.total_revenue !== a.revenue.total_revenue) {
      return b.revenue.total_revenue - a.revenue.total_revenue;
    }
    return a.venue_name.localeCompare(b.venue_name);
  });

  return {
    venue_count: sortedVenues.length,
    consolidated: {
      revenue: {
        total_revenue: consolidatedTotalRevenue,
        time_revenue: roundMoney(timeRevenue),
        membership_revenue: roundMoney(membershipRevenue),
        tournament_fees: roundMoney(tournamentFees),
        tournament_prize_pools: roundMoney(tournamentPrizePools),
        comps_issued: roundMoney(compsIssued),
        comps_voided: roundMoney(compsVoided),
        comps_net: consolidatedCompsNet,
        net_after_comps: roundMoney(consolidatedTotalRevenue - consolidatedCompsNet),
        cash_in: roundMoney(cashIn),
        cash_out: roundMoney(cashOut),
      },
      daily_summary: {
        total_players: totalPlayers,
        cash_players: cashPlayers,
        tournament_entries: tournamentEntries,
        tournaments_run: tournamentsRun,
      },
      table_utilization: {
        total_tables: totalTables,
        active_tables: activeTables,
        table_hours: consolidatedTableHours,
        seat_hours: round1(seatHours),
        avg_seat_occupancy_percent: avgSeatOccupancy,
        revenue_per_table_hour: consolidatedTableHours > 0
          ? roundMoney(consolidatedTotalRevenue / consolidatedTableHours)
          : 0,
      },
      waitlist: {
        total_entries: wlTotalEntries,
        seated: wlSeated,
        resolved_entries: wlResolved,
        abandoned: wlAbandoned,
        conversion_rate: wlResolved > 0 ? Math.round((wlSeated / wlResolved) * 100) : 0,
        abandonment_rate: wlResolved > 0 ? Math.round((wlAbandoned / wlResolved) * 100) : 0,
        avg_wait_minutes: avgWaitMinutes,
        wait_samples: wlWaitSamplesTotal,
      },
      tax: {
        w2g_events: w2gEvents,
        w2g_generated: w2gGenerated,
        w2g_pending: w2gPending,
        w2g_net_total: roundMoney(w2gNetTotal),
        ctr_filings_total: ctrFilingsTotal,
        ctr_open_count: ctrOpenCount,
      },
    },
    venues: sortedVenues,
  };
}

/**
 * Build a balanced double-entry consolidated group accounting journal CSV across
 * all included venues. Every venue's journal lines are balanced to the exact cent,
 * and every cell is RFC-4180 + formula-injection escaped.
 *
 * @param {{ venues?: Array<object>, consolidated?: object }} groupResult
 * @param {{ startKey?: string, endKey?: string }} [opts]
 * @returns {string}
 */
export function buildGroupAccountingJournalCsv(groupResult = {}, opts = {}) {
  const venues = Array.isArray(groupResult?.venues) ? groupResult.venues : [];
  const endKey = isDateKey(String(opts?.endKey || ''))
    ? String(opts.endKey)
    : businessDateKey(new Date());
  const startKey = isDateKey(String(opts?.startKey || '')) ? String(opts.startKey) : endKey;
  const periodSuffix = startKey === endKey ? endKey : `${startKey} To ${endKey}`;

  const header = '*JournalNo,*JournalDate,AccountCode,AccountName,Debits,Credits,Description,Venue,VenueID';
  const rows = [];

  for (const v of venues) {
    const rev = v?.revenue || {};
    const journalNo = `GRP-${v.venue_id}-${endKey.replace(/-/g, '')}`;
    const lines = buildAccountingJournalLines(
      {
        date: endKey,
        venue_name: v.venue_name,
        time_revenue: rev.time_revenue,
        membership_revenue: rev.membership_revenue,
        tournament_fees: rev.tournament_fees,
        comps_redeemed: rev.comps_net,
        total_cash_in: rev.cash_in,
        total_cash_out: rev.cash_out,
        cage_variance: 0,
      },
      { date: endKey }
    );

    for (const line of lines) {
      const debitStr = line.debit > 0 ? line.debit.toFixed(2) : '';
      const creditStr = line.credit > 0 ? line.credit.toFixed(2) : '';
      rows.push([
        csvCell(journalNo),
        csvCell(endKey),
        csvCell(line.account_code),
        csvCell(line.account_name),
        debitStr,
        creditStr,
        csvCell(`${line.memo} (${periodSuffix})`),
        csvCell(v.venue_name || `Venue #${v.venue_id}`),
        csvCell(String(v.venue_id || '')),
      ].join(','));
    }
  }

  return [header, ...rows].join('\n');
}

export default {
  MAX_GROUP_VENUES,
  resolveAuthorizedGroupVenues,
  validateRequestedGroupVenues,
  consolidateVenueSummaries,
  buildGroupAccountingJournalCsv,
};
