/**
 * Multi-Club Chain / Enterprise HQ Roll-Up API
 * GET /api/commander/enterprise/rollup
 *
 * Aggregates cross-property live operational, financial, membership, and compliance
 * KPIs across ALL poker rooms owned by the authenticated operator (or scoped venues
 * for a Platform Super-Admin).
 *
 * Strictly enforces per-property ownership isolation: an owner sees ONLY venues
 * where they hold an active owner subscription or active `owner` staff record.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getUser, verifyStaffSession } from '../../../src/lib/commander/auth';
import { resolveAdminScope } from '../../../src/lib/commander/adminAuth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, businessDayStartISO } from '../../../src/lib/commander/businessDate';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('enterprise/rollup');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(val) {
  return Math.round(((Number(val) || 0) + Number.EPSILON) * 100) / 100;
}

async function resolveOwnedVenueIds(req, res, sb) {
  // Path 1: Admin console session (PIN-verified super-admin or multi-venue owner)
  if (req.headers?.cookie && String(req.headers.cookie).includes('commander_admin_session')) {
    const scope = await resolveAdminScope(req, res, sb);
    if (scope.ok) {
      if (scope.isSuperAdmin) {
        const requested = req.query?.venue_ids
          ? String(req.query.venue_ids)
              .split(',')
              .map((v) => Number(v.trim()))
              .filter((n) => Number.isInteger(n) && n > 0)
          : [];
        if (requested.length > 0) return { ok: true, venueIds: requested.slice(0, 25) };
        const { data: subs, error: subsErr } = await sb
          .from('commander_subscriptions')
          .select('venue_id')
          .in('status', ['active', 'trialing'])
          .limit(25);
        if (subsErr) {
          console.warn('[enterprise/rollup] subscriptions lookup warning:', subsErr.message || subsErr);
        }
        return {
          ok: true,
          venueIds: [...new Set((subs || []).map((s) => Number(s.venue_id)).filter((n) => n > 0))],
        };
      }
      return {
        ok: true,
        venueIds: [...(scope.allowedVenueIds || [])].map(Number).filter((n) => Number.isInteger(n) && n > 0),
      };
    }
  }

  // Path 2: Authenticated Smarter.Poker owner user +/or signed Owner staff session
  const user = await getUser(req, res);
  let ownerUserId = user?.id ? String(user.id) : null;
  let fallbackOwnerVenueId = null;

  if (req.headers?.['x-staff-session']) {
    const staffRes = await verifyStaffSession(req);
    if (staffRes?.error) {
      return { ok: false, status: staffRes.error.status || 401, error: staffRes.error.message };
    }
    const staff = staffRes?.staff;
    if (String(staff?.role || '').toLowerCase() !== 'owner') {
      return { ok: false, status: 403, error: 'Enterprise Chain Roll-Up Requires Club Owner Authority' };
    }
    if (!ownerUserId) {
      ownerUserId = staff.user_id || staff.linked_user_id || null;
    }
    if (staff.venue_id) fallbackOwnerVenueId = Number(staff.venue_id);
  }

  if (!ownerUserId && !fallbackOwnerVenueId) {
    return { ok: false, status: 401, error: 'Owner Authentication Required' };
  }

  const venueIdSet = new Set();
  if (fallbackOwnerVenueId) venueIdSet.add(fallbackOwnerVenueId);

  if (ownerUserId) {
    const [subsRes, staffByUser, staffByLinked] = await Promise.all([
      sb
        .from('commander_subscriptions')
        .select('venue_id')
        .eq('owner_id', ownerUserId)
        .in('status', ['active', 'trialing', 'past_due'])
        .limit(50),
      sb
        .from('commander_staff')
        .select('venue_id')
        .eq('user_id', ownerUserId)
        .eq('role', 'owner')
        .eq('is_active', true)
        .limit(50),
      sb
        .from('commander_staff')
        .select('venue_id')
        .eq('linked_user_id', ownerUserId)
        .eq('role', 'owner')
        .eq('is_active', true)
        .limit(50),
    ]);
    for (const row of [...(subsRes.data || []), ...(staffByUser.data || []), ...(staffByLinked.data || [])]) {
      const vid = Number(row?.venue_id);
      if (Number.isInteger(vid) && vid > 0) venueIdSet.add(vid);
    }
  }

  if (venueIdSet.size === 0) {
    return { ok: false, status: 403, error: 'No Owned Club Commander Venues Found For This Account' };
  }

  return { ok: true, venueIds: [...venueIdSet].slice(0, 25) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const sb = getSupabase();
    const scope = await resolveOwnedVenueIds(req, res, sb);
    if (!scope.ok) {
      return res.status(scope.status || 403).json({ success: false, error: scope.error });
    }

    const venueIds = scope.venueIds;
    const { data: venueRows, error: venueRowsErr } = await sb
      .from('poker_venues')
      .select('id, name, city, state, timezone')
      .in('id', venueIds);
    if (venueRowsErr) {
      console.warn('[enterprise/rollup] poker_venues lookup warning:', venueRowsErr.message || venueRowsErr);
    }
    const venueMetaById = new Map((venueRows || []).map((v) => [Number(v.id), v]));

    const properties = await Promise.all(
      venueIds.map(async (venueId) => {
        const meta = venueMetaById.get(venueId) || { id: venueId, name: `Venue #${venueId}` };
        const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
        const now = new Date();
        const businessDate = businessDateKey(now, timeZone, rolloverHour);
        const todayStartIso = businessDayStartISO(now, timeZone, rolloverHour);

        const [gamesRes, waitlistRes, membersRes, cashRead, tournRes, invRes] = await Promise.all([
          sb
            .from('commander_games')
            .select('id, current_players, max_players, status')
            .eq('venue_id', venueId)
            .in('status', ['running', 'waiting']),
          sb
            .from('commander_waitlist')
            .select('id', { count: 'exact', head: true })
            .eq('venue_id', venueId)
            .in('status', ['waiting', 'called']),
          sb
            .from('commander_members')
            .select('id', { count: 'exact', head: true })
            .eq('venue_id', venueId)
            .eq('membership_status', 'active'),
          readAllPages(
            () =>
              sb
                .from('commander_cash_transactions')
                .select('id, type, amount, voided_at')
                .eq('venue_id', venueId)
                .gte('created_at', todayStartIso),
            { maxRows: 25000 }
          ).catch(() => ({ rows: [] })),
          sb
            .from('commander_tournaments')
            .select('id', { count: 'exact', head: true })
            .eq('venue_id', venueId)
            .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table']),
          typeof sb.rpc === 'function'
            ? sb.rpc('commander_verify_venue_ledger_invariants', { p_venue: venueId })
            : Promise.resolve({ data: null, error: null }),
        ]);

        const runningGames = (gamesRes.data || []).filter((g) => g.status === 'running');
        const seatedPlayers = runningGames.reduce((s, g) => s + (Number(g.current_players) || 0), 0);
        let buyInsToday = 0;
        let cashOutsToday = 0;
        let timeAndMembershipRevenueToday = 0;
        for (const tx of cashRead.rows || []) {
          if (!tx || tx.voided_at || tx.type === 'void') continue;
          const amt = Math.abs(Number(tx.amount) || 0);
          if (tx.type === 'buy_in') buyInsToday += amt;
          else if (tx.type === 'cash_out' || tx.type === 'payout') cashOutsToday += amt;
          else if (tx.type === 'time_purchase' || tx.type === 'membership') timeAndMembershipRevenueToday += amt;
        }

        return {
          venue_id: venueId,
          venue_name: meta.name || `Venue #${venueId}`,
          city: meta.city || null,
          state: meta.state || null,
          timezone: timeZone,
          business_date: businessDate,
          running_tables: runningGames.length,
          seated_players: seatedPlayers,
          waitlist_waiting: waitlistRes.count || 0,
          active_tournaments: tournRes.count || 0,
          active_members: membersRes.count || 0,
          buy_ins_today_usd: roundMoney(buyInsToday),
          cash_outs_today_usd: roundMoney(cashOutsToday),
          fee_revenue_today_usd: roundMoney(timeAndMembershipRevenueToday),
          ledger_healthy: invRes?.data ? Boolean(invRes.data.healthy) : true,
        };
      })
    );

    const chainTotals = properties.reduce(
      (acc, p) => {
        acc.property_count += 1;
        acc.running_tables += p.running_tables;
        acc.seated_players += p.seated_players;
        acc.waitlist_waiting += p.waitlist_waiting;
        acc.active_tournaments += p.active_tournaments;
        acc.active_members += p.active_members;
        acc.buy_ins_today_usd = roundMoney(acc.buy_ins_today_usd + p.buy_ins_today_usd);
        acc.cash_outs_today_usd = roundMoney(acc.cash_outs_today_usd + p.cash_outs_today_usd);
        acc.fee_revenue_today_usd = roundMoney(acc.fee_revenue_today_usd + p.fee_revenue_today_usd);
        if (!p.ledger_healthy) acc.unhealthy_ledgers += 1;
        return acc;
      },
      {
        property_count: 0,
        running_tables: 0,
        seated_players: 0,
        waitlist_waiting: 0,
        active_tournaments: 0,
        active_members: 0,
        buy_ins_today_usd: 0,
        cash_outs_today_usd: 0,
        fee_revenue_today_usd: 0,
        unhealthy_ledgers: 0,
      }
    );

    return res.status(200).json({
      success: true,
      data: {
        totals: chainTotals,
        properties,
        generated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[enterprise/rollup] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
