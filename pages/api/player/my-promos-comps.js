/**
 * Authenticated Player "My Promos, Tickets & Comps" API
 * GET /api/commander/player/my-promos-comps
 *
 * Auth: PLAYER (verified Supabase JWT via getServerUserWithFallback / getUser).
 * NEVER trusts client-supplied user_id. Derives identity strictly from authUser.id,
 * looks up all linked commander_members rows where user_id = authUser.id, and
 * returns per-venue membership, live comp balances, active promotions, current
 * High Hands, live leaderboard rank & points, recent awards, and notifications.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { getServerUserWithFallback } from '../../../src/lib/serverAuth';
import { getUser } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('player/my-promos-comps');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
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

    const supabase = getSupabase();

    // Authenticate strictly from verified Supabase token/cookie; never trust query/body user_id.
    let authUser = null;
    const tokenResult = await getServerUserWithFallback(req, supabase);
    if (tokenResult?.user?.id) {
      authUser = tokenResult.user;
    } else {
      const cookieUser = await getUser(req, res);
      if (cookieUser?.id) authUser = cookieUser;
    }

    if (!authUser?.id) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Sign In Required To View Your Promos And Comps' },
      });
    }

    const userId = String(authUser.id);

    // 1. Fetch all linked club memberships, comp balance rows, recent awards, and notifications
    const [membersRes, compBalancesRes, awardsRes, notificationsRes] = await Promise.all([
      supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, member_number, membership_tier, membership_status, membership_expires, comp_balance, comp_lifetime_earned, comp_lifetime_redeemed, time_balance_minutes, total_visits, total_hours_played, last_visit')
        .eq('user_id', userId)
        .limit(100),
      supabase
        .from('commander_comp_balances')
        .select('id, venue_id, player_id, current_balance, lifetime_earned, lifetime_redeemed, last_earned_at, last_redeemed_at, is_frozen')
        .eq('player_id', userId)
        .limit(100),
      supabase
        .from('commander_promotion_awards')
        .select('id, venue_id, promotion_id, player_id, player_name, award_type, prize_value, prize_description, status, game_details, notes, approved_at, paid_at, created_at')
        .eq('player_id', userId)
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('commander_notifications')
        .select('id, venue_id, player_id, notification_type, channel, title, message, status, read_at, sent_at, created_at, metadata')
        .eq('player_id', userId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

    const baseErr = membersRes.error || compBalancesRes.error || awardsRes.error || notificationsRes.error;
    if (baseErr) {
      console.error('[player/my-promos-comps] base query failed:', baseErr.message || baseErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Your Promos And Comps' },
      });
    }

    const memberships = Array.isArray(membersRes.data) ? membersRes.data : [];
    const compBalances = Array.isArray(compBalancesRes.data) ? compBalancesRes.data : [];
    const recentAwards = Array.isArray(awardsRes.data) ? awardsRes.data : [];
    const recentNotifications = Array.isArray(notificationsRes.data) ? notificationsRes.data : [];

    const venueIdSet = new Set();
    for (const m of memberships) if (m.venue_id != null) venueIdSet.add(m.venue_id);
    for (const cb of compBalances) if (cb.venue_id != null) venueIdSet.add(cb.venue_id);
    const venueIds = Array.from(venueIdSet);
    const memberIds = memberships.map((m) => m.id).filter(Boolean);

    if (venueIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          user_id: userId,
          linked_venue_count: 0,
          total_comp_balance: 0,
          venues: [],
          recent_notifications: recentNotifications,
        },
      });
    }

    // 2. Fetch venue info, active promotions, current high hands, leaderboards, and player entries
    const playerKeys = Array.from(new Set([
      userId,
      `p:${userId}`,
      ...memberIds.flatMap((id) => [String(id), `m:${id}`]),
    ]));

    const [
      venuesRes,
      promosRes,
      highHandsRes,
      leaderboardsRes,
      lbByPlayerRes,
      lbByKeyRes,
      lbByMemberRes,
    ] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('id, name, city, state, logo_url, timezone')
        .in('id', venueIds)
        .limit(100),
      supabase
        .from('commander_promotions')
        .select('id, venue_id, name, description, promotion_type, prize_type, prize_value, prize_description, start_date, end_date, start_time, end_time, status, is_active, is_featured')
        .in('venue_id', venueIds)
        .eq('status', 'active')
        .limit(100),
      supabase
        .from('commander_high_hands')
        .select('id, venue_id, player_name, cards, hand_rank, prize_amount, table_number, notes, status, verified, created_at')
        .in('venue_id', venueIds)
        .in('status', ['verified', 'pending'])
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('commander_leaderboards')
        .select('id, venue_id, name, description, leaderboard_type, period_type, start_date, end_date, prizes, status')
        .in('venue_id', venueIds)
        .eq('status', 'active')
        .limit(50),
      supabase
        .from('commander_leaderboard_entries')
        .select('id, leaderboard_id, member_id, player_id, player_key, player_name, rank, score, points_earned, hours_played, sessions_count, qualifying_events, prize_won, prize_paid, last_updated')
        .eq('player_id', userId)
        .limit(100),
      supabase
        .from('commander_leaderboard_entries')
        .select('id, leaderboard_id, member_id, player_id, player_key, player_name, rank, score, points_earned, hours_played, sessions_count, qualifying_events, prize_won, prize_paid, last_updated')
        .in('player_key', playerKeys)
        .limit(100),
      memberIds.length > 0
        ? supabase
            .from('commander_leaderboard_entries')
            .select('id, leaderboard_id, member_id, player_id, player_key, player_name, rank, score, points_earned, hours_played, sessions_count, qualifying_events, prize_won, prize_paid, last_updated')
            .in('member_id', memberIds)
            .limit(100)
        : Promise.resolve({ data: [], error: null }),
    ]);

    const venueErr =
      venuesRes.error ||
      promosRes.error ||
      highHandsRes.error ||
      leaderboardsRes.error ||
      lbByPlayerRes.error ||
      lbByKeyRes.error ||
      lbByMemberRes.error;
    if (venueErr) {
      console.error('[player/my-promos-comps] venue data query failed:', venueErr.message || venueErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Load Room Promotions And Leaderboards' },
      });
    }

    const venueById = new Map((venuesRes.data || []).map((v) => [String(v.id), v]));
    const memberByVenue = new Map(memberships.map((m) => [String(m.venue_id), m]));
    const compByVenue = new Map(compBalances.map((cb) => [String(cb.venue_id), cb]));
    const leaderboardById = new Map((leaderboardsRes.data || []).map((lb) => [String(lb.id), lb]));

    // Deduplicate player's leaderboard entries across player_id, player_key, and member_id matches
    const entryById = new Map();
    for (const list of [lbByPlayerRes.data, lbByKeyRes.data, lbByMemberRes.data]) {
      for (const row of list || []) {
        if (row?.id && !entryById.has(String(row.id))) {
          entryById.set(String(row.id), row);
        }
      }
    }

    // Group per venue
    let totalCompBalance = 0;
    const venues = venueIds.map((vid) => {
      const key = String(vid);
      const venueRow = venueById.get(key) || { id: vid, name: `Poker Room #${vid}`, city: null, state: null, logo_url: null, timezone: null };
      const member = memberByVenue.get(key) || null;
      const compRec = compByVenue.get(key) || null;

      const memberCompBal = roundMoney(member?.comp_balance);
      const recordCompBal = roundMoney(compRec?.current_balance);
      const liveBalance = member ? (memberCompBal > 0 || !compRec ? memberCompBal : recordCompBal) : recordCompBal;
      totalCompBalance = roundMoney(totalCompBalance + liveBalance);

      const activePromotions = (promosRes.data || [])
        .filter((p) => String(p.venue_id) === key && p.is_active !== false);

      const currentHighHands = (highHandsRes.data || [])
        .filter((hh) => String(hh.venue_id) === key)
        .slice(0, 5);

      const venueLeaderboards = [];
      for (const entry of entryById.values()) {
        const lb = leaderboardById.get(String(entry.leaderboard_id));
        if (!lb || String(lb.venue_id) !== key) continue;
        venueLeaderboards.push({
          entry_id: entry.id,
          leaderboard_id: lb.id,
          leaderboard_name: lb.name,
          leaderboard_type: lb.leaderboard_type,
          period_type: lb.period_type,
          end_date: lb.end_date,
          rank: entry.rank ?? null,
          points_earned: Number(entry.points_earned ?? entry.score ?? 0),
          score: Number(entry.score ?? entry.points_earned ?? 0),
          hours_played: Number(entry.hours_played || 0),
          sessions_count: Number(entry.sessions_count || 0),
          qualifying_events: Number(entry.qualifying_events || 0),
          prize_won: roundMoney(entry.prize_won),
          prize_paid: Boolean(entry.prize_paid),
          last_updated: entry.last_updated || null,
        });
      }
      venueLeaderboards.sort((a, b) => (a.rank ?? 999999) - (b.rank ?? 999999));

      const venueAwards = recentAwards.filter((a) => String(a.venue_id) === key);
      const venueNotifications = recentNotifications.filter((n) => String(n.venue_id) === key);

      return {
        venue: {
          id: venueRow.id,
          name: venueRow.name,
          city: venueRow.city || null,
          state: venueRow.state || null,
          logo_url: venueRow.logo_url || null,
          timezone: venueRow.timezone || null,
        },
        membership: member
          ? {
              id: member.id,
              member_number: member.member_number || null,
              first_name: member.first_name || null,
              last_name: member.last_name || null,
              membership_tier: member.membership_tier || 'standard',
              membership_status: member.membership_status || 'active',
              membership_expires: member.membership_expires || null,
              time_balance_minutes: Number(member.time_balance_minutes || 0),
              total_visits: Number(member.total_visits || 0),
              total_hours_played: Number(member.total_hours_played || 0),
              last_visit: member.last_visit || null,
            }
          : null,
        comps: {
          live_balance: liveBalance,
          member_comp_balance: memberCompBal,
          comp_balance_record: compRec
            ? {
                current_balance: recordCompBal,
                lifetime_earned: roundMoney(compRec.lifetime_earned),
                lifetime_redeemed: roundMoney(compRec.lifetime_redeemed),
                is_frozen: Boolean(compRec.is_frozen),
                last_earned_at: compRec.last_earned_at || null,
              }
            : null,
          lifetime_earned: roundMoney(member?.comp_lifetime_earned ?? compRec?.lifetime_earned ?? 0),
          lifetime_redeemed: roundMoney(member?.comp_lifetime_redeemed ?? compRec?.lifetime_redeemed ?? 0),
        },
        active_promotions: activePromotions,
        current_high_hands: currentHighHands,
        leaderboards: venueLeaderboards,
        recent_awards: venueAwards,
        recent_notifications: venueNotifications,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        user_id: userId,
        linked_venue_count: venues.length,
        total_comp_balance: totalCompBalance,
        venues,
        recent_notifications: recentNotifications,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[player/my-promos-comps] error reporter failed:', _loggingErr?.message || _loggingErr); }
    console.error('[player/my-promos-comps] unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
