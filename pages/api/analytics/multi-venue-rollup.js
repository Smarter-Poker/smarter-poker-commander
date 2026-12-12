/**
 * Multi-Venue / Charity Operator Roll-Up Dashboard API
 * GET /api/commander/analytics/multi-venue-rollup
 *
 * Aggregates live open tables, active waitlists, shift dealer downs, recent
 * cash payouts/buy-ins, and W-2G / CTR Title 31 compliance flags across all
 * venues accessible to the authenticated operator/staff account.
 *
 * Auth: STAFF (`guardManager` + explicit multi-venue membership lookup)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  TITLE31_CASH_IN_TYPES,
  TITLE31_CASH_OUT_TYPES,
  TITLE31_CTR_THRESHOLD,
  title31EffectiveType,
} from '../../../src/lib/commander/complianceGuard';
import { isReportable } from '../../../src/lib/commander/w2gRules';

const MAX_VENUES = 25;
const PAYOUT_TYPES = new Set([...TITLE31_CASH_OUT_TYPES, 'cashout', 'tournament_payout']);
const SAFE_USER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('analytics/multi-venue-rollup');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pure multi-venue rollup aggregator (exported for unit & law tests).
 */
export function aggregateMultiVenueRollup({
  venues = [],
  tables = [],
  waitlist = [],
  rotations = [],
  cashTransactions = [],
  taxEvents = [],
} = {}) {
  const byVenue = new Map();

  for (const v of venues || []) {
    if (!v || v.id == null) continue;
    const vid = Number(v.id);
    byVenue.set(vid, {
      venue_id: vid,
      name: v.name || `Venue #${vid}`,
      city: v.city || '',
      state: v.state || '',
      venue_type: v.venue_type || 'poker_room',
      open_tables: 0,
      total_tables: 0,
      active_waitlist: 0,
      shift_dealer_downs: 0,
      recent_payouts_total: 0,
      recent_payouts_count: 0,
      w2g_pending_flags: 0,
      ctr_flags: 0,
    });
  }

  for (const t of tables || []) {
    const row = byVenue.get(Number(t.venue_id));
    if (!row) continue;
    row.total_tables += 1;
    if (String(t.status || '').toLowerCase() === 'in_use') {
      row.open_tables += 1;
    }
  }

  for (const w of waitlist || []) {
    const row = byVenue.get(Number(w.venue_id));
    if (!row) continue;
    const st = String(w.status || '').toLowerCase();
    if (st === 'waiting' || st === 'called') {
      row.active_waitlist += 1;
    }
  }

  for (const r of rotations || []) {
    const row = byVenue.get(Number(r.venue_id));
    if (!row) continue;
    row.shift_dealer_downs += 1;
  }

  // Track per-player cash-in and cash-out SEPARATELY for Title 31 CTR (> $10,000),
  // excluding voided rows, chip fills, table credits, promo payouts, and non-cash methods.
  const playerCashSides = new Map();
  for (const tx of cashTransactions || []) {
    if (!tx || tx.voided_at) continue;
    const row = byVenue.get(Number(tx.venue_id));
    if (!row) continue;

    const rawType = String(tx.type || '').toLowerCase();
    if (rawType === 'void') continue;
    if (/^\[(CHIP FILL|TABLE CREDIT|PROMO PAYOUT)\]/.test(String(tx.notes || ''))) continue;

    const effectiveType = title31EffectiveType(tx);
    if (effectiveType === 'chip_fill' || effectiveType === 'table_credit') continue;

    const amount = Math.abs(Number(tx.amount) || 0);
    if (amount <= 0) continue;

    const isPayout = PAYOUT_TYPES.has(rawType) || TITLE31_CASH_OUT_TYPES.includes(effectiveType);
    const isCashIn = TITLE31_CASH_IN_TYPES.includes(effectiveType);

    if (isPayout) {
      row.recent_payouts_total += amount;
      row.recent_payouts_count += 1;
    }

    // Only currency (cash) transactions count toward Title 31 CTR
    const method = String(tx.payment_method || 'cash').trim().toLowerCase();
    if (method !== 'cash') continue;
    if (!isCashIn && !isPayout) continue;

    const playerKeyName = tx.player_id
      ? `id:${String(tx.player_id)}`
      : (tx.player_name ? `name:${String(tx.player_name).trim().toLowerCase()}` : '');
    if (playerKeyName) {
      const pKey = `${tx.venue_id}::${playerKeyName}`;
      const sides = playerCashSides.get(pKey) || { cashIn: 0, cashOut: 0 };
      if (isPayout) sides.cashOut += amount;
      else sides.cashIn += amount;
      playerCashSides.set(pKey, sides);
    }
  }

  for (const [pKey, sides] of playerCashSides.entries()) {
    // 31 CFR 1021.311 & 1021.313: strictly MORE THAN $10,000 on cash-in OR cash-out separately
    if (sides.cashIn > TITLE31_CTR_THRESHOLD || sides.cashOut > TITLE31_CTR_THRESHOLD) {
      const vid = Number(pKey.split('::')[0]);
      const row = byVenue.get(vid);
      if (row) row.ctr_flags += 1;
    }
  }

  for (const ev of taxEvents || []) {
    const row = byVenue.get(Number(ev.venue_id));
    if (!row) continue;
    // Align W-2G pending flags with w2gRules: already-generated forms are NOT pending;
    // when net_amount is present, verify it meets the reportable threshold for its event type/year.
    if (ev.w2g_generated) continue;
    if (ev.net_amount !== undefined && ev.net_amount !== null) {
      if (!isReportable(ev.event_type, ev.net_amount, ev.event_date || ev.created_at)) continue;
    }
    row.w2g_pending_flags += 1;
  }

  const venueList = Array.from(byVenue.values()).sort((a, b) => {
    if (b.open_tables !== a.open_tables) return b.open_tables - a.open_tables;
    return a.name.localeCompare(b.name);
  });

  const totals = venueList.reduce(
    (acc, v) => {
      acc.venue_count += 1;
      acc.open_tables += v.open_tables;
      acc.total_tables += v.total_tables;
      acc.active_waitlist += v.active_waitlist;
      acc.shift_dealer_downs += v.shift_dealer_downs;
      acc.recent_payouts_total += v.recent_payouts_total;
      acc.recent_payouts_count += v.recent_payouts_count;
      acc.w2g_pending_flags += v.w2g_pending_flags;
      acc.ctr_flags += v.ctr_flags;
      return acc;
    },
    {
      venue_count: 0,
      open_tables: 0,
      total_tables: 0,
      active_waitlist: 0,
      shift_dealer_downs: 0,
      recent_payouts_total: 0,
      recent_payouts_count: 0,
      w2g_pending_flags: 0,
      ctr_flags: 0,
    }
  );

  return {
    totals,
    venues: venueList,
  };
}

// Auth: STAFF - requires valid staff/owner session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const primaryVenueId = Number(staff.venue_id);
    if (!Number.isInteger(primaryVenueId) || primaryVenueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    const supabase = getSupabase();
    const accessibleIds = new Set([primaryVenueId]);

    // Discover additional venues accessible to this authenticated operator/staff user
    const resolvedUserId = typeof staff.user_id === 'string' && staff.user_id.trim()
      ? staff.user_id.trim()
      : (typeof staff.linked_user_id === 'string' ? staff.linked_user_id.trim() : '');
    if (resolvedUserId && SAFE_USER_ID_RE.test(resolvedUserId)) {
      const [staffRowsRes, claimedVenuesRes] = await Promise.all([
        supabase
          .from('commander_staff')
          .select('venue_id')
          .eq('is_active', true)
          // 2026-12-10 route audit: a staff row of ANY role used to add its
          // room, so a manager here who deals or brushes at another room was
          // sent that room's payout totals and tax flags. Only rooms this
          // person manages count, the rule resolveAdminScope already uses.
          .in('role', MANAGER_ROLES)
          .or(`user_id.eq.${resolvedUserId},linked_user_id.eq.${resolvedUserId}`)
          .limit(MAX_VENUES),
        supabase
          .from('poker_venues')
          .select('id')
          .eq('claimed_by', resolvedUserId)
          .limit(MAX_VENUES),
      ]);

      if (staffRowsRes.error) {
        console.warn('[analytics/multi-venue-rollup] Staff venue lookup warning:', staffRowsRes.error.message);
      } else {
        for (const r of staffRowsRes.data || []) {
          const id = Number(r.venue_id);
          if (Number.isInteger(id) && id > 0) accessibleIds.add(id);
        }
      }

      if (claimedVenuesRes.error) {
        console.warn('[analytics/multi-venue-rollup] Claimed venue lookup warning:', claimedVenuesRes.error.message);
      } else {
        for (const r of claimedVenuesRes.data || []) {
          const id = Number(r.id);
          if (Number.isInteger(id) && id > 0) accessibleIds.add(id);
        }
      }
    }

    const venueIds = Array.from(accessibleIds).slice(0, MAX_VENUES);
    const since24hIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const since30dIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const safePaged = (buildQuery, maxRows = 50000) =>
      readAllPages(buildQuery, { maxRows }).then(
        ({ rows, truncated: isTruncated }) => ({ data: rows, truncated: Boolean(isTruncated), error: null }),
        (error) => ({ data: null, truncated: false, error })
      );

    const [venuesRes, tablesRes, waitlistRes, rotationsRes, cashRes, taxRes] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, city, state, venue_type')
        .in('id', venueIds)
        .limit(MAX_VENUES),
      safePaged(() =>
        supabase
          .from('commander_tables')
          .select('id, venue_id, status')
          .in('venue_id', venueIds)
      ),
      safePaged(() =>
        supabase
          .from('commander_waitlist')
          .select('id, venue_id, status')
          .in('venue_id', venueIds)
          .in('status', ['waiting', 'called'])
      ),
      safePaged(() =>
        supabase
          .from('commander_dealer_rotations')
          .select('id, venue_id, started_at')
          .in('venue_id', venueIds)
          .gte('started_at', since24hIso)
      ),
      safePaged(() =>
        supabase
          .from('commander_cash_transactions')
          .select('id, venue_id, type, amount, player_name, payment_method, notes, voided_at, created_at')
          .in('venue_id', venueIds)
          .gte('created_at', since24hIso)
          .is('voided_at', null)
      ),
      safePaged(() =>
        supabase
          .from('commander_tax_events')
          .select('id, venue_id, event_type, event_date, gross_amount, net_amount, w2g_generated, withholding_required, tin_status, created_at')
          .in('venue_id', venueIds)
          .gte('created_at', since30dIso)
      ),
    ]);

    if (venuesRes.error) {
      console.error('[analytics/multi-venue-rollup] Venues query error:', venuesRes.error.message);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Multi-Venue Roll-Up' },
      });
    }
    if (tablesRes.error) console.warn('[analytics/multi-venue-rollup] Tables warning:', tablesRes.error.message);
    if (waitlistRes.error) console.warn('[analytics/multi-venue-rollup] Waitlist warning:', waitlistRes.error.message);
    if (rotationsRes.error) console.warn('[analytics/multi-venue-rollup] Rotations warning:', rotationsRes.error.message);
    if (cashRes.error) console.warn('[analytics/multi-venue-rollup] Cash tx warning:', cashRes.error.message);
    if (taxRes.error) console.warn('[analytics/multi-venue-rollup] Tax events warning:', taxRes.error.message);

    // A source that failed, or hit the paged safety ceiling, is named explicitly.
    const sources = [
      ['tables', tablesRes], ['waitlist', waitlistRes], ['dealer_downs', rotationsRes],
      ['cash', cashRes], ['tax', taxRes],
    ];
    const unavailable = sources.filter(([, r]) => r.error).map(([name]) => name);
    const truncated = sources
      .filter(([, r]) => !r.error && Boolean(r.truncated))
      .map(([name]) => name);

    const rollup = aggregateMultiVenueRollup({
      venues: venuesRes.data || [],
      tables: tablesRes.data || [],
      waitlist: waitlistRes.data || [],
      rotations: rotationsRes.data || [],
      cashTransactions: cashRes.data || [],
      taxEvents: taxRes.data || [],
    });

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        generated_at: new Date().toISOString(),
        ...rollup,
        unavailable,
        truncated,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[analytics/multi-venue-rollup] Error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
