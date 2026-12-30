/**
 * Player Tournament Results API
 * GET /api/commander/tournaments/player-results?member_id=xxx
 *
 * Returns a member's tournament history for their own venue, plus a rolled-up
 * summary (events, cashes, ITM rate, winnings, invested, net, best finish).
 *
 * 2026-08-20 fixes:
 *  - The guard was guardWriteStaff, which returns `true` for GET WITHOUT
 *    checking anything (see its docstring: "a bare guardWriteStaff means the
 *    GET is public"). Anyone holding a member uuid could read that member's
 *    name and full tournament money history unauthenticated. Reads now require
 *    a verified staff session via guardStaff, and the session's venue must
 *    match the member's venue.
 *  - Venue scoping happened in JavaScript AFTER a .limit(50), so a player who
 *    shares a name with someone at another venue could push this venue's own
 *    results out of the window. The venue filter is now an inner-join filter
 *    applied by the database.
 *  - The endpoint returned a bare array with no aggregate, so every caller had
 *    to recompute ITM itself. It now returns { results, summary, member }.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { entryTotalPayout } from '../../../src/lib/commander/mysteryPayouts';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { buildAnnualPlayerWinLossStatement } from '../../../src/lib/commander/tournamentOperationsWave5';
import { evaluatePlayerSelfServiceSession } from '../../../src/lib/commander/tournamentOperationsWave6';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/player-results');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - any verified staff session may read a member profile.
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { member_id } = req.query;
    if (!member_id) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'member_id Is Required' } });
    }

    // Get member info
    const { data: member, error: memberErr } = await getSupabase()
      .from('commander_members')
      .select('id, user_id, venue_id').neq('commander_unlisted', true)
      .eq('id', member_id)
      .maybeSingle();

    if (memberErr) throw memberErr;
    if (!member) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Member Not Found' } });
    }

    // A staff session may only read members of its own venue (fail closed).
    if (denyCrossVenue(res, staff, member, 'Member')) return;

    // Registration stamps the venue member ID. Older app entries can still be
    // attributed by their linked player ID when no membership card was recorded.
    const BASE_SELECT = `
        id,
        tournament_id,
        player_name,
        status,
        finish_position,
        payout_amount,
        payout_position,
        rebuy_count,
        addon_taken,
        total_invested,
        eliminated_at,
        registered_at,
        commander_tournaments!inner (
          id,
          name,
          buyin_amount,
          buyin_fee,
          scheduled_start,
          actual_start,
          status,
          venue_id,
          current_entries,
          tournament_type
        )
      `;
    const buildHistoryQuery = (cols) => {
      let q = getSupabase()
        .from('commander_tournament_entries')
        .select(cols).neq('commander_unlisted', true)
        .eq('commander_tournaments.venue_id', member.venue_id)
        .neq('status', 'cancelled');
      q = member.user_id
        ? q.or(`metadata->>member_id.eq.${member.id},and(metadata->>member_id.is.null,player_id.eq.${member.user_id})`)
        : q.eq('metadata->>member_id', member.id);
      return q.order('registered_at', { ascending: false }).limit(100);
    };

    let { data: entries, error: entriesErr } = await buildHistoryQuery(
      `bounties_collected, bounty_winnings, ${BASE_SELECT}`
    );
    if (
      entriesErr &&
      (entriesErr.code === '42703' ||
        entriesErr.code === 'PGRST204' ||
        /column .* does not exist/i.test(String(entriesErr.message || '')))
    ) {
      ({ data: entries, error: entriesErr } = await buildHistoryQuery(BASE_SELECT));
    }

    if (entriesErr) {
      console.warn('Tournament results query error:', entriesErr);
      return res.status(500).json({ success: false, error: { code: 'DB_ERROR', message: 'Failed To Fetch Results' } });
    }

    const totals = new Map();
    const results = (entries || []).map(e => {
      const t = e.commander_tournaments || {};
      const buyin = Number(t.buyin_amount) || 0;
      const fee = Number(t.buyin_fee) || 0;
      // total_invested is the authoritative spend when the cage recorded it;
      // otherwise fall back to buy-in + fee so a row is never silently free.
      const invested = Number(e.total_invested) > 0
        ? Number(e.total_invested)
        : buyin + fee;
      const payout = Number(e.payout_amount) || 0;
      const bountiesCollected = Math.max(0, Number(e.bounties_collected) || 0);
      const bountyWinnings = Math.max(0, Number(e.bounty_winnings) || 0);
      const mystery = t.tournament_type === 'mystery_bounty';
      const result = {
        id: e.id,
        tournament_id: e.tournament_id,
        tournament_name: t.name || 'Tournament',
        date: t.actual_start || t.scheduled_start || e.registered_at,
        tournament_status: t.status || null,
        field_size: Number(t.current_entries) || null,
        buyin_amount: buyin,
        buyin_fee: fee,
        finish_position: e.finish_position || null,
        payout,
        ...(mystery ? { total_payout: entryTotalPayout(e) } : {}),
        bounties_collected: bountiesCollected,
        bounty_winnings: bountyWinnings,
        status: e.status,
        rebuys: e.rebuy_count || 0,
        addon: !!e.addon_taken,
        total_invested: invested,
        net: payout + bountyWinnings - invested,
        eliminated_at: e.eliminated_at || null
      };
      // This history is scoped to one member. Show their event total on
      // the newest entry only. Entry values remain separate for statements.
      if (mystery) {
        const latest = totals.get(e.tournament_id) || result;
        latest.tournament_total_payout = (Math.round((latest.tournament_total_payout || 0) * 100)
          + Math.round(result.total_payout * 100)) / 100;
        totals.set(e.tournament_id, latest);
      }
      return result;
    });

    const requestedTaxYear = Number(req.query.tax_year);
    const taxYear = Number.isInteger(requestedTaxYear) && requestedTaxYear >= 2000 && requestedTaxYear <= 2100
      ? requestedTaxYear
      : new Date().getUTCFullYear();
    const taxYearEntries = results
      .filter((r) => {
        if (!r.date) return false;
        const parsed = new Date(r.date);
        return !Number.isNaN(parsed.getTime()) && parsed.getUTCFullYear() === taxYear;
      })
      .map((r) => {
        const baseBuyin = r.buyin_amount + r.buyin_fee;
        const extraSpend = Math.max(0, r.total_invested - baseBuyin);
        const rebuySpend = r.rebuys > 0 ? extraSpend : 0;
        const addonSpend = r.rebuys === 0 && r.addon ? extraSpend : 0;
        const buyinSpend = Math.max(0, r.total_invested - rebuySpend - addonSpend);
        return {
          event_date: r.date,
          tournament_name: r.tournament_name,
          buyin_amount: buyinSpend,
          rebuy_amount: rebuySpend,
          addon_amount: addonSpend,
          bounty_payout: r.bounty_winnings,
          payout_amount: r.payout,
        };
      });
    const playerName = (entries || []).find((e) => e?.player_name)?.player_name || 'Player';
    const wave5AnnualWinLoss = buildAnnualPlayerWinLossStatement({
      playerName,
      taxYear,
      entries: taxYearEntries,
    });
    const wave6PlayerId = String(member.user_id || member.id);
    const wave6SelfServiceSummary = evaluatePlayerSelfServiceSession({
      playerId: wave6PlayerId,
      taxYear,
      entries: taxYearEntries.map((entryRow) => ({
        ...entryRow,
        player_id: wave6PlayerId,
      })),
    });

    return res.status(200).json({
      success: true,
      data: {
        member_id: member.id,
        results,
        summary: summarize(results),
        verified_career_profile: buildVerifiedCareerProfile(results),
        wave5_annual_win_loss: wave5AnnualWinLoss,
        wave6_self_service_summary: wave6SelfServiceSummary,
      }
    });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
    }
  }
}

function emptySummary() {
  return {
    events_played: 0,
    finished_events: 0,
    cashes: 0,
    wins: 0,
    final_tables: 0,
    itm_rate: 0,
    total_winnings: 0,
    total_invested: 0,
    net: 0,
    best_finish: null
  };
}

/**
 * ITM rate is computed over events with a RECORDED finishing position, not over
 * every registration. Counting in-progress or never-finalized events as misses
 * would understate every player in a room that has just started using the
 * finalize flow.
 */
function summarize(results) {
  const summary = emptySummary();
  summary.events_played = results.length;

  results.forEach(r => {
    summary.total_winnings = Math.round((summary.total_winnings + (r.total_payout ?? r.payout)) * 100) / 100;
    summary.total_invested += r.total_invested;
    if (r.finish_position) {
      summary.finished_events += 1;
      if (!summary.best_finish || r.finish_position < summary.best_finish) {
        summary.best_finish = r.finish_position;
      }
      if (r.finish_position === 1) summary.wins += 1;
      if (r.finish_position <= 9) summary.final_tables += 1;
    }
    if (r.payout > 0) summary.cashes += 1;
  });

  summary.net = Math.round((summary.total_winnings - summary.total_invested) * 100) / 100;
  summary.itm_rate = summary.finished_events > 0
    ? Math.round((summary.cashes / summary.finished_events) * 1000) / 10
    : 0;

  return summary;
}

function buildVerifiedCareerProfile(results) {
  const completed = (Array.isArray(results) ? results : []).filter((r) => {
    if (!r) return false;
    const entrySt = String(r.status || '').toLowerCase();
    const tournSt = String(r.tournament_status || '').toLowerCase();
    return tournSt === 'completed'
      || Number(r.finish_position) > 0
      || ['eliminated', 'cashed', 'winner'].includes(entrySt);
  });

  let totalCashes = 0;
  let totalWins = 0;
  let totalEarnings = 0;
  let totalBountiesWon = 0;
  let bestFinish = null;

  for (const r of completed) {
    const pos = Number(r.finish_position) || null;
    const payout = Math.max(0, Number(r.payout) || 0);
    const bountyCash = Math.max(0, Number(r.bounty_winnings) || 0);
    const bountyCount = Math.max(0, Math.round(Number(r.bounties_collected) || 0));

    if (payout > 0) totalCashes += 1;
    if (pos === 1 || String(r.status || '').toLowerCase() === 'winner') totalWins += 1;
    if (pos != null && (bestFinish === null || pos < bestFinish)) bestFinish = pos;
    totalEarnings += payout + bountyCash;
    totalBountiesWon += bountyCount;
  }

  const totalEvents = completed.length;
  const itmPct = totalEvents > 0
    ? Math.round((totalCashes / totalEvents) * 1000) / 10
    : 0;

  return {
    total_events: totalEvents,
    total_cashes: totalCashes,
    total_wins: totalWins,
    itm_pct: itmPct,
    total_earnings: Math.round((totalEarnings + Number.EPSILON) * 100) / 100,
    total_bounties_won: totalBountiesWon,
    best_finish: bestFinish,
  };
}
