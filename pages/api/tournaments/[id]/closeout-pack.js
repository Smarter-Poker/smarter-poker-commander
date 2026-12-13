/**
 * End-Of-Tournament Closeout Pack API
 * GET /api/commander/tournaments/[id]/closeout-pack
 *
 * Aggregates everything a room needs to close out a tournament in one payload:
 *   - hendon_mob_csv (standard Hendon Mob CSV including Game Variant, Currency, Flight, Table Max)
 *   - financial_summary (entries, rebuys, addons, gross buyins, fees, dealer bonus toke pool, guarantee, overlay, net prize pool, total paid)
 *   - w2g_log (entries with net profit > $5,000)
 *   - duration_calibration (projected_minutes vs actual_minutes & delta)
 *   - winner_recap (tournament name, date, total entries, prize pool, top 3 finishers)
 *
 * Auth: STAFF (venue-scoped, cashier/director money roles).
 */
import { tournamentCageGross } from '../../../../src/lib/commander/tournamentCageRows';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { readAllPages } from '../../../../src/lib/commander/pagedRead';
import { parseBlindStructure } from '../../../../src/lib/parseBlindStructure';
import { businessDateKey, venueTimeZone } from '../../../../src/lib/commander/businessDate';
import { buildHendonMobCSV } from '../../exports/hendon-mob';
import {
  collectedPrizePool,
  collectedBountyPool,
  effectivePrizePool,
} from './payout';
import { entryTotalInvested } from '../../../../src/lib/commander/taxEvents';
import { simulateTournamentRun } from '../../../../src/lib/commander/tournamentAnalytics';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/closeout-pack');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function buildCloseoutHendonCsv(tournament, entries) {
  const baseCsv = buildHendonMobCSV(tournament, entries);
  const tableMax = Number(tournament?.settings?.table_max) || 9;
  if (/^Table Max,/m.test(baseCsv)) return baseCsv;
  // Insert Table Max metadata line inside the [TOURNAMENT] section right before [RESULTS]
  const marker = '\n\n[RESULTS]';
  if (baseCsv.includes(marker)) {
    return baseCsv.replace(marker, `\nTable Max,${tableMax}${marker}`);
  }
  return `${baseCsv}\nTable Max,${tableMax}`;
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
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Tournament Closeout Pack')) return;

    const { id: tournamentId } = req.query;
    if (!tournamentId || typeof tournamentId !== 'string') {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const sb = getSupabase();

    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('*, poker_venues:venue_id (id, name, city, state, country, timezone)')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[closeout-pack] tournament read failed', {
        tournamentId, code: tErr.code, message: tErr.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Tournament' },
      });
    }
    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, tournament, 'Tournament')) return;

    const { rows: allEntries } = await readAllPages(
      () => sb
        .from('commander_tournament_entries')
        .select('*, profiles:player_id (id, display_name, first_name, last_name, city, state, country)')
        .eq('tournament_id', tournamentId),
      { maxRows: 50000 }
    );

    const safeEntries = Array.isArray(allEntries) ? allEntries : [];
    const liveEntries = safeEntries.filter((e) => e && e.status !== 'cancelled' && e.status !== 'alternate');

    const totalEntries = liveEntries.length;
    const totalRebuys = liveEntries.reduce((sum, e) => sum + (Number(e.rebuy_count) || 0), 0);
    const totalAddons = liveEntries.filter((e) => e.addon_taken).length;

    const buyinAmount = Math.max(0, Number(tournament.buyin_amount) || 0);
    const buyinFee = Math.max(0, Number(tournament.buyin_fee) || 0);
    const rebuyAmount = Math.max(0, Number(tournament.rebuy_amount) || 0);
    const addonAmount = Math.max(0, Number(tournament.addon_amount) || 0);

    const grossBuyins = money(
      totalEntries * (buyinAmount + buyinFee)
      + totalRebuys * rebuyAmount
      + totalAddons * addonAmount
    );
    const fees = money(totalEntries * buyinFee);

    const defaultDealerBonusCost = Math.max(
      0,
      Number(
        tournament.settings?.dealer_bonus?.cost
        ?? tournament.settings?.dealer_bonus?.price
        ?? tournament.settings?.dealer_bonus?.amount
      ) || 0
    );
    const dealerBonusEntries = liveEntries.filter((e) => e?.metadata?.dealer_bonus_paid === true);
    const dealerBonusCount = dealerBonusEntries.length;
    const dealerBonusTokePool = money(
      dealerBonusEntries.reduce(
        (sum, e) => sum + Math.max(0, Number(e?.metadata?.dealer_bonus_cost ?? defaultDealerBonusCost) || 0),
        0
      )
    );

    const counts = { entries: totalEntries, rebuys: totalRebuys, addons: totalAddons };
    const collectedPool = money(collectedPrizePool(tournament, counts));
    const bountyPool = money(collectedBountyPool(tournament, counts));
    const guarantee = money(Number(tournament.guaranteed_pool) || 0);
    const overlay = money(Math.max(0, guarantee - collectedPool));
    const netPrizePool = money(effectivePrizePool(tournament, collectedPool));
    const totalPaid = money(liveEntries.reduce((sum, e) => sum + tournamentCageGross(tournament, e), 0));

    const nameOf = (e) => e?.profiles?.display_name
      || (e?.profiles?.first_name ? [e.profiles.first_name, e.profiles.last_name].filter(Boolean).join(' ') : '')
      || e?.player_name
      || 'Player';

    // W-2G Log: IRS net profit > $5,000 threshold
    const w2gLog = liveEntries
      .filter((e) => tournamentCageGross(tournament, e) > 0)
      .map((e) => {
        const grossPayout = tournamentCageGross(tournament, e);
        const buyinCost = money(entryTotalInvested(tournament, e));
        const netProfit = money(grossPayout - buyinCost);
        return {
          entry_id: e.id,
          player_id: e.player_id || null,
          player_name: nameOf(e),
          finish_position: Number(e.finish_position) || null,
          gross_payout: grossPayout,
          buyin_cost: buyinCost,
          net_profit: netProfit,
          w2g_required: netProfit > 5000,
          threshold: 5000,
        };
      })
      .filter((row) => row.w2g_required)
      .sort((a, b) => b.net_profit - a.net_profit);

    // Duration Calibration: projected_minutes vs actual_minutes & delta
    const blindStructure = parseBlindStructure(tournament.blind_structure);
    const sim = simulateTournamentRun({
      startingChips: Number(tournament.starting_chips) || 20000,
      expectedEntries: Math.max(2, totalEntries),
      blindStructure,
      lateRegLevels: Number(tournament.late_registration_levels) || 0,
      reentryRate: 0,
    });
    const projectedMinutes = Number(sim.projectedFinishMinutes) || 0;
    const startMs = tournament.actual_start ? Date.parse(tournament.actual_start) : NaN;
    const endMs = tournament.ended_at ? Date.parse(tournament.ended_at) : NaN;
    const actualMinutes = (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs)
      ? Math.round((endMs - startMs) / 60000)
      : null;
    const deltaMinutes = actualMinutes !== null ? actualMinutes - projectedMinutes : null;

    // Winner Recap: top 3 finishers
    const topFinishers = liveEntries
      .filter((e) => Number(e.finish_position) > 0)
      .sort((a, b) => Number(a.finish_position) - Number(b.finish_position))
      .slice(0, 3)
      .map((e) => ({
        position: Number(e.finish_position),
        entry_id: e.id,
        player_id: e.player_id || null,
        player_name: nameOf(e),
        payout_amount: tournamentCageGross(tournament, e),
      }));

    const eventDateRaw = tournament.scheduled_start || tournament.actual_start || tournament.ended_at;
    const eventDate = eventDateRaw
      ? businessDateKey(new Date(eventDateRaw), venueTimeZone(tournament.poker_venues)) || String(eventDateRaw).slice(0, 10)
      : null;

    const hendonMobCsv = buildCloseoutHendonCsv(tournament, liveEntries);

    return res.status(200).json({
      success: true,
      data: {
        tournament_id: tournament.id,
        hendon_mob_csv: hendonMobCsv,
        financial_summary: {
          total_entries: totalEntries,
          rebuys: totalRebuys,
          addons: totalAddons,
          gross_buyins: grossBuyins,
          fees,
          dealer_bonus_count: dealerBonusCount,
          dealer_bonus_toke_pool: dealerBonusTokePool,
          guarantee,
          overlay,
          net_prize_pool: netPrizePool,
          bounty_pool: bountyPool,
          total_paid: totalPaid,
          currency: String(tournament.settings?.currency || 'USD').toUpperCase(),
        },
        w2g_log: w2gLog,
        duration_calibration: {
          projected_minutes: projectedMinutes,
          actual_minutes: actualMinutes,
          delta_minutes: deltaMinutes,
          actual_start: tournament.actual_start || null,
          ended_at: tournament.ended_at || null,
        },
        winner_recap: {
          tournament_name: tournament.name || 'Tournament',
          date: eventDate,
          total_entries: totalEntries,
          prize_pool: netPrizePool,
          currency: String(tournament.settings?.currency || 'USD').toUpperCase(),
          top_finishers: topFinishers,
        },
        generated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[closeout-pack] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
