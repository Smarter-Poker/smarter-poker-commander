// @ts-check
/**
 * Multi-Property Corporate Command Wallboard API (P3-25)
 * GET /api/commander/reports/corporate-wallboard
 *
 * Strict Multi-Tenant Authorization:
 *   - Authenticates caller via `guardStaff` and enforces manager/owner/admin role.
 *   - Resolves `staff.user_id` (or `staff.linked_user_id`), queries ALL `commander_staff`
 *     rows for that `user_id` where `is_active = true` and `role IN ('owner', 'manager', 'admin')`
 *     (falling back strictly to `[staff.venue_id]` for terminal-only owner/manager sessions).
 *   - NEVER allows arbitrary `venue_ids` outside the caller's authorized property set
 *     (refuses unauthorized `venue_ids` with HTTP 403 `CROSS_VENUE_FORBIDDEN`).
 *
 * Aggregates per-property & corporate group totals:
 *   - Active tables & seated players
 *   - Waiting list count
 *   - Last-24h cash & time-drop velocity
 *   - Cage variance alerts
 *   - Active duress & structuring alerts (`commander_duress_alerts` + Title 31 structuring)
 *   - Cross-venue self-exclusion hits
 *
 * Rule 0: Zero em-dashes, zero en-dashes, zero emojis.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import { evaluateTitle31DailyCash } from '../../../src/lib/commander/complianceGuard';
import { evaluateMemberExclusionRecord } from '../../../src/lib/commander/selfExclusionGuard';
import { readAllPages, readAllOffsetPages, sortRows } from '../../../src/lib/commander/pagedRead';

const WALLBOARD_ROLES = ['owner', 'manager', 'admin'];
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_CORPORATE_PROPERTIES = 25;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('reports/corporate-wallboard');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toPosInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function roundMoney(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export async function resolveAuthorizedWallboardVenueIds(supabase, staff) {
  const primaryVenueId = toPosInt(staff?.venue_id);
  const rawUserId = typeof staff?.user_id === 'string' && staff.user_id.trim()
    ? staff.user_id.trim()
    : (typeof staff?.linked_user_id === 'string' ? staff.linked_user_id.trim() : '');
  const safeUserId = rawUserId && SAFE_ID_RE.test(rawUserId) ? rawUserId : '';

  const authorized = new Set();
  const roleLower = String(staff?.role || '').trim().toLowerCase();

  if (safeUserId) {
    const { data: rows, error } = await supabase
      .from('commander_staff')
      .select('id, venue_id, role, is_active, user_id, linked_user_id')
      .eq('is_active', true)
      .in('role', WALLBOARD_ROLES)
      .or(`user_id.eq.${safeUserId},linked_user_id.eq.${safeUserId}`)
      .limit(MAX_CORPORATE_PROPERTIES);

    if (error) throw error;

    for (const r of rows || []) {
      const vid = toPosInt(r?.venue_id);
      const rRole = String(r?.role || '').trim().toLowerCase();
      if (vid && r?.is_active !== false && WALLBOARD_ROLES.includes(rRole)) {
        authorized.add(vid);
      }
    }
  }

  // Fallback for terminal-only owner/manager sessions or subscription-backed primary owner session
  if (authorized.size === 0 && primaryVenueId && WALLBOARD_ROLES.includes(roleLower)) {
    authorized.add(primaryVenueId);
  } else if (primaryVenueId && roleLower === 'owner') {
    authorized.add(primaryVenueId);
  }

  return [...authorized].slice(0, MAX_CORPORATE_PROPERTIES);
}

export function filterRequestedWallboardVenueIds(authorizedVenueIds = [], requestedRaw = null) {
  if (requestedRaw === undefined || requestedRaw === null || String(requestedRaw).trim() === '') {
    return { ok: true, venueIds: [...authorizedVenueIds], unauthorized: [] };
  }
  const tokens = (Array.isArray(requestedRaw) ? requestedRaw : [requestedRaw])
    .flatMap((v) => String(v ?? '').split(','))
    .map((s) => s.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: true, venueIds: [...authorizedVenueIds], unauthorized: [] };
  }

  const allowedSet = new Set(authorizedVenueIds.map(Number));
  const selected = [];
  const unauthorized = [];

  for (const tok of tokens) {
    const vid = toPosInt(tok);
    if (!vid || !allowedSet.has(vid)) {
      unauthorized.push(tok);
    } else if (!selected.includes(vid)) {
      selected.push(vid);
    }
  }

  if (unauthorized.length > 0) {
    return { ok: false, venueIds: [], unauthorized };
  }
  return { ok: true, venueIds: selected, unauthorized: [] };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, WALLBOARD_ROLES, 'Corporate Command Wallboard')) return;

    const sb = getSupabase();
    const authorizedVenueIds = await resolveAuthorizedWallboardVenueIds(sb, staff);
    if (authorizedVenueIds.length === 0) {
      return res.status(403).json({
        success: false,
        error: { code: 'NO_AUTHORIZED_PROPERTIES', message: 'No Authorized Properties Found For This Session' },
      });
    }

    const requestedFilter = req.query?.venue_ids ?? req.query?.venue_id;
    const filterVerdict = filterRequestedWallboardVenueIds(authorizedVenueIds, requestedFilter);
    if (!filterVerdict.ok) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'CROSS_VENUE_FORBIDDEN',
          message: 'One Or More Requested Properties Are Outside Your Authorized Management Scope',
        },
      });
    }

    const targetVenueIds = filterVerdict.venueIds;
    const now = new Date();
    const nowMs = now.getTime();
    const since24hIso = new Date(nowMs - 24 * 3600 * 1000).toISOString();
    const since7dDateKey = businessDateKey(new Date(nowMs - 7 * 24 * 3600 * 1000));

    const [
      venuesRes,
      tablesPages,
      tableSeatsPages,
      sessionsPages,
      waitlistPages,
      cash24hPages,
      closesPages,
      duressPages,
      exclusionsPages,
      exclusionAuditPages,
      blindShiftCountsPages,
    ] = await Promise.all([
      sb
        .from('poker_venues')
        .select('id, name, city, state, timezone')
        .in('id', targetVenueIds)
        .limit(MAX_CORPORATE_PROPERTIES),
      readAllPages(() =>
        sb
          .from('commander_tables')
          .select('id, venue_id, status, max_seats, mode')
          .in('venue_id', targetVenueIds)
      ),
      readAllOffsetPages(() =>
        sb
          .from('commander_table_seats')
          .select('venue_id, table_number, seat_number, status')
          .in('venue_id', targetVenueIds)
          .eq('status', 'occupied'),
        { orderColumns: [['venue_id', true], ['table_number', true], ['seat_number', true]] }
      ),
      readAllPages(() =>
        sb
          .from('commander_table_sessions')
          .select('id, venue_id, status')
          .in('venue_id', targetVenueIds)
          .in('status', ['active', 'paused', 'meal_break'])
      ),
      readAllPages(() =>
        sb
          .from('commander_waitlist')
          .select('id, venue_id, status')
          .in('venue_id', targetVenueIds)
          .in('status', ['waiting', 'called'])
      ),
      readAllPages(() =>
        sb
          .from('commander_cash_transactions')
          .select('id, venue_id, player_name, type, amount, payment_method, notes, voided_at, created_at')
          .in('venue_id', targetVenueIds)
          .is('voided_at', null)
          .gte('created_at', since24hIso)
      ),
      readAllPages(() =>
        sb
          .from('commander_day_closes')
          .select('id, venue_id, close_date, totals, created_at')
          .in('venue_id', targetVenueIds)
          .gte('close_date', since7dDateKey)
      ),
      readAllPages(() =>
        sb
          .from('commander_duress_alerts')
          .select('id, venue_id, acknowledged_at, created_at, surface')
          .in('venue_id', targetVenueIds)
          .is('acknowledged_at', null)
      ),
      readAllPages(() =>
        sb
          .from('commander_self_exclusions')
          .select('id, venue_id, exclusion_type, exclusion_status, scope, expires_at, lifted_at, created_at')
          .in('venue_id', targetVenueIds)
          .is('lifted_at', null)
      ),
      readAllPages(() =>
        sb
          .from('commander_audit_logs')
          .select('id, venue_id, action, created_at')
          .in('venue_id', targetVenueIds)
          .gte('created_at', since24hIso)
          .ilike('action', '%exclusion%')
      ),
      readAllPages(() => {
        const q = sb
          .from('commander_shift_blind_counts')
          .select('id, venue_id, variance_cents, status, created_at');
        if (!q || typeof q.in !== 'function') return null;
        return q
          .in('venue_id', targetVenueIds)
          .gte('created_at', since24hIso);
      }).catch(() => ({ rows: [], truncated: false, pages: 0 })),
    ]);

    if (venuesRes.error) throw venuesRes.error;

    const venueMetaById = new Map(
      (Array.isArray(venuesRes.data) ? venuesRes.data : []).map((v) => [Number(v.id), v]),
    );

    const groupByVenue = (rows) => {
      const map = new Map();
      for (const vid of targetVenueIds) map.set(vid, []);
      for (const r of Array.isArray(rows) ? rows : []) {
        const vid = Number(r?.venue_id);
        if (map.has(vid)) map.get(vid).push(r);
      }
      return map;
    };

    const sortedCloses = sortRows([...(closesPages?.rows || [])], [['close_date', 'desc']]);
    const tablesByVenue = groupByVenue(tablesPages?.rows);
    const tableSeatsByVenue = groupByVenue(tableSeatsPages?.rows);
    const sessionsByVenue = groupByVenue(sessionsPages?.rows);
    const waitlistByVenue = groupByVenue(waitlistPages?.rows);
    const cashByVenue = groupByVenue(cash24hPages?.rows);
    const closesByVenue = groupByVenue(sortedCloses);
    const duressByVenue = groupByVenue(duressPages?.rows);
    const exclusionsByVenue = groupByVenue(exclusionsPages?.rows);
    const exclusionAuditByVenue = groupByVenue(exclusionAuditPages?.rows);
    const blindShiftCountsByVenue = groupByVenue(blindShiftCountsPages?.rows);

    const primaryStaffVenueId = toPosInt(staff.venue_id);

    const properties = targetVenueIds.map((vid) => {
      const meta = venueMetaById.get(vid) || {};
      const vTables = tablesByVenue.get(vid) || [];
      const activeTableRows = vTables.filter((t) => String(t?.status || '').toLowerCase() === 'in_use');
      const tableOccupiedSeats = (tableSeatsByVenue.get(vid) || []).length;
      const activeSessionsCount = (sessionsByVenue.get(vid) || []).length;
      const seatedPlayers = Math.max(activeSessionsCount, tableOccupiedSeats);
      const waitingListCount = (waitlistByVenue.get(vid) || []).length;

      const vCash = (cashByVenue.get(vid) || []).filter((tx) => !tx?.voided_at && tx?.type !== 'void');
      let cashIn24h = 0;
      let cashOut24h = 0;
      let timeDrop24h = 0;
      for (const tx of vCash) {
        const amt = Math.max(0, Number(tx.amount) || 0);
        const t = String(tx.type || '').toLowerCase();
        if (t === 'time_purchase' || t === 'membership') {
          timeDrop24h += amt;
        } else if (t === 'buy_in' || t === 'add_on') {
          cashIn24h += amt;
        } else if (t === 'cash_out' || t === 'payout') {
          cashOut24h += amt;
        }
      }

      const title31Eval = evaluateTitle31DailyCash(vCash);
      const structuringAlertsCount = Number(title31Eval.structuring_alert_count) || 0;
      const openDuressCount = (duressByVenue.get(vid) || []).filter((a) => !a?.acknowledged_at).length;

      const vCloses = closesByVenue.get(vid) || [];
      const varianceCloses = vCloses.filter((c) => {
        const variance = Number(c?.totals?.cash_variance) || 0;
        return Math.abs(variance) > 0.01;
      });
      const latestVarianceUsd = vCloses.length > 0
        ? roundMoney(Number(vCloses[0]?.totals?.cash_variance) || 0)
        : 0;

      const vBlindShiftRows = (blindShiftCountsByVenue.get(vid) || []).filter((row) => {
        const varCents = Number(row?.variance_cents) || 0;
        const st = String(row?.status || '').toLowerCase();
        return varCents !== 0 || st === 'flagged';
      });
      const blindShiftFlaggedCount = vBlindShiftRows.filter(
        (row) => String(row?.status || '').toLowerCase() === 'flagged',
      ).length;
      const blindShiftVarianceCents = vBlindShiftRows.reduce(
        (sum, row) => sum + Math.trunc(Number(row?.variance_cents) || 0),
        0,
      );
      const blindShiftVarianceUsd = roundMoney(blindShiftVarianceCents / 100);

      const vExclusions = (exclusionsByVenue.get(vid) || []).filter(
        (row) => evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded,
      );
      const crossVenueExclusions = vExclusions.filter(
        (row) => ['venue_group', 'sister_clubs', 'network'].includes(String(row?.scope || '').toLowerCase()),
      );
      const exclusionAuditHits = (exclusionAuditByVenue.get(vid) || []).length;
      const crossVenueExclusionHits = crossVenueExclusions.length + exclusionAuditHits;

      const totalDrop24h = roundMoney(cashIn24h + timeDrop24h);
      const dropVelocityPerHour = roundMoney(totalDrop24h / 24);

      return {
        venue_id: vid,
        venue_name: meta.name || `Venue #${vid}`,
        city: meta.city || null,
        state: meta.state || null,
        timezone: meta.timezone || 'America/Chicago',
        is_primary: vid === primaryStaffVenueId,
        total_tables: vTables.length,
        active_tables: activeTableRows.length,
        seated_players: seatedPlayers,
        waiting_list_count: waitingListCount,
        cash_in_24h_usd: roundMoney(cashIn24h),
        cash_out_24h_usd: roundMoney(cashOut24h),
        time_drop_24h_usd: roundMoney(timeDrop24h),
        total_drop_24h_usd: totalDrop24h,
        drop_velocity_per_hour_usd: dropVelocityPerHour,
        cage_variance_alerts: varianceCloses.length + vBlindShiftRows.length,
        latest_cage_variance_usd: latestVarianceUsd,
        blind_shift_variance_count: vBlindShiftRows.length,
        blind_shift_flagged_count: blindShiftFlaggedCount,
        blind_shift_variance_cents: blindShiftVarianceCents,
        blind_shift_variance_usd: blindShiftVarianceUsd,
        active_duress_alerts: openDuressCount,
        active_structuring_alerts: structuringAlertsCount,
        duress_and_structuring_alerts: openDuressCount + structuringAlertsCount,
        cross_venue_self_exclusion_hits: crossVenueExclusionHits,
      };
    });

    properties.sort((a, b) => {
      if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
      return String(a.venue_name).localeCompare(String(b.venue_name));
    });

    const groupTotals = properties.reduce(
      (acc, p) => {
        acc.property_count += 1;
        acc.total_tables += p.total_tables;
        acc.active_tables += p.active_tables;
        acc.seated_players += p.seated_players;
        acc.waiting_list_count += p.waiting_list_count;
        acc.cash_in_24h_usd = roundMoney(acc.cash_in_24h_usd + p.cash_in_24h_usd);
        acc.cash_out_24h_usd = roundMoney(acc.cash_out_24h_usd + p.cash_out_24h_usd);
        acc.time_drop_24h_usd = roundMoney(acc.time_drop_24h_usd + p.time_drop_24h_usd);
        acc.total_drop_24h_usd = roundMoney(acc.total_drop_24h_usd + p.total_drop_24h_usd);
        acc.drop_velocity_per_hour_usd = roundMoney(acc.drop_velocity_per_hour_usd + p.drop_velocity_per_hour_usd);
        acc.cage_variance_alerts += p.cage_variance_alerts;
        acc.blind_shift_variance_count += p.blind_shift_variance_count;
        acc.blind_shift_flagged_count += p.blind_shift_flagged_count;
        acc.blind_shift_variance_cents += p.blind_shift_variance_cents;
        acc.blind_shift_variance_usd = roundMoney(acc.blind_shift_variance_usd + p.blind_shift_variance_usd);
        acc.active_duress_alerts += p.active_duress_alerts;
        acc.active_structuring_alerts += p.active_structuring_alerts;
        acc.duress_and_structuring_alerts += p.duress_and_structuring_alerts;
        acc.cross_venue_self_exclusion_hits += p.cross_venue_self_exclusion_hits;
        return acc;
      },
      {
        property_count: 0,
        total_tables: 0,
        active_tables: 0,
        seated_players: 0,
        waiting_list_count: 0,
        cash_in_24h_usd: 0,
        cash_out_24h_usd: 0,
        time_drop_24h_usd: 0,
        total_drop_24h_usd: 0,
        drop_velocity_per_hour_usd: 0,
        cage_variance_alerts: 0,
        blind_shift_variance_count: 0,
        blind_shift_flagged_count: 0,
        blind_shift_variance_cents: 0,
        blind_shift_variance_usd: 0,
        active_duress_alerts: 0,
        active_structuring_alerts: 0,
        duress_and_structuring_alerts: 0,
        cross_venue_self_exclusion_hits: 0,
      },
    );

    return res.status(200).json({
      success: true,
      data: {
        generated_at: now.toISOString(),
        window_hours: 24,
        authorized_venue_ids: authorizedVenueIds,
        group_totals: groupTotals,
        properties,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[reports/corporate-wallboard] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
